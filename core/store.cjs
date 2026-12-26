'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { capacity: defaultCapacity } = require('./capacity.cjs');

function defaultDbPath() {
  const root =
    process.env.APPDATA ||
    process.env.XDG_DATA_HOME ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.local', 'share'));
  return process.env.AGENTOFFICE_DB || path.join(root, 'AgentOffice', 'office.sqlite');
}

const limitsSchema = `
CREATE TABLE IF NOT EXISTS officeLimits(
  id INTEGER PRIMARY KEY CHECK(id=1),
  maxHeavy INTEGER NOT NULL CHECK(maxHeavy BETWEEN 0 AND 16),
  lastHeavyAt INTEGER NOT NULL DEFAULT 0
) STRICT;`;
const schema = `
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
  leadId TEXT NOT NULL REFERENCES members(id) DEFERRABLE INITIALLY DEFERRED,
  maxActive INTEGER NOT NULL CHECK(maxActive BETWEEN 1 AND 100),
  archived INTEGER NOT NULL CHECK(archived IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS departments(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL, description TEXT NOT NULL,
  leadId TEXT NOT NULL REFERENCES members(id) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE(projectId,name)
) STRICT;
CREATE TABLE IF NOT EXISTS members(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  departmentId TEXT REFERENCES departments(id), name TEXT NOT NULL,
  role TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('project','lead','worker')),
  effort TEXT NOT NULL CHECK(effort IN ('medium','high','xhigh')),
  sessionId TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('idle','working','sleeping','waiting')),
  description TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_session ON members(sessionId) WHERE sessionId <> '';
CREATE INDEX IF NOT EXISTS member_project ON members(projectId,status);
CREATE TABLE IF NOT EXISTS packs(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL, description TEXT NOT NULL, criteria TEXT NOT NULL,
  assigneeId TEXT NOT NULL REFERENCES members(id), reviewerId TEXT REFERENCES members(id),
  dependsOn TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('todo','working','blocked','review','rework','done')),
  progress INTEGER NOT NULL CHECK(progress BETWEEN 0 AND 100),
  output TEXT NOT NULL, feedback TEXT NOT NULL, reworkFeedback TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL, updatedAt TEXT NOT NULL,
  workload TEXT NOT NULL DEFAULT 'normal' CHECK(workload IN ('normal','heavy'))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS single_work ON packs(assigneeId) WHERE status='working';
CREATE INDEX IF NOT EXISTS pack_project ON packs(projectId);
CREATE TABLE IF NOT EXISTS reports(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  fromId TEXT NOT NULL REFERENCES members(id), toId TEXT REFERENCES members(id),
  level TEXT NOT NULL CHECK(level IN ('normal','important','urgent')), text TEXT NOT NULL,
  read INTEGER NOT NULL CHECK(read IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS report_project ON reports(projectId);
CREATE INDEX IF NOT EXISTS unread ON reports(toId,read);
CREATE TABLE IF NOT EXISTS events(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  text TEXT NOT NULL, createdAt TEXT NOT NULL, packId TEXT REFERENCES packs(id), memberId TEXT REFERENCES members(id)
) STRICT;
CREATE INDEX IF NOT EXISTS event_project ON events(projectId);
CREATE TABLE IF NOT EXISTS contextVersions(
  revision INTEGER PRIMARY KEY, id TEXT NOT NULL, projectId TEXT NOT NULL REFERENCES projects(id),
  departmentId TEXT REFERENCES departments(id), version INTEGER NOT NULL,
  title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
  archived INTEGER NOT NULL CHECK(archived IN (0,1)), actorId TEXT REFERENCES members(id),
  updatedAt TEXT NOT NULL, UNIQUE(id,version)
) STRICT;
CREATE INDEX IF NOT EXISTS context_project ON contextVersions(projectId,revision);
CREATE VIEW IF NOT EXISTS currentContext AS
  SELECT * FROM contextVersions AS entry WHERE NOT EXISTS (
    SELECT 1 FROM contextVersions AS newer WHERE newer.id=entry.id AND newer.version>entry.version
  );
`;

const reads = new Set(['list', 'snapshot', 'getPack', 'inbox', 'getLimits', 'context']);
const workerOnly =
  '任务只能交给一线成员（kind=worker）。项目负责人和部门主管只调度、检查和验收，不改代码、测试或素材。请复用一线成员，无人时先用 createMember 补岗。';
const contextFields = 'id,projectId,departmentId,version,title,source,archived,actorId,updatedAt,revision';
const labels = { projects: '项目', departments: '部门', members: '成员', packs: '任务', reports: '汇报' };
const now = () => new Date().toISOString();
// updatedAt also acts as the version checked before a queued authorization is used.
const modified = (previous) =>
  new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const has = (obj, key) => Object.hasOwn(obj, key) && obj[key] !== undefined;
function string(v, name, max = 4000, required = false) {
  if (v == null && !required) return '';
  check(typeof v === 'string' && !v.includes('\0'), name + '必须是有效文本');
  const text = v.trim();
  check(!required || text, name + '不能为空');
  check(text.length <= max, name + '不能超过 ' + max + ' 个字符');
  return text;
}
const nameOf = (v) => string(v, '名称', 128, true);
const session = (v) => string(v, '会话 ID', 256);
function num(v, name, from, to) {
  check(Number.isInteger(v) && from <= v && v <= to, name + '必须是 ' + from + ' 至 ' + to + ' 的整数');
  return v;
}
function bool(v, name) {
  check(typeof v === 'boolean', name + '须为布尔值');
  return v;
}
function option(v, choices, label) {
  check(choices.includes(v), label + '无效，支持 ' + choices.join('、'));
  return v;
}
function idList(v, name) {
  check(Array.isArray(v), name + '必须是 ID 列表');
  return [...new Set(v.map((item) => string(item, name + ' ID', 128, true)))];
}
function decode(row) {
  if (!row) return null;
  const obj = { ...row };
  if ('archived' in obj) obj.archived = !!obj.archived;
  if ('read' in obj) obj.read = !!obj.read;
  if ('dependsOn' in obj) obj.dependsOn = JSON.parse(obj.dependsOn);
  return obj;
}
const encode = (v) => (Array.isArray(v) ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v);

class Store {
  constructor(file = defaultDbPath(), { capacity, readOnly = false } = {}) {
    if (!readOnly && file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.capacity = capacity || defaultCapacity;
    this.readOnly = readOnly;
    const db = (this.db = new DatabaseSync(file, { readOnly }));
    this.statements = new Map();
    try {
      db.exec('PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON;');
      if (readOnly) {
        db.exec('PRAGMA query_only=ON;');
        return;
      }
      // Switching a fresh DB to WAL while another process is opening it can bypass busy_timeout.
      for (let i = 0; ; ++i) {
        try {
          db.exec('PRAGMA journal_mode=WAL;');
          break;
        } catch (e) {
          if (i >= 20 || e.errcode !== 5) throw e;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
      }
      db.exec('BEGIN IMMEDIATE;' + schema + limitsSchema);
      // A previous release stored no workload. Serialize this migration with all writers.
      const columns = db
        .prepare('PRAGMA table_info(packs)')
        .all()
        .map((c) => c.name);
      if (!columns.includes('workload')) {
        db.exec(
          "ALTER TABLE packs ADD COLUMN workload TEXT NOT NULL DEFAULT 'normal' CHECK(workload IN ('normal','heavy'))",
        );
      }
      if (!columns.includes('reworkFeedback')) {
        db.exec("ALTER TABLE packs ADD COLUMN reworkFeedback TEXT NOT NULL DEFAULT ''");
      }
      // The first fixed-limit schema defaulted to 1 and did not accept 0 (automatic).
      if (
        !db
          .prepare('PRAGMA table_info(officeLimits)')
          .all()
          .some((column) => column.name === 'lastHeavyAt')
      ) {
        db.exec(
          'ALTER TABLE officeLimits RENAME TO previousOfficeLimits;' +
            limitsSchema +
            'INSERT INTO officeLimits(id,maxHeavy) SELECT id,CASE WHEN maxHeavy=1 THEN 0 ELSE maxHeavy END FROM previousOfficeLimits;' +
            'DROP TABLE previousOfficeLimits;',
        );
      }
      db.exec(
        'INSERT OR IGNORE INTO officeLimits(id,maxHeavy) VALUES (1,0);' +
          "CREATE INDEX IF NOT EXISTS heavy_work ON packs(workload) WHERE status='working' AND workload='heavy'; COMMIT;",
      );
    } catch (e) {
      db.close();
      throw e;
    }
  }
  close() {
    this.statements.clear();
    if (this.db.isOpen) this.db.close();
  }
  #sql(text) {
    if (!this.statements.has(text)) this.statements.set(text, this.db.prepare(text));
    return this.statements.get(text);
  }
  #all(text, ...params) {
    return this.#sql(text)
      .all(...params)
      .map(decode);
  }
  #get(table, id, projectId) {
    const key = string(id, labels[table] + ' ID', 128, true);
    const row = decode(this.#sql('SELECT * FROM ' + table + ' WHERE id=?').get(key));
    check(row && (!projectId || row.projectId === projectId), labels[table] + '不存在或不属于该项目');
    return row;
  }
  // table names and keys here are fixed in this module. Values are always bound parameters.
  #save(table, row, update = false) {
    const keys = Object.keys(row);
    const sql = update
      ? 'UPDATE ' + table + ' SET ' + keys.map((k) => k + '=?').join(',') + ' WHERE id=?'
      : 'INSERT INTO ' + table + ' (' + keys.join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')';
    const args = keys.map((k) => encode(row[k]));
    if (update) args.push(row.id);
    this.#sql(sql).run(...args);
    return row;
  }
  #log(projectId, text, memberId = null, packId = null) {
    this.#save('events', { id: randomUUID(), projectId, text, createdAt: now(), packId, memberId });
  }
  // Keep actor checks, transition guards, event insertion and writes in one transaction.
  // A snapshot also has a read transaction so clients never observe mixed revisions.
  call(op, args = {}) {
    check(this.db.isOpen, '数据库已关闭');
    check(typeof op === 'string' && args && typeof args === 'object' && !Array.isArray(args), '操作参数无效');
    const write = !reads.has(op);
    check(!this.readOnly || !write, '桌面端仅支持查看');
    try {
      this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      const actor = has(args, 'actorId') && args.actorId != null ? this.#get('members', args.actorId) : null;
      const value = this.#apply(op, args, actor);
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      if (error.code === 'ERR_SQLITE_ERROR') {
        if (error.message.includes('members.sessionId'))
          throw new Error('此会话已绑定其他成员。请由负责人先解除原成员的会话绑定');
        if (error.message.includes('departments.projectId')) throw new Error('项目中已存在同名部门');
        if (error.errcode === 5) throw new Error('数据库正在使用，请稍后重试');
        throw new Error((write ? '数据保存失败，已撤销本次更改。' : '数据读取失败。') + error.message);
      }
      throw error;
    }
  }
  #project(id, actor, editable = true) {
    const p = this.#get('projects', id);
    check(!actor || actor.projectId === p.id, '操作成员不属于该项目');
    check(!editable || !p.archived, '项目已归档，请先恢复项目');
    return p;
  }
  #boss(m) {
    if (m.kind === 'project') return null;
    if (m.kind === 'lead') return this.#get('projects', m.projectId).leadId;
    return this.#get('departments', m.departmentId, m.projectId).leadId;
  }
  #manages(actor, m) {
    return (
      !actor ||
      actor.kind === 'project' ||
      (actor.kind === 'lead' && m.kind === 'worker' && actor.departmentId === m.departmentId)
    );
  }
  #capacity(p, memberId) {
    const { n } = this.#sql("SELECT COUNT(*) n FROM members WHERE projectId=? AND status='working' AND id<>?").get(
      p.id,
      memberId,
    );
    if (n >= p.maxActive) {
      const error = new Error('项目最多允许 ' + p.maxActive + ' 人同时工作，请等其他成员完成任务后再试');
      error.code = 'AO_PROJECT_LIMIT';
      throw error;
    }
  }
  #limitRow() {
    // Derive active use from the work itself. A block or submission releases capacity atomically.
    if (this.readOnly) {
      // A viewer can open an older project before MCP upgrades its schema.
      const limits = this.#sql("SELECT 1 FROM sqlite_master WHERE name='officeLimits'").get()
        ? this.#sql('SELECT * FROM officeLimits WHERE id=1').get()
        : undefined;
      const hasWorkload = this.#sql("SELECT 1 FROM pragma_table_info('packs') WHERE name='workload'").get();
      const activeHeavy = hasWorkload
        ? this.#sql("SELECT count(*) n FROM packs WHERE workload='heavy' AND status='working'").get().n
        : 0;
      return { maxHeavy: limits?.maxHeavy ?? 0, lastHeavyAt: limits?.lastHeavyAt ?? 0, activeHeavy };
    }
    return {
      ...this.#sql(
        "SELECT maxHeavy,lastHeavyAt, (SELECT count(*) FROM packs WHERE workload='heavy' AND status='working') AS activeHeavy FROM officeLimits WHERE id=1",
      ).get(),
    };
  }
  #limits() {
    const row = this.#limitRow();
    const limits = this.capacity(row);
    check(Number.isSafeInteger(limits?.maxHeavy) && limits.maxHeavy >= 0, '暂时无法判断还能启动多少项高负载任务');
    return { ...limits, activeHeavy: row.activeHeavy };
  }
  #apply(op, a, actor) {
    if (op === 'context') return this.#context(a, actor);
    if (op === 'saveContext') return this.#saveContext(a, actor);
    if (op === 'getLimits') return this.#limits();
    if (op === 'setLimits') {
      check(!actor, '高负载任务上限由本机用户配置，成员无权修改');
      const maxHeavy = num(a.maxHeavy, '高负载任务上限', 0, 16);
      const { activeHeavy } = this.#limitRow();
      check(!maxHeavy || maxHeavy >= activeHeavy, '高负载任务上限不能低于当前运行数量（' + activeHeavy + ' 个）');
      this.#sql('UPDATE officeLimits SET maxHeavy=? WHERE id=1').run(maxHeavy);
      return this.#limits();
    }
    if (op === 'list')
      return actor
        ? [this.#get('projects', actor.projectId)]
        : this.#all('SELECT * FROM projects ORDER BY rowid DESC');
    if (op === 'getPack') return this.#get('packs', a.packId, actor?.projectId);
    if (op === 'inbox') {
      const m = this.#get('members', a.memberId);
      check(!actor || actor.id === m.id, '仅能读取自己的收件箱');
      return this.#all('SELECT * FROM reports WHERE toId=? AND read=0 ORDER BY rowid DESC', m.id);
    }
    if (op === 'snapshot') {
      const project = this.#project(a.projectId, actor, false);
      const select = (table, order = 'ASC') =>
        this.#all('SELECT * FROM ' + table + ' WHERE projectId=? ORDER BY rowid ' + order, project.id);
      const executionOnly = a.executionOnly === true;
      const snapshot = {
        project,
        departments: select('departments'),
        members: select('members'),
        packs: select('packs'),
        reports: executionOnly ? [] : select('reports', 'DESC'),
        events: executionOnly ? [] : select('events', 'DESC'),
      };
      if (a.includeLimits === true) snapshot.limits = this.#limits();
      if (executionOnly || a.includeContext || a.contextIndex) {
        // Older databases gain the view when the next writable MCP client connects.
        if (this.readOnly && !this.#sql("SELECT 1 FROM sqlite_master WHERE name='currentContext'").get()) {
          snapshot.context = [];
          return snapshot;
        }
        const entries = this.#all(
          'SELECT ' +
            (a.contextIndex ? contextFields : '*') +
            ' FROM currentContext WHERE projectId=? ' +
            (executionOnly ? 'AND archived=0 ' : '') +
            'ORDER BY revision DESC',
          project.id,
        );
        if (!executionOnly || entries.length) snapshot.context = entries;
      }
      return snapshot;
    }
    if (op === 'createProject' || op === 'createDepartment') {
      const isRoot = op === 'createProject';
      const p = isRoot ? null : this.#project(a.projectId, actor);
      check(!actor || actor.id === p?.leadId, '请通过 MCP 创建项目，由项目负责人创建部门');
      const obj = {
        id: randomUUID(),
        name: nameOf(a.name),
        description: string(a.description, '说明'),
        leadId: randomUUID(),
      };
      if (isRoot) {
        obj.maxActive = num(a.maxActive ?? 4, '最多同时工作的人数', 1, 100);
        obj.archived = false;
        obj.createdAt = now();
      } else obj.projectId = p.id;
      const projectId = p?.id ?? obj.id;
      const role = isRoot ? '项目负责人' : '部门负责人';
      this.#save(isRoot ? 'projects' : 'departments', obj);
      const leader = this.#save('members', {
        id: obj.leadId,
        projectId,
        departmentId: isRoot ? null : obj.id,
        name: nameOf(a.leadName || (isRoot ? role : obj.name.slice(0, 122) + '负责人')),
        role,
        kind: isRoot ? 'project' : 'lead',
        effort: 'high',
        sessionId: session(a.sessionId),
        status: 'idle',
        description: isRoot
          ? '统筹项目、协调跨部门依赖、总体验收和汇报。发现问题交主管下派给一线成员，不直接修改交付物。'
          : '向一线成员分派任务、验收和汇总。发现缺陷退回原执行人，不代修。',
      });
      this.#log(
        projectId,
        '创建' + (isRoot ? '项目' : '部门') + '「' + obj.name + '」，由' + leader.name + '负责',
        leader.id,
      );
      return obj;
    }
    if (op === 'updateProject' || op === 'updateDepartment') {
      const isRoot = op === 'updateProject';
      const department = isRoot ? null : this.#get('departments', a.departmentId);
      const p = this.#project(isRoot ? a.projectId : department.projectId, actor, !isRoot);
      check(!actor || actor.id === p.leadId || actor.id === department?.leadId, '仅负责人可修改');
      const obj = department ?? p;
      if (has(a, 'name')) obj.name = nameOf(a.name);
      if (has(a, 'description')) obj.description = string(a.description, '说明');
      let note = '更新' + (isRoot ? '项目' : '部门');
      if (isRoot) {
        check(!p.archived || a.archived === false, '项目已归档，请先恢复项目');
        if (has(a, 'archived') && p.archived !== a.archived) {
          p.archived = bool(a.archived, '归档状态');
          check(
            !p.archived || !this.#sql("SELECT 1 FROM packs WHERE projectId=? AND status='working'").get(p.id),
            '还有任务正在进行，请等任务结束后再归档',
          );
          note = p.archived ? '归档项目' : '恢复项目';
        }
        if (has(a, 'maxActive')) {
          p.maxActive = num(a.maxActive, '最多同时工作的人数', 1, 100);
          const { n } = this.#sql("SELECT COUNT(*) n FROM members WHERE projectId=? AND status='working'").get(
            p.id,
          );
          check(p.maxActive >= n, '同时工作的人数上限不能低于当前正在工作的人数');
        }
      }
      this.#log(p.id, note + '「' + obj.name + '」', obj.leadId);
      return this.#save(isRoot ? 'projects' : 'departments', obj, true);
    }
    if (op === 'createMember' || op === 'updateMember') return this.#member(op, a, actor);
    if (op === 'createPack' || op === 'updatePack') return this.#pack(op, a, actor);
    if (['startPack', 'progressPack', 'blockPack', 'submitPack', 'reviewPack'].includes(op))
      return this.#transition(op, a, actor);
    if (op === 'report') {
      const m = this.#get('members', a.fromId);
      this.#project(m.projectId, actor);
      check(!actor || actor.id === m.id, '不能代其他成员汇报');
      const r = this.#save('reports', {
        id: randomUUID(),
        projectId: m.projectId,
        fromId: m.id,
        toId: this.#boss(m),
        level: option(a.level ?? 'normal', ['normal', 'important', 'urgent'], '汇报等级'),
        text: string(a.text, '汇报内容', 4000, true),
        read: false,
        createdAt: now(),
      });
      this.#log(
        m.projectId,
        m.name + '向' + (r.toId ? this.#get('members', r.toId).name : '用户') + '提交汇报',
        m.id,
      );
      return r;
    }
    if (op === 'readReports') {
      const p = this.#project(a.projectId, actor);
      const ids = idList(a.ids, '汇报');
      const byRecipient = new Map();
      let count = 0;
      for (const id of ids) {
        const r = this.#get('reports', id, p.id);
        check(!actor || actor.id === r.toId, '仅收件人可标记已读');
        if (this.#sql('UPDATE reports SET read=1 WHERE id=? AND read=0').run(id).changes) {
          count++;
          byRecipient.set(r.toId, (byRecipient.get(r.toId) || 0) + 1);
        }
      }
      for (const [toId, n] of byRecipient) {
        const name = toId ? this.#get('members', toId, p.id).name : '用户';
        this.#log(p.id, name + '的 ' + n + ' 条汇报已标记为已读', toId);
      }
      return { count };
    }
    throw new Error('不支持的操作');
  }
  #context(a, actor) {
    const project = this.#project(a.projectId, actor, false);
    const member = a.memberId ? this.#get('members', a.memberId, project.id) : null;
    const dept = a.departmentId || member?.departmentId;
    if (dept) this.#get('departments', dept, project.id);
    check(!member?.departmentId || member.departmentId === dept, '成员与查询部门不匹配');
    const query =
      ' FROM currentContext WHERE projectId=?' + (dept ? ' AND (departmentId IS NULL OR departmentId=?)' : '');
    const params = dept ? [project.id, dept] : [project.id];
    const limit = num(a.limit ?? 20, '每页条数', 1, 100),
      offset = num(a.offset ?? 0, '起始位置', 0, Number.MAX_SAFE_INTEGER);
    if (a.contextId) {
      check(!has(a, 'since') && !has(a, 'includeArchived'), '单条查询无需传 since 或 includeArchived');
      const current = decode(this.#sql('SELECT *' + query + ' AND id=?').get(...params, a.contextId));
      check(current, '未找到该范围内的上下文');
      if (a.history) {
        check(!has(a, 'version'), '查看历史目录时请省略 version');
        return {
          total: current.version,
          offset,
          items: this.#all(
            'SELECT ' + contextFields + ' FROM contextVersions WHERE id=? ORDER BY version DESC LIMIT ? OFFSET ?',
            current.id,
            limit,
            offset,
          ),
        };
      }
      if (!has(a, 'version')) return current;
      const version = num(a.version, '版本', 1, current.version);
      return decode(this.#sql('SELECT * FROM contextVersions WHERE id=? AND version=?').get(current.id, version));
    }
    check(!has(a, 'version') && !a.history, '查看版本时需要 contextId');
    const revision = this.#sql('SELECT coalesce(max(revision),0) AS n' + query).get(...params).n;
    const since = num(a.since ?? 0, '起始修订号', 0, Number.MAX_SAFE_INTEGER);
    check(since <= revision, '修订号与当前范围不符，请省略 since 重新读取目录');
    // Changes include archived entries so a client can remove superseded rules.
    const filtered = query + ' AND revision>?' + (a.includeArchived || has(a, 'since') ? '' : ' AND archived=0');
    const total = this.#sql('SELECT count(*) AS n' + filtered).get(...params, since).n;
    const items = this.#all(
      'SELECT ' + contextFields + filtered + ' ORDER BY revision DESC LIMIT ? OFFSET ?',
      ...params,
      since,
      limit,
      offset,
    );
    return { revision, total, offset, items };
  }
  #saveContext(a, actor) {
    const project = this.#project(a.projectId, actor);
    const prev = a.contextId ? this.#context({ projectId: project.id, contextId: a.contextId }, actor) : null;
    const departmentId = prev ? prev.departmentId : a.departmentId || null;
    if (departmentId) this.#get('departments', departmentId, project.id);
    check(!actor || actor.id === project.leadId, '共享上下文由项目负责人发布，请将修改建议交给负责人');
    check(!prev || !has(a, 'departmentId') || a.departmentId === departmentId, '已发布的上下文不能变更范围');
    check(
      prev ? a.expectedVersion === prev.version : !has(a, 'expectedVersion'),
      prev ? '版本已变化或未提供版本号，请保留草稿，重新读取最新内容后合并' : '新建时无需提供版本号',
    );
    const entry = {
      id: prev?.id || randomUUID(),
      projectId: project.id,
      departmentId,
      version: (prev?.version || 0) + 1,
      title: string(has(a, 'title') ? a.title : prev?.title, '标题', 100, true),
      content: string(has(a, 'content') ? a.content : prev?.content, '正文', 6000, true),
      source: string(has(a, 'source') ? a.source : prev?.source, '来源', 400),
      archived: bool(a.archived ?? prev?.archived ?? false, '归档状态'),
      actorId: actor?.id || null,
      updatedAt: modified(prev?.updatedAt),
    };
    check(prev || !entry.archived, '不能直接创建已归档内容');
    if (prev && ['title', 'content', 'source', 'archived'].every((k) => prev[k] === entry[k])) return prev;
    check(
      !this.#sql(
        'SELECT 1 FROM currentContext WHERE projectId=? AND departmentId IS ? AND title=? COLLATE NOCASE AND id<>?',
      ).get(project.id, departmentId, entry.title, entry.id),
      '同一范围已有这个标题，请检查现有条目和归档',
    );
    this.#save('contextVersions', entry);
    const action = !prev ? '发布' : entry.archived ? '归档' : prev.archived ? '恢复' : '更新';
    this.#log(project.id, action + '共享上下文「' + entry.title + '」 · 第 ' + entry.version + ' 版');
    return this.#context({ projectId: project.id, contextId: entry.id }, actor);
  }
  #member(op, a, actor) {
    const create = op === 'createMember';
    const m = create
      ? {
          id: randomUUID(),
          name: '',
          role: '',
          kind: 'worker',
          effort: 'xhigh',
          sessionId: '',
          status: 'idle',
          description: '',
        }
      : this.#get('members', a.memberId);
    if (create) {
      const dept = this.#get('departments', a.departmentId);
      m.projectId = dept.projectId;
      m.departmentId = dept.id;
    }
    const p = this.#project(m.projectId, actor);
    check(this.#manages(actor, m) || actor.id === m.id, '仅负责人或成员本人可修改');
    if (!create && has(a, 'expectedSessionId')) {
      check(has(a, 'sessionId'), '指定 expectedSessionId 时请同时传入 sessionId');
      const previous = session(a.expectedSessionId);
      const bindingOnly = Object.keys(a).every((key) =>
        ['memberId', 'actorId', 'sessionId', 'expectedSessionId'].includes(key),
      );
      // The lead and a newly created thread may register the same session concurrently.
      if (bindingOnly && m.sessionId === session(a.sessionId)) return m;
      check(m.sessionId === previous, '成员绑定的会话已变更，请重新查看团队，保留已有会话');
    }
    const working = !create && this.#sql("SELECT 1 FROM packs WHERE assigneeId=? AND status='working'").get(m.id);
    if (!create && has(a, 'departmentId') && a.departmentId !== m.departmentId) {
      check(m.kind === 'worker', '负责人不能调岗');
      check(!actor || actor.kind === 'project', '调岗需要项目负责人操作');
      check(!working, '执行中的成员不能调岗');
      const oldBoss = this.#boss(m);
      m.departmentId = this.#get('departments', a.departmentId, p.id).id;
      const affected = this.#all(
        "SELECT id,updatedAt FROM packs WHERE assigneeId=? AND reviewerId=? AND status IN ('todo','rework','blocked')",
        m.id,
        oldBoss,
      );
      const newBoss = this.#boss(m);
      for (const row of affected) {
        this.#sql('UPDATE packs SET reviewerId=?,updatedAt=? WHERE id=?').run(
          newBoss,
          modified(row.updatedAt),
          row.id,
        );
      }
    }
    if (create || has(a, 'name')) m.name = nameOf(a.name);
    if (create || has(a, 'role')) m.role = string(a.role, '岗位', 128, true);
    if (has(a, 'description')) m.description = string(a.description, '岗位说明');
    if (has(a, 'effort')) m.effort = option(a.effort, ['medium', 'high', 'xhigh'], '推理强度');
    if (has(a, 'sessionId')) {
      const next = session(a.sessionId);
      check(!working || !m.sessionId || m.sessionId === next, '任务进行中，不能更换或解除会话绑定');
      m.sessionId = next;
    }
    if (!create && has(a, 'status')) {
      m.status = option(a.status, ['idle', 'working', 'waiting', 'sleeping'], '成员状态');
      check(m.kind === 'worker' || m.status !== 'working', workerOnly);
      check(!working || m.status === 'working', '成员正在执行任务，请先提交验收，或在无法继续时标记为受阻');
      if (m.status === 'working') this.#capacity(p, m.id);
    }
    this.#save('members', m, !create);
    this.#log(p.id, (create ? '新增成员' : '更新成员') + '「' + m.name + '」 · ' + m.role, m.id);
    return m;
  }
  #dependencies(p, ids, id) {
    const graph = new Map(
      this.#sql('SELECT id,dependsOn FROM packs WHERE projectId=?')
        .all(p.id)
        .map((row) => [row.id, JSON.parse(row.dependsOn)]),
    );
    const stack = [...ids],
      seen = new Set();
    while (stack.length) {
      const other = stack.pop();
      check(other !== id, '任务不能依赖自身，也不能形成循环依赖。请检查需要先验收的任务');
      check(graph.has(other), '所选的前置任务不存在或不属于该项目');
      if (seen.has(other)) continue;
      seen.add(other);
      for (const next of graph.get(other)) stack.push(next);
    }
    return ids;
  }
  #pack(op, a, actor) {
    const create = op === 'createPack';
    const w = create
      ? {
          id: randomUUID(),
          title: '',
          description: '',
          criteria: '',
          dependsOn: [],
          workload: 'normal',
          status: 'todo',
          progress: 0,
          output: '',
          feedback: '',
          reworkFeedback: '',
          revision: 0,
        }
      : this.#get('packs', a.packId);
    const p = this.#project(create ? a.projectId : w.projectId, actor);
    w.projectId = p.id;
    check(['todo', 'rework', 'blocked'].includes(w.status), '进行中、待验收和已验收的任务不可编辑');
    const previous = create ? null : this.#get('members', w.assigneeId, p.id);
    // Only assignments from before the worker-only rule can need this transfer.
    const legacy = previous && previous.kind !== 'worker';
    if (previous)
      check(this.#manages(actor, previous) || (legacy && actor.id === previous.id), '仅负责人可调整任务');
    const m = this.#get('members', create || has(a, 'assigneeId') ? a.assigneeId : w.assigneeId, p.id);
    // An editable pack with a previous submission is a returned assignment,
    // including when its author is temporarily blocked during corrections.
    if (!legacy && w.revision > 0) check(w.assigneeId === m.id, '请将原任务退回原执行人修改，验收人不得接手');
    check(m.kind === 'worker', workerOnly);
    check(this.#manages(actor, m), '仅负责人可分派本部门任务');
    if (legacy) {
      // Release of a running slot must happen separately through blockPack.
      // Preserve history, output, dependencies, revision and review feedback.
      if (w.status === 'blocked' && w.reworkFeedback) {
        w.feedback = w.reworkFeedback;
        w.reworkFeedback = '';
      }
      w.status = w.revision ? 'rework' : 'todo';
    }
    if (create || has(a, 'reviewerId') || w.assigneeId !== m.id) {
      w.reviewerId = a.reviewerId ? this.#get('members', a.reviewerId, p.id).id : this.#boss(m);
      check(w.reviewerId !== m.id, '执行人不能验收自己的任务');
    }
    w.assigneeId = m.id;
    if (create || has(a, 'title')) w.title = string(a.title, '任务名称', 256, true);
    if (has(a, 'criteria')) w.criteria = string(a.criteria, '验收标准');
    if (has(a, 'description')) w.description = string(a.description, '工作说明');
    if (has(a, 'workload')) w.workload = option(a.workload, ['normal', 'heavy'], '预计资源占用');
    if (has(a, 'dependsOn')) w.dependsOn = this.#dependencies(p, idList(a.dependsOn, '依赖'), w.id);
    w.updatedAt = modified(w.updatedAt);
    this.#save('packs', w, !create);
    const action = create ? '分配任务' : legacy ? previous.name + '移交任务' : '调整任务';
    this.#log(p.id, action + '「' + w.title + '」 · ' + m.name, m.id, w.id);
    return w;
  }
  #transition(op, a, actor) {
    const w = this.#get('packs', a.packId);
    const p = this.#project(w.projectId, actor);
    const m = this.#get('members', w.assigneeId, p.id);
    check(!has(a, 'expectedAssigneeId') || m.id === a.expectedAssigneeId, '任务的执行人已变更');
    check(!has(a, 'expectedSessionId') || m.sessionId === session(a.expectedSessionId), '成员绑定的会话已变更');
    check(!has(a, 'expectedUpdatedAt') || w.updatedAt === a.expectedUpdatedAt, '任务内容已变更');
    check(!has(a, 'expectedStatus') || w.status === a.expectedStatus, '任务状态已变更');
    const reviewing = op === 'reviewPack';
    const who = reviewing ? w.reviewerId : m.id;
    check(
      !actor || actor.id === who,
      reviewing ? '仅指定验收人可验收' : '仅执行人可操作任务。项目负责人和主管请下派给一线成员，不代修。',
    );
    if (!reviewing && op !== 'blockPack' && m.kind !== 'worker') {
      throw new Error(
        workerOnly +
          (w.status === 'working'
            ? '旧任务安全停手后由原执行人用 blockPack 记录交接，再用 updatePack 将原任务移交一线成员。'
            : '旧任务请用 updatePack 将原任务移交一线成员，保留已有成果。'),
      );
    }
    const title = '「' + w.title + '」';
    let event;
    if (op === 'startPack') {
      check(['todo', 'rework', 'blocked'].includes(w.status), '只有待开始、待修改或受阻的任务可以开始');
      // Recheck the exact active versions in the same transaction that claims the slot.
      // A publication may have landed after the desktop runner prepared its prompt.
      if (has(a, 'expectedContext')) {
        const current = this.#all(
          'SELECT revision FROM currentContext WHERE projectId=? AND archived=0 AND (departmentId IS NULL OR departmentId=?) ORDER BY revision DESC',
          p.id,
          m.departmentId,
        );
        check(
          current.length === a.expectedContext.length &&
            current.every((entry, i) => entry.revision === a.expectedContext[i]),
          '共享上下文已变更，请核对最新内容后重新启动',
        );
      }
      for (const id of w.dependsOn) {
        const dep = this.#get('packs', id, p.id);
        check(dep.status === 'done', '前置任务「' + dep.title + '」尚未通过验收');
      }
      check(
        !this.#sql("SELECT 1 FROM packs WHERE assigneeId=? AND status='working'").get(m.id),
        '该成员已在执行其他任务，请等待任务结束或改派给其他成员',
      );
      this.#capacity(p, m.id);
      if (w.workload === 'heavy') {
        const { maxHeavy, activeHeavy, reason, cooldownMs } = this.#limits();
        if (activeHeavy >= maxHeavy) {
          const error = new Error('暂时无法开始高负载任务。' + (reason || '已达到同时运行的上限，请稍后再试'));
          error.code = 'AO_HEAVY_LIMIT';
          if (cooldownMs > 0) {
            error.cooldownMs = cooldownMs;
            // A delayed MCP request must match the exact assignment originally checked.
            error.expected = {
              expectedAssigneeId: m.id,
              expectedSessionId: m.sessionId,
              expectedStatus: w.status,
              expectedUpdatedAt: w.updatedAt,
            };
          }
          throw error;
        }
        this.#sql('UPDATE officeLimits SET lastHeavyAt=? WHERE id=1').run(Date.now());
      }
      event = m.name + { todo: '开始执行', rework: '开始返工', blocked: '恢复执行' }[w.status] + title;
      if (w.status === 'blocked') {
        w.feedback = w.reworkFeedback;
        w.reworkFeedback = '';
      }
      w.status = 'working';
      m.status = 'working';
    } else if (reviewing) {
      check(w.status === 'review', '只有待验收的任务可以验收');
      check(
        !has(a, 'expectedRevision') || a.expectedRevision === w.revision,
        '交付版本已变化，请重新查看最新成果后再验收',
      );
      const accept = bool(a.accept, '验收结果');
      w.feedback = string(a.feedback, '退回原因', 4000, !accept);
      w.status = accept ? 'done' : 'rework';
      w.progress = accept ? 100 : 0;
      event =
        title +
        '第 ' +
        w.revision +
        ' 版' +
        (accept ? '通过验收' : m.kind === 'worker' ? '退回给「' + m.name + '」修改' : '退回，待移交一线成员修改') +
        (w.feedback ? ' · ' + w.feedback : '');
      const other = this.#sql(
        "SELECT status FROM packs WHERE assigneeId=? AND id<>? AND status IN ('working','review','blocked') ORDER BY status='working' DESC LIMIT 1",
      ).get(m.id, w.id);
      m.status = other?.status === 'working' ? 'working' : !accept ? 'idle' : other ? 'waiting' : 'sleeping';
    } else {
      check(w.status === 'working', '请先开始执行任务，再更新任务状态');
      if (op === 'progressPack') {
        w.progress = num(a.progress, '验收前进度', 0, 99);
        const note = string(a.note, '进度备注');
        event = title + '进度 ' + w.progress + '%' + (note ? ' · ' + note : '');
      } else if (op === 'blockPack') {
        // Keep the reviewer's instructions across a block/resume cycle.
        w.reworkFeedback = w.feedback;
        w.feedback = string(a.reason, '受阻原因', 4000, true);
        w.status = 'blocked';
        m.status = 'waiting';
        event = title + '受阻 · ' + w.feedback;
      } else {
        w.output = string(a.output, '交付成果', 60000, true);
        w.revision++;
        w.feedback = '';
        w.progress = 99;
        w.status = 'review';
        m.status = 'waiting';
        event = m.name + '提交' + title + '第 ' + w.revision + ' 版 · ' + w.output;
      }
    }
    w.updatedAt = modified(w.updatedAt);
    this.#sql('UPDATE members SET status=? WHERE id=?').run(m.status, m.id);
    this.#log(p.id, event, who, w.id);
    this.#save('packs', w, true);
    if (reviewing && w.status === 'rework') {
      if (m.kind !== 'worker')
        return {
          ...w,
          handoff: {
            packId: w.id,
            needsDelegation: true,
            memberId: null,
            sessionId: null,
            next: '旧任务曾由管理者执行，禁止唤醒管理者返工。由负责人用 updatePack 将原任务移交一线成员，保留版本和复验要求。',
          },
        };
      return {
        ...w,
        handoff: {
          packId: w.id,
          memberId: m.id,
          sessionId: m.sessionId,
          next: '验收人不要代修。按 dispatch 将原任务和修改要求交回原执行人，待其提交新版后复验。',
        },
      };
    }
    return w;
  }
}

module.exports = { Store, defaultDbPath };
