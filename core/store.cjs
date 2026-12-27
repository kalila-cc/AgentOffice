'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const { mkdirSync } = fs;
const { crc32 } = require('node:zlib');
const path = require('node:path');
const os = require('node:os');
const { capacity: defaultCapacity, observePressure, point } = require('./capacity.cjs');
// Private state travels with the existing MCP retry guards, never via JSON.
const admission = Symbol('heavy admission');
const historyLimit = 2000;
const disciplines = ['auto', 'development', 'quality', 'architecture', 'art', 'other'];
const activityLabels = { review: '验收中', coordinate: '协调中', report: '整理汇报' };
const activityKinds = [...Object.keys(activityLabels), 'progress', 'pause', 'finish'];
// Coordination is visible on the organization chart without using a worker slot.
const usesSlot = (m) => m.status === 'working' && (!m.activity || m.kind === 'worker');
// These actions survive only in the event log after a transfer or an activity ends.
// Creating a role, binding a session and merely receiving a task are not work.
function recordedWork({ text, packId }) {
  if (packId) {
    if (/^(?:分配|调整)任务「/.test(text)) return false;
    return /(?:开始执行|开始返工|恢复执行|继续执行|开始验收)「|^「.*」第 \d+ 版(?:通过验收|退回)/.test(text);
  }
  if (/^(?:创建|更新|新增)(?:项目|部门|成员)「/.test(text)) return false;
  return /(?:开始|完成|暂停)(?:协调|整理汇报)(?: · |$)|开始工作$/.test(text);
}
const phases = {
  analysis: '只读分析', development: '开发', check: '轻量自检', build: '构建',
  verify: '高负载验证', benchmark: '性能基准测试', report: '整理结果',
};
const heavyPhase = (phase) => ['build', 'verify', 'benchmark'].includes(phase);
const quietPhase = (phase) => phase === 'analysis' || phase === 'report';
function phaseHold(pack, limits) {
  if (limits.benchmarkActive && !quietPhase(pack.phase)) return '性能基准测试进行中，仅允许只读分析和整理结果';
  if (pack.phase === 'benchmark' && limits.interfering) return '等待其他开发、构建或验证结束，再做性能基准测试';
  return '';
}
function phaseSummary(w) {
  if (!w.phase) return {};
  const i = w.phases.indexOf(w.phase);
  return {
    phase: w.phase, nextPhase: w.phases[i + 1] ?? null, updatedAt: w.updatedAt,
    ...(i > 0 && ['todo','rework'].includes(w.status) && { resumePhase: true }),
  };
}
function enterPhase(w, phase) {
  w.phase = phase;
  w.workload = heavyPhase(phase) ? 'heavy' : 'normal';
}

function projectCapacity(project, active, limits) {
  const shared = limits?.workers;
  const auto = !!project.autoActive;
  const available = Math.max(
    0,
    Math.min(auto && shared ? Infinity : project.maxActive - active, shared?.available ?? Infinity),
  );
  const capped = !auto && active >= project.maxActive;
  return {
    active,
    max: active + available,
    available,
    mode: auto ? 'auto' : 'manual',
    ...(!auto && { manual: project.maxActive }),
    ...(shared && { machineActive: shared.active, machineMax: shared.max }),
    ...(!available && { reason: capped || !shared ? '已达到项目同时工作人数上限' : shared.reason }),
  };
}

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
CREATE TABLE IF NOT EXISTS officePressure(
  id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL, samples TEXT NOT NULL
) STRICT;
INSERT OR IGNORE INTO officePressure VALUES(1,0,'[]');
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
  leadId TEXT NOT NULL REFERENCES members(id) DEFERRABLE INITIALLY DEFERRED,
  maxActive INTEGER NOT NULL CHECK(maxActive BETWEEN 1 AND 100),
  archived INTEGER NOT NULL CHECK(archived IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS projectCovers(
  projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  revision TEXT NOT NULL, mimeType TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  image BLOB NOT NULL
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
CREATE TABLE IF NOT EXISTS memberActivities(
  memberId TEXT PRIMARY KEY REFERENCES members(id), id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('review','coordinate','report')),
  packId TEXT REFERENCES packs(id), revision INTEGER, note TEXT NOT NULL,
  startedAt TEXT NOT NULL, updatedAt TEXT NOT NULL, expiresAt TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS active_review ON memberActivities(packId) WHERE packId IS NOT NULL;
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
CREATE TABLE IF NOT EXISTS heavyStarts(
  seq INTEGER PRIMARY KEY, requestId TEXT UNIQUE NOT NULL, projectId TEXT NOT NULL,
  packId TEXT NOT NULL, memberId TEXT NOT NULL, outcome TEXT NOT NULL,
  checkedAt TEXT NOT NULL, details TEXT NOT NULL, samples TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS starts_project ON heavyStarts(projectId,seq);
CREATE INDEX IF NOT EXISTS starts_pack ON heavyStarts(projectId,packId,outcome,seq);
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

const reads = new Set(['list', 'snapshot', 'getPack', 'inbox', 'getLimits', 'context', 'heavyLog']);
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
  // An unset flag lets older projects receive suggestions without classifying them permanently.
  if (obj.hasDevelopment === null) delete obj.hasDevelopment;
  else if ('hasDevelopment' in obj) obj.hasDevelopment = !!obj.hasDevelopment;
  if (obj.hasArt === null) delete obj.hasArt;
  else if ('hasArt' in obj) obj.hasArt = !!obj.hasArt;
  if ('maxActive' in obj) obj.autoActive = obj.autoActive == null ? obj.maxActive === 4 : !!obj.autoActive;
  if ('archived' in obj) obj.archived = !!obj.archived;
  if ('read' in obj) obj.read = !!obj.read;
  if (obj.completed === 1) obj.completed = true;
  else if (obj.completed === 0) delete obj.completed;
  if ('dependsOn' in obj) obj.dependsOn = JSON.parse(obj.dependsOn);
  if (obj.waitInfo) obj.waitInfo = JSON.parse(obj.waitInfo);
  else if (obj.waitInfo === null) delete obj.waitInfo;
  if (obj.writeScope === null) delete obj.writeScope;
  if (obj.readOnlyScope === null) delete obj.readOnlyScope;
  if (obj.scopeRequestId === null) delete obj.scopeRequestId;
  if (obj.phases) obj.phases = JSON.parse(obj.phases);
  else if ('phases' in obj) {
    delete obj.phases;
    delete obj.phase;
  }
  return obj;
}
const encode = (v) => (Array.isArray(v) ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v);

// Keep images separate from snapshots and events. Neither source paths nor
// encoded images are part of a project's public fields.
const coverInfo = 'revision,mimeType,width,height,length(image) AS bytes';
const maxCoverBytes = 8 * 1024 * 1024;
const coverSizeError = '封面图片不能为空或超过 8 MiB';
const invalidCover = '图片损坏或格式不支持，请使用静态 PNG、JPEG 或 WebP 图片';
const coverTypes = { '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function readCoverFile(file) {
  const local = process.platform === 'win32' ? /^[a-z]:[\\/][^:]*$/i.test(file) : file.startsWith('/') && !file.startsWith('//');
  check(local && path.isAbsolute(file), '请提供本机图片的绝对路径，不支持网址或网络路径');
  const type = coverTypes[path.extname(file).toLowerCase()];
  check(type, invalidCover);
  let fd, bytes;
  try {
    if (!fs.lstatSync(file).isFile()) throw Error();
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw Error();
    // Read only the checked length, even if the input is being rewritten.
    if (stat.size > 0 && stat.size <= maxCoverBytes) {
      bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < bytes.length;) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!n) throw Error();
        offset += n;
      }
    }
  } catch {
    throw Error('无法读取封面，请检查本机图片路径和读取权限');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  check(bytes, coverSizeError);
  return { bytes, type };
}

function readCoverBase64(input) {
  const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(input);
  const body = prefix ? input.slice(prefix[0].length) : input;
  check(body.length <= Math.ceil(maxCoverBytes / 3) * 4, coverSizeError);
  const bytes = Buffer.from(body, 'base64');
  check(bytes.length && bytes.toString('base64') === body, '封面的 Base64 编码无效');
  check(bytes.length <= maxCoverBytes, coverSizeError);
  return { bytes, type: prefix?.[1].toLowerCase() };
}

// Validate the container, static frame and pixel budget before storing.
// The desktop's image decoder handles the compressed pixel data.
function coverFrame(b) {
  if (b.length >= 45 && b.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    let data = false;
    for (let i = 8; i + 12 <= b.length;) {
      const length = b.readUInt32BE(i);
      const kind = b.toString('latin1', i + 4, i + 8);
      const end = i + 8 + length;
      check(end + 4 <= b.length && crc32(b.subarray(i + 4, end)) === b.readUInt32BE(end), invalidCover);
      if (i === 8) check(kind === 'IHDR' && length === 13, invalidCover);
      else check(kind !== 'IHDR' && kind !== 'acTL', invalidCover);
      if (kind === 'IDAT' && length) data = true;
      if (kind === 'IEND') {
        check(data && !length && end + 4 === b.length, invalidCover);
        return ['image/png', b.readUInt32BE(16), b.readUInt32BE(20)];
      }
      i = end + 4;
    }
  } else if (b.length >= 20 && b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length - 2) === 0xffd9) {
    let frame;
    for (let i = 2; i + 4 <= b.length && b[i] === 0xff;) {
      while (b[i] === 0xff) i++;
      if (i + 3 > b.length) break;
      const marker = b[i++];
      const length = b.readUInt16BE(i);
      check(length >= 2 && i + length < b.length - 2, invalidCover);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        check(!frame && length >= 11, invalidCover);
        frame = ['image/jpeg', b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)];
      }
      if (marker === 0xda && frame && length >= 8) return frame;
      i += length;
    }
  } else if (b.length >= 25 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    check(b.readUInt32LE(4) + 8 === b.length, invalidCover);
    let canvas, frame;
    for (let i = 12; i < b.length;) {
      check(i + 8 <= b.length, invalidCover);
      const kind = b.toString('latin1', i, i + 4);
      const n = b.readUInt32LE(i + 4);
      i += 8;
      check(i + n + (n & 1) <= b.length && !['ANIM', 'ANMF'].includes(kind), invalidCover);
      if (kind === 'VP8X') {
        check(i === 20 && n === 10 && !(b[i] & 2), invalidCover);
        canvas = [1 + b.readUIntLE(i + 4, 3), 1 + b.readUIntLE(i + 7, 3)];
      } else if (kind === 'VP8 ') {
        check(!frame && n > 10 && b.readUIntBE(i + 3, 3) === 0x9d012a, invalidCover);
        frame = [b.readUInt16LE(i + 6) & 0x3fff, b.readUInt16LE(i + 8) & 0x3fff];
      } else if (kind === 'VP8L') {
        check(!frame && n > 5 && b[i] === 0x2f, invalidCover);
        const bits = b.readUInt32LE(i + 1);
        frame = [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
      }
      i += n + (n & 1);
    }
    if (frame && (!canvas || canvas.every((v, i) => v === frame[i]))) return ['image/webp', ...frame];
  }
  throw Error(invalidCover);
}

function prepareCover(a) {
  check(Number(has(a, 'imagePath')) + Number(has(a, 'imageBase64')) + Number(a.clear === true) === 1,
    '请只选一种方式传入 imagePath、imageBase64 或 clear=true');
  if (a.clear === true) return null;
  const { bytes, type } = has(a, 'imagePath')
    ? readCoverFile(string(a.imagePath, '图片路径', 4096, true))
    : readCoverBase64(string(a.imageBase64, '图片编码', 11184844, true));
  const [mimeType, width, height] = coverFrame(bytes);
  check(!type || type === mimeType, '封面格式与文件扩展名或声明的图片类型不一致');
  check(width && height && width <= 8192 && height <= 8192 && width * height <= 16777216,
    '图片尺寸无效，单边最多 8192 像素，总计最多 16777216 像素');
  const revision = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  return { bytes, mimeType, width, height, revision };
}

class Store {
  constructor(file = defaultDbPath(), { capacity, readOnly = false } = {}) {
    if (!readOnly && file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.capacity = capacity || defaultCapacity;
    this.useSensor = !capacity && !!point;
    this.shareSensor = this.useSensor && file !== ':memory:';
    this.samples = [];
    this.readOnly = readOnly;
    const db = (this.db = new DatabaseSync(file, { readOnly }));
    this.statements = new Map();
    this.observations = new Map();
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
      if (!db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='hasDevelopment'").get())
        db.exec('ALTER TABLE projects ADD COLUMN hasDevelopment INTEGER CHECK(hasDevelopment IN (0,1))');
      if (!db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='hasArt'").get())
        db.exec('ALTER TABLE projects ADD COLUMN hasArt INTEGER CHECK(hasArt IN (0,1))');
      // Old releases did not distinguish the default of four from an explicit four.
      if (!db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='autoActive'").get())
        db.exec('ALTER TABLE projects ADD COLUMN autoActive INTEGER CHECK(autoActive IN (0,1))');
      const addDiscipline = "ALTER TABLE departments ADD COLUMN discipline TEXT NOT NULL DEFAULT 'auto' " +
        "CHECK(discipline IN ('" + disciplines.join("','") + "'))";
      if (!db.prepare("SELECT 1 FROM pragma_table_info('departments') WHERE name='discipline'").get()) {
        db.exec(addDiscipline);
      } else if (!db.prepare("SELECT sql FROM sqlite_schema WHERE name='departments'").get().sql.includes("'art'")) {
        // Expand the old column CHECK in the same transaction. Keep department
        // IDs, row order, bindings and all existing discipline values intact.
        db.exec('ALTER TABLE departments RENAME COLUMN discipline TO previousDiscipline');
        db.exec(addDiscipline);
        db.exec('UPDATE departments SET discipline=previousDiscipline');
        db.exec('ALTER TABLE departments DROP COLUMN previousDiscipline');
      }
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
      if (!columns.includes('phases')) db.exec('ALTER TABLE packs ADD COLUMN phases TEXT');
      if (!columns.includes('phase')) db.exec('ALTER TABLE packs ADD COLUMN phase TEXT');
      if (!columns.includes('writeScope')) db.exec('ALTER TABLE packs ADD COLUMN writeScope TEXT');
      if (!columns.includes('readOnlyScope')) db.exec('ALTER TABLE packs ADD COLUMN readOnlyScope TEXT');
      if (!columns.includes('scopeRequestId')) db.exec('ALTER TABLE packs ADD COLUMN scopeRequestId TEXT REFERENCES reports(id)');
      // Keep time and cause on the original event. Editing a task later must
      // not move the start of a wait or create another notification.
      if (!db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='waitInfo'").get())
        db.exec('ALTER TABLE events ADD COLUMN waitInfo TEXT');
      if (!db.prepare("SELECT 1 FROM pragma_table_info('reports') WHERE name='completed'").get())
        db.exec('ALTER TABLE reports ADD COLUMN completed INTEGER NOT NULL DEFAULT 0 CHECK(completed=0 OR (completed=1 AND toId IS NULL))');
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
    clearTimeout(this.nextSample);
    clearInterval(this.observer);
    this.observations.clear();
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
  #log(projectId, text, memberId = null, packId = null, waitInfo) {
    this.#save('events', { id: randomUUID(), projectId, text, createdAt: now(), packId, memberId,
      ...(waitInfo && { waitInfo: JSON.stringify(waitInfo) }) });
  }
  #recordAdmission(trace, outcome) {
    const { requestId, projectId, packId, memberId, ...details } = trace;
    const last = details.checks.at(-1);
    if (!last) return;
    try {
      if (outcome === 'rejected') {
        // Count all projects in limits, but only identify work from this one.
        details.running = this.#all(
          "SELECT id,title,assigneeId FROM packs WHERE projectId=? AND status='working' AND workload='heavy' LIMIT 16",
          projectId,
        );
      }
      // Order by the final check, even when a newer request for the same
      // pack was rejected while an earlier request was waiting.
      this.#sql(
        `INSERT INTO heavyStarts(requestId,projectId,packId,memberId,outcome,checkedAt,details)
         VALUES(?,?,?,?,?,?,?) ON CONFLICT(requestId) DO UPDATE SET
         seq=excluded.seq,outcome=excluded.outcome,checkedAt=excluded.checkedAt,details=excluded.details`,
      ).run(requestId, projectId, packId, memberId, outcome, last.at, JSON.stringify(details));
      if (details.checks.length === 1)
        this.#sql(
          'DELETE FROM heavyStarts WHERE projectId=? AND seq <= (SELECT seq FROM heavyStarts WHERE projectId=? ORDER BY seq DESC LIMIT 1 OFFSET ?)',
        ).run(projectId, projectId, historyLimit);
    } catch (error) {
      // Logging is best effort. Do not turn an accepted start into a rejection.
      console.error('高负载任务启动记录写入失败', error.code);
    }
  }
  #observe(requestId) {
    // A single bounded local sampler per connection. No polls of the model,
    // changes to admission decisions, or timers keeping a CLI process alive.
    if (!this.observations.size) {
      const sample = observePressure();
      this.observer = setInterval(() => {
        try {
          const point = sample();
          for (const [id, series] of this.observations) {
            if (!series) {
              // A second rejection came midway through this sampling window.
              this.observations.set(id, []);
              continue;
            }
            series.push(point);
            if (series.length < 6) continue;
            this.observations.delete(id);
            this.#sql('UPDATE heavyStarts SET samples=? WHERE requestId=?').run(JSON.stringify(series), id);
          }
        } catch (error) {
          this.observations.clear();
          console.error('负载复测记录写入失败', error.code);
        }
        if (!this.observations.size) clearInterval(this.observer);
      }, 1000).unref();
    }
    this.observations.set(requestId, this.observations.size ? null : []);
  }
  #heavyLog(a, actor) {
    const p = this.#project(a.projectId, actor, false);
    const limit = num(a.limit ?? 10, '每页条数', 1, 100);
    const offset = num(a.offset ?? 0, '偏移量', 0, Number.MAX_SAFE_INTEGER);
    const rejected = bool(a.onlyRejected ?? true, '只查拒绝');
    const filters = ['h.projectId=?'],
      params = [p.id];
    if (a.packId) {
      filters.push('h.packId=?');
      params.push(this.#get('packs', a.packId, p.id).id);
    }
    if (a.memberId) {
      filters.push('h.memberId=?');
      params.push(this.#get('members', a.memberId, p.id).id);
    }
    const where = filters.join(' AND ');
    // The read-only desktop may open an older DB before a writer migrates it.
    if (!this.#sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='heavyStarts'").get())
      return { total: 0, offset, counts: {}, items: [] };
    const counts = Object.fromEntries(
      this.#all(
        'SELECT outcome,count(*) n FROM heavyStarts h WHERE ' + where + ' GROUP BY outcome',
        ...params,
      ).map((row) => [row.outcome, row.n]),
    );
    const total = rejected ? counts.rejected || 0 : Object.values(counts).reduce((sum, n) => sum + n, 0);
    const items = this.#all(
      `SELECT h.requestId,h.projectId,h.packId,h.memberId,h.outcome,h.checkedAt,h.details,h.samples,
        CASE WHEN h.outcome='rejected' THEN
          (SELECT s.checkedAt FROM heavyStarts s WHERE s.projectId=h.projectId AND s.packId=h.packId
           AND s.seq>h.seq AND s.outcome='started' ORDER BY s.seq LIMIT 1)
        END nextStartedAt FROM heavyStarts h WHERE ` +
        where +
        (rejected ? " AND h.outcome='rejected'" : '') +
        ' ORDER BY h.seq DESC LIMIT ? OFFSET ?',
      ...params,
      limit,
      offset,
    ).map(({ details, samples, ...row }) => ({
      ...row,
      ...JSON.parse(details),
      samples: samples ? JSON.parse(samples) : [],
      ...(row.nextStartedAt && { untilStartMs: Date.parse(row.nextStartedAt) - Date.parse(row.checkedAt) }),
    }));
    return { total, offset, counts, items };
  }
  #readSamples() {
    if (
      !this.shareSensor ||
      (this.readOnly && !this.#sql("SELECT 1 FROM sqlite_master WHERE name='officePressure'").get())
    )
      return;
    const row = this.#sql('SELECT at,samples FROM officePressure WHERE id=1').get();
    if (row && row.at > (this.samples.at(-1)?.at || 0) && row.at <= Date.now()) {
      this.samples = JSON.parse(row.samples);
    }
    return row?.at || 0;
  }
  #sample(cold) {
    const next = point(cold);
    this.samples = [
      ...this.samples.filter((s) => next.at >= s.at && next.at - s.at <= 14000).slice(-5),
      next,
    ];
  }
  #scheduleSample() {
    if (!this.shareSensor || this.readOnly || this.nextSample) return;
    // Only one client publishes each window. A new connection can take over
    // if the previous one closes. No model calls, project events or open handles.
    this.nextSample = setTimeout(() => {
      this.nextSample = null;
      try {
        if (!this.#activeCount()) return;
        const previous = this.#readSamples();
        const age = Date.now() - previous;
        if (age >= 0 && age < 1700) return;
        this.#sample(false);
        const at = this.samples.at(-1).at;
        const written = this.#sql('UPDATE officePressure SET at=?,samples=? WHERE id=1 AND at=?').run(
          at,
          JSON.stringify(this.samples),
          previous,
        );
        if (written.changes) this.#scheduleSample();
      } catch (e) {
        console.error('整机采样暂时不可用', e.code);
      }
    }, 2000).unref();
  }
  // Keep actor checks, transition guards, event insertion and writes in one transaction.
  // A snapshot also has a read transaction so clients never observe mixed revisions.
  call(op, args = {}) {
    check(this.db.isOpen, '数据库已关闭');
    check(typeof op === 'string' && args && typeof args === 'object' && !Array.isArray(args), '操作参数无效');
    const write = !reads.has(op);
    check(!this.readOnly || !write, '桌面端仅支持查看');
    if (op === 'setProjectCover') {
      // Check ownership before touching a file, then recheck in the write transaction.
      this.#coverOwner(args);
      args = { ...args, cover: prepareCover(args) };
    }
    if (op === 'startPack') args = { ...args };
    if (
      this.useSensor &&
      (op === 'startPack' ||
        op === 'getLimits' ||
        op === 'setLimits' ||
        (op === 'snapshot' && args.includeLimits) ||
        (op === 'updateMember' && (args.status === 'working' || args.activity === 'review' || args.activity === 'report')))
    ) {
      this.#readSamples();
      const age = Date.now() - (this.samples.at(-1)?.at || 0);
      if (age < 0 || age > 2400) this.#sample(true);
      this.#scheduleSample();
    }
    try {
      this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      // Keep the writer lock until the failed decision is recorded. No other
      // process can start the same pack between the rollback and the log.
      if (op === 'startPack') this.db.exec('SAVEPOINT beforeStart');
      const actor = has(args, 'actorId') && args.actorId != null ? this.#get('members', args.actorId) : null;
      const value = this.#apply(op, args, actor);
      if (args[admission]) this.#recordAdmission(args[admission], 'started');
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      const trace = args[admission];
      if (trace && this.db.isTransaction && error.code !== 'ERR_SQLITE_ERROR') {
        try {
          this.db.exec('ROLLBACK TO beforeStart');
          const denied = ['AO_PROJECT_LIMIT', 'AO_HEAVY_LIMIT'].includes(error.code);
          const waiting = error.cooldownMs && trace.source === 'mcp' && trace.checks.length < 3;
          const outcome = waiting ? 'deferred' : denied ? 'rejected' : 'interrupted';
          this.#recordAdmission(trace, outcome);
          this.db.exec('COMMIT');
          const last = trace.checks.at(-1);
          if (outcome === 'rejected' && ['cpu', 'memory', 'gpu', 'vram'].includes(last.gate)) {
            this.#observe(trace.requestId);
          }
        } catch {
          // A diagnostics failure must not mask the original refusal.
        }
      }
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
  #coverOwner(a) {
    const p = this.#project(a.projectId, null);
    check(a.actorId === p.leadId, '请传项目负责人的 actorId 设置封面');
    return p;
  }
  #hasCovers() {
    return !this.readOnly || this.#sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projectCovers'").get();
  }
  // Desktop only. No MCP or CLI operation exposes the image bytes.
  coverImage(projectId, revision) {
    if (!this.#hasCovers()) return;
    return this.#sql('SELECT mimeType,image FROM projectCovers WHERE projectId=? AND revision=?').get(projectId, revision);
  }
  #setCover(a) {
    const p = this.#coverOwner(a);
    const old = this.#sql('SELECT ' + coverInfo + ' FROM projectCovers WHERE projectId=?').get(p.id);
    const cover = a.cover;
    if (old?.revision === cover?.revision) return { projectId: p.id, cover: old ?? null, changed: false };
    if (cover) {
      this.#sql('INSERT INTO projectCovers(projectId,revision,mimeType,width,height,image) VALUES(?,?,?,?,?,?) ' +
        'ON CONFLICT(projectId) DO UPDATE SET revision=excluded.revision,mimeType=excluded.mimeType,' +
        'width=excluded.width,height=excluded.height,image=excluded.image')
        .run(p.id, cover.revision, cover.mimeType, cover.width, cover.height, cover.bytes);
    } else {
      this.#sql('DELETE FROM projectCovers WHERE projectId=?').run(p.id);
    }
    this.#log(p.id, '更新项目「' + p.name + '」' + (cover ? '封面' : '封面，已恢复默认图'), p.leadId);
    return { projectId: p.id, cover: cover && { ...cover, bytes: cover.bytes.length }, changed: true };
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
  #qualityWorker(member) {
    return member.kind === 'worker' &&
      this.#get('departments', member.departmentId, member.projectId).discipline === 'quality';
  }
  // Only explicit department disciplines route reviews. Never infer authority
  // from a department name, a task title or the wording of a job description.
  #reviewer(project, worker, requested) {
    const dept = this.#get('departments', worker.departmentId, project.id);
    const selected = requested ? this.#get('members', requested, project.id) : null;
    check(selected?.id !== worker.id, '执行人不能验收自己的任务');
    if (project.hasDevelopment === false || dept.discipline !== 'development' ||
        !this.#sql("SELECT 1 FROM departments WHERE projectId=? AND discipline='quality' LIMIT 1").get(project.id))
      return selected?.id ?? dept.leadId;
    if (selected) {
      check(this.#qualityWorker(selected), '研发原任务只指定一名质量组一线验收人。可省略 reviewerId 自动分配，无需另建验收任务。');
      return selected.id;
    }
    // Reservations count before submission as well. Select inside the write
    // transaction so a batch of assignments spreads across available reviewers.
    const next = this.#sql(`
      SELECT q.id FROM members q JOIN departments d ON d.id=q.departmentId
      LEFT JOIN (SELECT reviewerId, count(*) AS pending FROM packs
                 WHERE projectId=? AND status<>'done' GROUP BY reviewerId) w ON w.reviewerId=q.id
      LEFT JOIN memberActivities a ON a.memberId=q.id AND a.expiresAt>?
      WHERE q.projectId=? AND d.discipline='quality' AND q.kind='worker' AND q.id<>?
      ORDER BY q.sessionId='', coalesce(w.pending, 0), (q.status='working' OR a.id IS NOT NULL), q.rowid LIMIT 1
    `).get(project.id, now(), project.id, worker.id);
    check(next, '质量组尚无一线验收人，请先用 createMember 补岗，再分配研发任务。');
    return next.id;
  }
  #canAssignReview(project, pack, worker, actor, args) {
    // A QA lead may choose a specialist within the assigned QA team. This
    // grants no control over the developer's scope, work, or past decisions.
    if (actor?.kind !== 'lead' || !args.reviewerId || pack.revision || project.hasDevelopment === false ||
        !Object.keys(args).every((key) => ['actorId', 'packId', 'reviewerId'].includes(key)) ||
        worker.kind !== 'worker' || this.#get('departments', worker.departmentId, project.id).discipline !== 'development' ||
        this.#get('departments', actor.departmentId, project.id).discipline !== 'quality') return false;
    return this.#get('members', pack.reviewerId, project.id).departmentId === actor.departmentId &&
      this.#get('members', args.reviewerId, project.id).departmentId === actor.departmentId;
  }
  #hasActivities() {
    return !this.readOnly || !!this.#sql("SELECT 1 FROM sqlite_master WHERE name='memberActivities'").get();
  }
  // Derive presence from the full project before filtering by department or member.
  // Keep the persisted status for slot accounting and older clients. Never write on read.
  #resolveMembers(projectId, members, snapshot, executionOnly = false) {
    const team = snapshot?.members ?? this.#all('SELECT id,departmentId,kind FROM members WHERE projectId=?', projectId);
    const packs = snapshot?.packs ?? this.#all('SELECT assigneeId,reviewerId,status FROM packs WHERE projectId=?', projectId);
    const department = new Map(team.map((m) => [m.id, m.departmentId]));
    const leads = new Map(team.filter((m) => m.kind === 'lead').map((m) => [m.departmentId, m.id]));
    const owner = team.find((m) => m.kind === 'project').id;
    const running = new Set(), pending = new Set(), worked = new Set();
    for (const pack of packs) {
      const { assigneeId, reviewerId, status } = pack;
      // Managers wait for the same deliveries counted by their progress cards.
      const scope = status === 'done' ? worked : pending;
      scope.add(assigneeId).add(leads.get(department.get(assigneeId))).add(owner);
      if (status === 'working') running.add(assigneeId);
      if (status === 'review') pending.add(reviewerId);
      if (status === 'done' || status === 'rework') worked.add(reviewerId);
    }
    const unknown = new Map();
    for (const m of members) {
      if (m.status === 'working' || running.has(m.id)) m.status = 'working';
      else if (pending.has(m.id)) m.status = 'waiting';
      else if (worked.has(m.id)) m.status = 'sleeping';
      else {
        m.status = 'idle';
        unknown.set(m.id, m);
      }
    }
    if (!unknown.size) return;
    const history = executionOnly ? null : snapshot;
    const markWorked = (id) => {
      if (unknown.has(id)) {
        unknown.get(id).status = 'sleeping';
        unknown.delete(id);
      }
    };
    const reports = history?.reports ?? this.#all('SELECT DISTINCT fromId FROM reports WHERE projectId=?', projectId);
    for (const r of reports) markWorked(r.fromId);
    if (!unknown.size) return;
    const events = history?.events ?? this.#sql(
      'SELECT memberId,packId,text FROM events WHERE projectId=? AND memberId IS NOT NULL ORDER BY rowid DESC',
    ).iterate(projectId);
    for (const e of events) {
      if (unknown.has(e.memberId) && recordedWork(e)) markWorked(e.memberId);
      if (!unknown.size) break;
    }
  }
  #activeCount(projectId = null, exceptId = '') {
    const filter = " FROM members WHERE (? IS NULL OR projectId=?) AND id<>? AND ";
    const args = [projectId, projectId, exceptId];
    if (!this.#hasActivities())
      return this.#sql('SELECT count(*) n' + filter + "status='working'").get(...args).n;
    return this.#sql('SELECT count(*) n' + filter +
      "(status='working' OR (kind='worker' AND id IN (SELECT memberId FROM memberActivities WHERE expiresAt>?)))",
    ).get(...args, now()).n;
  }
  #capacity(p, memberId, limits, heavy = false) {
    const n = this.#activeCount(p.id, memberId);
    const budget = projectCapacity(p, n, limits);
    const manual = !p.autoActive && n >= p.maxActive;
    const hardwareGate =
      heavy &&
      limits.activeHeavy >= limits.maxHeavy &&
      ['memory', 'cpu', 'gpu', 'vram', 'heavy_limit'].includes(limits.gate);
    if (!budget.available && (manual || !hardwareGate)) {
      const error = new Error(
        manual
          ? '项目最多允许 ' + p.maxActive + ' 人同时工作，请等其他成员完成任务后再试'
          : budget.reason + '，请等名额恢复',
      );
      error.code = 'AO_PROJECT_LIMIT';
      error.active = n;
      error.budget = budget;
      throw error;
    }
    return budget;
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
  #limits(existingWorker = false) {
    const row = this.#limitRow();
    if (this.useSensor) {
      this.#readSamples();
      row.active = this.#activeCount() - Number(existingWorker);
    }
    const limits = this.capacity(row, this.samples);
    check(
      Number.isSafeInteger(limits?.maxHeavy) && limits.maxHeavy >= 0,
      '暂时无法判断还能启动多少项高负载任务',
    );
    const result = { ...limits, activeHeavy: row.activeHeavy };
    if (!this.readOnly || this.#sql("SELECT 1 FROM pragma_table_info('packs') WHERE name='phase'").get()) {
      // Share isolation across all projects in the same transaction as admission.
      const benchmark = this.#sql("SELECT 1 FROM packs WHERE phase='benchmark' AND status IN ('working','todo','rework','blocked') LIMIT 1").get();
      if (benchmark) {
        const active = this.#sql("SELECT 1 FROM packs WHERE phase='benchmark' AND status='working' LIMIT 1").get();
        if (active) {
          result.benchmarkActive = true;
          result.maxHeavy = row.activeHeavy;
          result.available = 0;
          result.gate = 'benchmark';
          result.reason = phaseHold({}, result);
          delete result.cooldownMs;
        } else {
          result.interfering = this.#sql("SELECT count(*) n FROM packs WHERE status='working' AND (phase IS NULL OR phase NOT IN ('analysis','report'))").get().n;
          if (this.#hasActivities()) result.interfering += this.#sql(
            "SELECT count(*) n FROM memberActivities a JOIN members m ON m.id=a.memberId WHERE a.kind='review' AND m.kind='worker' AND a.expiresAt>?",
          ).get(now()).n;
        }
      }
    }
    return result;
  }
  #apply(op, a, actor) {
    if (op === 'heavyLog') return this.#heavyLog(a, actor);
    if (op === 'context') return this.#context(a, actor);
    if (op === 'saveContext') return this.#saveContext(a, actor);
    if (op === 'getLimits') {
      const limits = this.#limits();
      if (a.projectId) {
        const p = this.#project(a.projectId, actor, false);
        return { ...limits, project: projectCapacity(p, this.#activeCount(p.id), limits) };
      }
      return limits;
    }
    if (op === 'setLimits') {
      check(!actor, '高负载任务上限由本机用户配置，成员无权修改');
      const maxHeavy = num(a.maxHeavy, '高负载任务上限', 0, 16);
      const { activeHeavy } = this.#limitRow();
      check(!maxHeavy || maxHeavy >= activeHeavy, '高负载任务上限不能低于当前运行数量（' + activeHeavy + ' 个）');
      this.#sql('UPDATE officeLimits SET maxHeavy=? WHERE id=1').run(maxHeavy);
      return this.#limits();
    }
    if (op === 'setProjectCover') return this.#setCover(a);
    if (op === 'list') {
      const projects = actor
        ? [this.#get('projects', actor.projectId)]
        : this.#all('SELECT * FROM projects ORDER BY rowid DESC');
      if (this.#hasCovers()) {
        const byId = new Map(projects.map((p) => [p.id, p]));
        for (const { projectId, ...info } of this.#all('SELECT projectId,' + coverInfo + ' FROM projectCovers')) {
          const item = byId.get(projectId);
          if (item) item.cover = info;
        }
      }
      return projects;
    }
    if (op === 'getPack') return this.#get('packs', a.packId, actor?.projectId);
    if (op === 'inbox') {
      const m = this.#get('members', a.memberId);
      check(!actor || actor.id === m.id, '仅能读取自己的收件箱');
      return this.#all('SELECT * FROM reports WHERE toId=? AND read=0 ORDER BY rowid DESC', m.id);
    }
    if (op === 'snapshot') {
      const project = this.#project(a.projectId, actor, false);
      if (this.#hasCovers()) {
        const cover = this.#sql('SELECT ' + coverInfo + ' FROM projectCovers WHERE projectId=?').get(project.id);
        if (cover) project.cover = { ...cover };
      }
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
      if (this.#hasActivities()) {
        const activities = this.#all(
          'SELECT a.*,p.title FROM memberActivities a JOIN members m ON m.id=a.memberId ' +
          'LEFT JOIN packs p ON p.id=a.packId WHERE m.projectId=? AND a.expiresAt>?',
          project.id, now(),
        );
        const byId = new Map(snapshot.members.map((m) => [m.id, m]));
        const reviews = new Set();
        for (const entry of activities) {
          this.#showActivity(byId.get(entry.memberId), entry);
          if (entry.kind === 'review') reviews.add(entry.packId);
        }
        for (const pack of snapshot.packs) {
          if (pack.status === 'review' && reviews.has(pack.id)) pack.reviewing = true;
        }
      }
      this.#resolveMembers(project.id, snapshot.members, snapshot, executionOnly);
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
        if (has(a, 'hasDevelopment')) obj.hasDevelopment = bool(a.hasDevelopment, '包含研发');
        if (has(a, 'hasArt')) obj.hasArt = bool(a.hasArt, '涉及美术');
        obj.maxActive = num(a.maxActive ?? 4, '最多同时工作的人数', 1, 100);
        obj.autoActive = !has(a, 'maxActive');
        obj.archived = false;
        obj.createdAt = now();
      } else {
        obj.projectId = p.id;
        obj.discipline = option(a.discipline ?? 'auto', disciplines, '部门职能');
      }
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
      if (!isRoot && has(a, 'discipline')) obj.discipline = option(a.discipline, disciplines, '部门职能');
      let note = '更新' + (isRoot ? '项目' : '部门');
      if (isRoot) {
        if (has(a, 'hasDevelopment')) p.hasDevelopment = bool(a.hasDevelopment, '包含研发');
        if (has(a, 'hasArt')) p.hasArt = bool(a.hasArt, '涉及美术');
        check(!p.archived || a.archived === false, '项目已归档，请先恢复项目');
        if (has(a, 'archived') && p.archived !== a.archived) {
          p.archived = bool(a.archived, '归档状态');
          check(
            !p.archived || !this.#sql("SELECT 1 FROM packs WHERE projectId=? AND status='working'").get(p.id),
            '还有任务正在进行，请等任务结束后再归档',
          );
          check(!p.archived || !this.#sql(
            'SELECT 1 FROM memberActivities a JOIN members m ON m.id=a.memberId WHERE m.projectId=? AND a.expiresAt>? LIMIT 1',
          ).get(p.id, now()), '还有成员正在验收或协调，请等本轮结束后再归档');
          note = p.archived ? '归档项目' : '恢复项目';
        }
        if (has(a, 'maxActive')) {
          check(a.autoActive !== true, '请在自动调节和手动人数上限中选择一项');
          p.autoActive = false;
          p.maxActive = num(a.maxActive, '最多同时工作的人数', 1, 100);
          const n = this.#activeCount(p.id);
          check(p.maxActive >= n, '同时工作的人数上限不能低于当前正在工作的人数');
        }
        if (has(a, 'autoActive')) {
          p.autoActive = bool(a.autoActive, '自动调节');
          check(p.autoActive || has(a, 'maxActive'), '关闭自动调节时请指定 maxActive');
        }
      }
      this.#log(p.id, note + '「' + obj.name + '」', obj.leadId);
      return this.#save(isRoot ? 'projects' : 'departments', obj, true);
    }
    if (op === 'createMember') return this.#member(op, a, actor);
    if (op === 'updateMember') {
      const member = has(a, 'activity') ? this.#syncActivity(a, actor) : this.#member(op, a, actor);
      if (member.status !== 'working') this.#resolveMembers(member.projectId, [member]);
      return member;
    }
    if (op === 'createPack' || op === 'updatePack') return this.#pack(op, a, actor);
    if (['startPack', 'progressPack', 'blockPack', 'submitPack', 'reviewPack'].includes(op))
      return this.#transition(op, a, actor);
    if (op === 'report') {
      const m = this.#get('members', a.fromId);
      const project = this.#project(m.projectId, actor);
      check(!actor || actor.id === m.id, '不能代其他成员汇报');
      // Older clients cache the report schema. Only the lead can opt in with
      // this exact marker. Keep other members' ordinary reports unchanged.
      const marker = '【任务完成】';
      const legacy = !has(a, 'completed') && actor?.id === project.leadId &&
        typeof a.text === 'string' && a.text.startsWith(marker);
      const completed = legacy || (has(a, 'completed') && bool(a.completed, '完成汇报'));
      if (completed)
        check(actor?.id === project.leadId && m.kind === 'project', '只有项目负责人能提交完成汇报，actorId 和 fromId 均填项目负责人 ID');
      const r = this.#save('reports', {
        id: randomUUID(),
        projectId: m.projectId,
        fromId: m.id,
        toId: this.#boss(m),
        ...(completed && { completed: true }),
        level: option(a.level ?? 'normal', ['normal', 'important', 'urgent'], '汇报等级'),
        text: string(legacy ? a.text.slice(marker.length) : a.text, '汇报内容', 4000, true),
        read: false,
        createdAt: now(),
      });
      this.#log(
        m.projectId,
        m.name + '向' + (r.toId ? this.#get('members', r.toId).name : '用户') + (completed ? '提交任务完成汇报' : '提交汇报'),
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
  #activity(memberId) {
    return this.#sql(
      'SELECT a.*,p.title FROM memberActivities a LEFT JOIN packs p ON p.id=a.packId WHERE a.memberId=? AND a.expiresAt>?',
    ).get(memberId, now());
  }
  #showActivity(member, entry) {
    // Never persist the display override. Other transitions can change the
    // underlying status while a different member is reviewing this person's work.
    if (entry) {
      member.registeredStatus = member.status;
      member.status = 'working';
      member.activity = { ...entry, label: activityLabels[entry.kind] };
    }
    return member;
  }
  #syncActivity(a, actor) {
    check(actor && actor.id === a.memberId, '仅成员本人可以同步工作，请传相同的 actorId 和 memberId');
    const p = this.#project(actor.projectId, actor);
    const op = option(a.activity, activityKinds, '工作类型');
    const starting = has(activityLabels, op);
    const keys = ['actorId', 'memberId', 'activity'];
    if (!starting) keys.push('activityId');
    if (op === 'review') keys.push('packId', 'expectedRevision');
    if (starting || op === 'progress' || op === 'pause') keys.push('note');
    check(Object.keys(a).every((k) => keys.includes(k)), '同步工作时只传本次操作需要的参数，不能同时修改成员资料或状态');
    const note = string(a.note, '工作说明', 240, op === 'progress');
    const current = this.#activity(actor.id);
    const updatedAt = now();
    // No heartbeat. An interrupted client cannot hold a slot indefinitely.
    const expiresAt = new Date(Date.parse(updatedAt) + 60 * 60 * 1000).toISOString();
    if (!starting) {
      check(current && current.id === a.activityId, '登记已结束或已变更，请先用 status 核对本人当前工作');
      if (op === 'progress') {
        this.#sql('UPDATE memberActivities SET note=?,updatedAt=?,expiresAt=? WHERE id=?')
          .run(note, updatedAt, expiresAt, current.id);
        this.#log(p.id, actor.name + ' · ' + activityLabels[current.kind] + ' · ' + note, actor.id, current.packId,
          current.packId && { kind: 'reviewing', expiresAt });
        return this.#showActivity(actor, this.#activity(actor.id));
      }
      check(op !== 'finish' || current.kind !== 'review', '验收完成请用 reviewPack 提交结论，暂时停止请用 pause');
      this.#sql('DELETE FROM memberActivities WHERE id=?').run(current.id);
      const action = op === 'pause' ? '暂停' : '完成';
      this.#log(p.id, actor.name + action + (current.title ? '验收「' + current.title + '」' :
        current.kind === 'coordinate' ? '协调' : '整理汇报') + (note ? ' · ' + note : ''), actor.id, current.packId,
        current.packId && { kind: 'paused' });
      return actor;
    }
    let pack;
    if (op === 'review') {
      pack = this.#get('packs', a.packId, p.id);
      check(pack.reviewerId === actor.id, '仅指定验收人可登记验收');
      check(pack.status === 'review' && pack.revision === a.expectedRevision, '请核对待验收任务及本次 expectedRevision');
    }
    if (op === 'coordinate') check(actor.kind !== 'worker', '协调调度由项目负责人或部门主管登记');
    if (current) {
      check(current.kind === op && current.packId === (pack?.id ?? null) &&
        current.revision === (pack?.revision ?? null), '已有其他工作，请先完成或暂停');
      return this.#showActivity(actor, current);
    }
    check(!this.#sql("SELECT 1 FROM packs WHERE assigneeId=? AND status='working'").get(actor.id),
      '正在执行任务时请用 progressPack 同步，不能同时登记其他工作');
    if (actor.kind === 'worker') {
      const limits = this.#limits(actor.status === 'working');
      if (pack) check(!limits.benchmarkActive, '性能基准测试进行中，请稍后再开始验收');
      this.#capacity(p, actor.id, limits);
    }
    this.#sql('DELETE FROM memberActivities WHERE expiresAt<=?').run(updatedAt);
    this.#save('memberActivities', {
      memberId: actor.id, id: randomUUID(), kind: op, packId: pack?.id ?? null, revision: pack?.revision ?? null,
      note, startedAt: updatedAt, updatedAt, expiresAt,
    });
    const what = pack ? '验收「' + pack.title + '」第 ' + pack.revision + ' 版' : op === 'coordinate' ? '协调' : '整理汇报';
    this.#log(p.id, actor.name + '开始' + what + (note ? ' · ' + note : ''), actor.id, pack?.id,
      pack && { kind: 'reviewing', expiresAt });
    return this.#showActivity(actor, this.#activity(actor.id));
  }
  #member(op, a, actor) {
    const create = op === 'createMember';
    const m = create
      ? {
          id: randomUUID(),
          name: '',
          role: '',
          kind: 'worker',
          sessionId: '',
          status: 'idle',
          description: '',
        }
      : this.#get('members', a.memberId);
    if (create) {
      const dept = this.#get('departments', a.departmentId);
      m.projectId = dept.projectId;
      m.departmentId = dept.id;
      m.effort = dept.discipline === 'art' ? 'high' : 'xhigh';
    }
    const p = this.#project(m.projectId, actor);
    check(this.#manages(actor, m) || actor.id === m.id, '仅负责人或成员本人可修改');
    const activity = !create && this.#activity(m.id);
    check(!activity || (!has(a, 'status') && (!has(a, 'sessionId') || a.sessionId === m.sessionId) &&
      (!has(a, 'departmentId') || a.departmentId === m.departmentId)), '成员有正在进行的工作，请先完成或暂停再更改');
    if (!create && has(a, 'expectedSessionId')) {
      check(has(a, 'sessionId'), '指定 expectedSessionId 时请同时传入 sessionId');
      const previous = session(a.expectedSessionId);
      const bindingOnly = Object.keys(a).every((key) =>
        ['memberId', 'actorId', 'sessionId', 'expectedSessionId'].includes(key),
      );
      // The lead and a newly created thread may register the same session concurrently.
      if (bindingOnly && m.sessionId === session(a.sessionId)) return this.#showActivity(m, activity);
      check(m.sessionId === previous, '成员绑定的会话已变更，请重新查看团队，保留已有会话');
    }
    const working = !create && this.#sql("SELECT 1 FROM packs WHERE assigneeId=? AND status='working'").get(m.id);
    if (!create && has(a, 'departmentId') && a.departmentId !== m.departmentId) {
      check(m.kind === 'worker', '负责人不能调岗');
      check(!actor || actor.kind === 'project', '调岗需要项目负责人操作');
      check(!working, '执行中的成员不能调岗');
      check(!this.#sql('SELECT 1 FROM packs WHERE assigneeId=? AND scopeRequestId IS NOT NULL').get(m.id),
        '请先答复该成员待确认的任务范围，再调整所属部门');
      const oldBoss = this.#boss(m);
      m.departmentId = this.#get('departments', a.departmentId, p.id).id;
      const affected = this.#all(
        "SELECT id,updatedAt FROM packs WHERE assigneeId=? AND reviewerId=? AND status IN ('todo','rework','blocked')",
        m.id,
        oldBoss,
      );
      for (const row of affected) {
        this.#sql('UPDATE packs SET reviewerId=?,updatedAt=? WHERE id=?').run(
          this.#reviewer(p, m),
          modified(row.updatedAt),
          row.id,
        );
      }
    }
    if (create || has(a, 'name')) m.name = nameOf(a.name);
    if (create || has(a, 'role')) m.role = string(a.role, '岗位', 128, true);
    if (has(a, 'description')) m.description = string(a.description, '岗位说明');
    const previousEffort = m.effort;
    if (has(a, 'effort')) m.effort = option(a.effort, ['medium', 'high', 'xhigh'], '推理强度');
    if (has(a, 'sessionId')) {
      const next = session(a.sessionId);
      check(!working || !m.sessionId || m.sessionId === next, '任务进行中，不能更换或解除会话绑定');
      m.sessionId = next;
    }
    if (!create && has(a, 'status')) {
      const previousStatus = m.status;
      m.status = option(a.status, ['idle', 'working', 'waiting', 'sleeping'], '成员状态');
      check(m.kind === 'worker' || m.status !== 'working', workerOnly);
      check(!working || m.status === 'working', '成员正在执行任务，请先提交验收，或在无法继续时标记为受阻');
      if (m.status === 'working' && previousStatus !== 'working') this.#capacity(p, m.id, this.#limits());
    }
    this.#save('members', m, !create);
    const effortNote = create
      ? ' · 建议推理强度 ' + m.effort
      : previousEffort !== m.effort ? ' · 建议推理强度 ' + previousEffort + ' → ' + m.effort : '';
    const event = (create ? '新增成员' : '更新成员') + '「' + m.name + '」 · ' + m.role + effortNote;
    this.#log(p.id, a.status === 'working' ? m.name + '开始工作' : event, m.id);
    if (m.kind === 'worker' && has(a, 'effort') && m.effort !== 'xhigh' &&
        this.#get('departments', m.departmentId, p.id).discipline === 'development')
      m.effortHint = '如为一线开发岗，请核对是否有意覆盖 xhigh。纯整理可用 medium。登记不会自动调整外部会话。';
    return this.#showActivity(m, activity);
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
    const choosingReviewer = previous && !this.#manages(actor, previous) &&
      this.#canAssignReview(p, w, previous, actor, a);
    if (previous)
      check(this.#manages(actor, previous) || choosingReviewer || (legacy && actor.id === previous.id), '仅负责人可调整任务');
    const m = this.#get('members', create || has(a, 'assigneeId') ? a.assigneeId : w.assigneeId, p.id);
    // An editable pack with a previous submission is a returned assignment,
    // including when its author is temporarily blocked during corrections.
    if (!legacy && w.revision > 0) check(w.assigneeId === m.id, '请将原任务退回原执行人修改，验收人不得接手');
    check(m.kind === 'worker', workerOnly);
    check(this.#manages(actor, m) || choosingReviewer, '仅负责人可分派本部门任务');
    if (has(a, 'expectedUpdatedAt')) check(w.updatedAt === a.expectedUpdatedAt, '任务内容已变更，请重新核对范围');
    const settingScope = has(a, 'writeScope') || has(a, 'readOnlyScope');
    const resolving = !!w.scopeRequestId && settingScope;
    if (w.scopeRequestId) check(w.assigneeId === m.id, '请先明确原任务范围，再调整执行人');
    if (a.requireScope || settingScope) {
      check(has(a, 'writeScope') && has(a, 'readOnlyScope'),
        '派工需同时写明 writeScope（可修改范围）和 readOnlyScope（只读范围）。禁止写入时可修改范围填“无”。旧客户端可在 description 末尾分两行写“可修改范围：…”和“只读范围：…”。');
      check(actor && this.#manages(actor, m), '设置任务范围须传项目负责人或所属部门主管的 actorId');
      w.writeScope = string(a.writeScope, '可修改范围', 500, true);
      w.readOnlyScope = string(a.readOnlyScope, '只读范围', 500, true);
      check(w.writeScope !== w.readOnlyScope || w.writeScope === '无', '可修改范围和只读范围不能相同');
      if (resolving) {
        this.#sql('UPDATE reports SET read=1 WHERE id=? AND toId=?').run(w.scopeRequestId, actor.id);
        w.scopeRequestId = null;
        w.feedback = w.reworkFeedback;
        w.reworkFeedback = '';
        w.status = w.revision ? 'rework' : 'todo';
      }
    }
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
      const reviewerId = this.#reviewer(p, m, a.reviewerId);
      if (choosingReviewer && w.reviewerId === reviewerId) return w;
      w.reviewerId = reviewerId;
    }
    w.assigneeId = m.id;
    if (create || has(a, 'title')) w.title = string(a.title, '任务名称', 256, true);
    if (has(a, 'criteria')) w.criteria = string(a.criteria, '验收标准');
    if (has(a, 'description')) w.description = string(a.description, '工作说明');
    if (has(a, 'phases')) {
      check(actor, '设置任务阶段须传负责人的 actorId');
      check(!w.phase || (w.phase === w.phases[0] && !w.progress && w.status !== 'blocked' && !resolving), '阶段计划已在执行，不能重置');
      check(Array.isArray(a.phases) && a.phases.length > 0, '阶段计划不能为空');
      const plan = a.phases.map((v) => option(v, Object.keys(phases), '阶段'));
      check(new Set(plan).size === plan.length, '阶段不能重复');
      if (has(a, 'workload')) option(a.workload, ['normal', 'heavy'], '预计资源占用');
      const needsHeavy = w.workload === 'heavy' || a.workload === 'heavy' || w.phases?.some(heavyPhase);
      check(!needsHeavy || plan.some(heavyPhase), '高负载任务的阶段计划必须保留构建、高负载验证或性能基准测试');
      w.phases = plan;
      enterPhase(w, plan[0]);
    } else if (has(a, 'workload')) {
      check(!w.phase, '分阶段任务按阶段自动确定负载，不能单独修改 workload');
      w.workload = option(a.workload, ['normal', 'heavy'], '预计资源占用');
    }
    if (has(a, 'dependsOn')) w.dependsOn = this.#dependencies(p, idList(a.dependsOn, '依赖'), w.id);
    w.updatedAt = modified(w.updatedAt);
    this.#save('packs', w, !create);
    const action = create ? '分配任务' : legacy ? previous.name + '移交任务' : '调整任务';
    const plan = (has(a, 'phases') ? ' · ' + w.phases.map((x) => phases[x]).join(' → ') : '') +
      (resolving ? ' · 已确认可修改和只读范围' : settingScope ? ' · 已注明可修改和只读范围' : '');
    if (choosingReviewer)
      this.#log(p.id, actor.name + '指定' + this.#get('members', w.reviewerId, p.id).name + '验收「' + w.title + '」', actor.id, w.id);
    else this.#log(p.id, action + '「' + w.title + '」 · ' + m.name + plan, m.id, w.id, {
      kind: 'plan', ...(create || has(a, 'dependsOn') ? { dependsOn: w.dependsOn } : {}),
      ...(resolving || legacy ? { cleared: true } : {}),
    });
    return w;
  }
  // Asking before starting must not claim a slot. During execution pause the
  // original pack and retain any rework feedback until a manager clarifies it.
  #requestScope(w, m, a) {
    check(m.kind === 'worker' && m.id === a.actorId, '仅原一线执行人可请主管确认范围');
    const toId = this.#boss(m);
    check(toId, '找不到直属主管，请核对成员归属');
    const next = '已提交直属主管的收件箱，未唤醒会话。暂停本任务，不重复汇报、不轮询、不直接询问用户。主管用 updatePack 明确两项范围后，由原执行人重新申请 startPack。';
    if (w.scopeRequestId) return { ...w, toId, next };
    check(['todo', 'working', 'rework'].includes(w.status),
      '仅待开始、进行中或待修改的任务可请求确认范围。其他歧义用 report 告知直属主管，不直接询问用户。');
    const question = string(a.reason, '待确认的问题', 4000, true);
    const r = this.#save('reports', {
      id: randomUUID(), projectId: w.projectId, fromId: m.id, toId, level: 'important',
      text: ('请确认「' + w.title + '」的可修改和只读范围（' + w.id + '）。' + question).slice(0, 4000),
      read: false, createdAt: now(),
    });
    if (w.status === 'working') this.#sql("UPDATE members SET status='waiting' WHERE id=?").run(m.id);
    w.reworkFeedback = w.feedback;
    w.feedback = question;
    w.scopeRequestId = r.id;
    w.status = 'blocked';
    w.updatedAt = modified(w.updatedAt);
    this.#save('packs', w, true);
    this.#log(w.projectId, '「' + w.title + '」受阻 · 等待直属主管确认范围 · ' + question, m.id, w.id,
      { kind: 'scope', toId });
    return { ...w, toId, next };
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
    if (op === 'blockPack' && a.needsClarification === true) {
      check(!has(a, 'waitingForMemberId'), '确认范围会自动交直属主管，无需指定等待对象');
      return this.#requestScope(w, m, a);
    }
    if (!reviewing && op !== 'blockPack' && m.kind !== 'worker') {
      throw new Error(
        workerOnly +
          (w.status === 'working'
            ? '旧任务安全停手后由原执行人用 blockPack 记录交接，再用 updatePack 将原任务移交一线成员。'
            : '旧任务请用 updatePack 将原任务移交一线成员，保留已有成果。'),
      );
    }
    const title = '「' + w.title + '」';
    let event, waitInfo;
    if (op === 'startPack') {
      waitInfo = { kind: 'started' };
      check(!w.scopeRequestId, '正等待主管确认范围。先由主管用 updatePack 明确 writeScope 和 readOnlyScope，不重复询问或直接联系用户。');
      check(!this.#activity(m.id), '成员已登记其他工作，请先完成或暂停');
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
      const limits = this.#limits(m.status === 'working');
      const isolation = phaseHold(w, limits);
      if (w.workload === 'heavy') {
        const trace = (a[admission] ??= {
          requestId: randomUUID(),
          projectId: p.id,
          packId: w.id,
          memberId: m.id,
          member: m.name,
          title: w.title,
          source: a.source || 'local',
          ...(w.phase && { phase: w.phase }),
          checks: [],
        });
        if (isolation) {
          limits.gate = 'benchmark';
          limits.reason = isolation;
          limits.maxHeavy = limits.activeHeavy;
          limits.available = 0;
          delete limits.cooldownMs;
        }
        let budget;
        try {
          budget = this.#capacity(p, m.id, limits, true);
        } catch (error) {
          if (error.code === 'AO_PROJECT_LIMIT') {
            trace.checks.push({
              at: now(),
              projectActive: error.active,
              projectMax: error.budget.max,
              gate: 'project_limit',
              reason: error.message,
              limits: limits.workers ? limits : null,
            });
          }
          throw error;
        }
        const { maxHeavy, activeHeavy, reason, cooldownMs } = limits;
        const denied = activeHeavy >= maxHeavy;
        trace.checks.push({
          at: now(),
          projectActive: budget.active,
          projectMax: budget.max,
          limits,
          gate: denied ? limits.gate || (cooldownMs ? 'cooldown' : 'heavy_limit') : null,
          reason: denied ? reason || '高负载任务已达上限' : '',
        });
        if (denied) {
          const error = new Error('暂时无法开始高负载任务。' + (reason || '已达到同时运行的上限，请稍后再试'));
          error.code = 'AO_HEAVY_LIMIT';
          if (cooldownMs > 0) {
            error.cooldownMs = cooldownMs;
            // A delayed MCP request must match the exact assignment originally checked.
            error.expected = {
              [admission]: trace,
              expectedAssigneeId: m.id,
              expectedSessionId: m.sessionId,
              expectedStatus: w.status,
              expectedUpdatedAt: w.updatedAt,
            };
          }
          throw error;
        }
        this.#sql('UPDATE officeLimits SET lastHeavyAt=? WHERE id=1').run(Date.now());
      } else {
        check(!isolation, isolation);
        this.#capacity(p, m.id, limits);
      }
      const start = phaseSummary(w).resumePhase ? '继续执行' :
        { todo: '开始执行', rework: '开始返工', blocked: '恢复执行' }[w.status];
      event = m.name + start + title;
      if (w.phase) event += ' · ' + phases[w.phase];
      if (w.status === 'blocked') {
        w.feedback = w.reworkFeedback;
        w.reworkFeedback = '';
      }
      w.status = 'working';
      m.status = 'working';
    } else if (reviewing) {
      check(w.status !== 'done', '该任务已通过验收，无需重复签收。仅补充证据时用 report 注明原任务和版本。');
      check(w.status === 'review', '只有待验收的任务可以验收');
      if (actor && this.#qualityWorker(actor))
        check(has(a, 'expectedRevision'), '质量组验收请传本次交付的 expectedRevision，先核对原任务和实际版本');
      const activity = w.reviewerId && this.#activity(w.reviewerId);
      if (activity?.kind === 'review') {
        check(activity.packId === w.id && activity.revision === w.revision, '请先结束当前登记的验收');
        check(a.expectedRevision === w.revision, '请传入本次验收的 expectedRevision');
      }
      check(
        !has(a, 'expectedRevision') || a.expectedRevision === w.revision,
        '交付版本已变化，请重新查看最新成果后再验收',
      );
      const accept = bool(a.accept, '验收结果');
      w.feedback = string(a.feedback, '退回原因', 4000, !accept);
      this.#sql('DELETE FROM memberActivities WHERE memberId=? AND packId=? AND revision=?')
        .run(w.reviewerId, w.id, w.revision);
      w.status = accept ? 'done' : 'rework';
      waitInfo = { kind: accept ? 'accepted' : 'returned' };
      if (!accept && w.phases) enterPhase(w, w.phases[0]);
      w.progress = accept ? 100 : 0;
      event =
        title +
        '第 ' +
        w.revision +
        ' 版' +
        (accept ? '通过验收' : m.kind === 'worker' ? '退回给「' + m.name + '」修改' : '退回，待移交一线成员修改') +
        (w.feedback ? ' · ' + w.feedback : '');
      const other = this.#sql(
        "SELECT status FROM packs WHERE assigneeId=? AND id<>? AND status<>'done' ORDER BY status='working' DESC LIMIT 1",
      ).get(m.id, w.id);
      m.status = other?.status === 'working' ? 'working' : !accept || other ? 'waiting' : 'sleeping';
    } else {
      check(w.status === 'working', '请先开始执行任务，再更新任务状态');
      if (op === 'progressPack') {
        w.progress = num(a.progress, '验收前进度', 0, 99);
        const note = string(a.note, '进度备注');
        event = title + '进度 ' + w.progress + '%' + (note ? ' · ' + note : '');
        if (has(a, 'nextPhase')) {
          check(actor && has(a, 'expectedUpdatedAt'), '切换阶段须传 actorId 和最新的 expectedUpdatedAt');
          check(w.phase, '此任务未设置阶段计划');
          const next = option(a.nextPhase, Object.keys(phases), '下一阶段');
          check(next === phaseSummary(w).nextPhase, '只能按计划进入紧邻的下一阶段，请重新查看任务');
          const previous = w.phase;
          const acquire = heavyPhase(next) && (!heavyPhase(previous) || next === 'benchmark');
          const isolation = quietPhase(previous) && !quietPhase(next) &&
            this.#sql("SELECT 1 FROM packs WHERE status='working' AND phase='benchmark' LIMIT 1").get();
          // Finishing a phase is a durable checkpoint. A heavier phase cannot
          // start until startPack rechecks this assignment and all shared limits.
          enterPhase(w, next);
          if (acquire || isolation || a.pauseAfterPhase === true) {
            w.status = w.revision ? 'rework' : 'todo';
            m.status = 'waiting';
          }
          event = title + '进度 ' + w.progress + '% · ' + phases[previous] + '完成，' +
            (w.status === 'working' ? '已进入' : '等待启动') + phases[next] + (note ? ' · ' + note : '');
        } else check(!a.pauseAfterPhase, '暂停交接时请同时指定 nextPhase');
        // Keep the plan on this progress event only. Older readers can display
        // the same line in history without a schema change or a second event.
        const nextAction = string(a.nextAction, '下一步', 120).replace(/\s+/gu, ' ');
        if (nextAction) event += '\n下一步 · ' + nextAction;
      } else if (op === 'blockPack') {
        waitInfo = { kind: 'blocked' };
        if (has(a, 'waitingForMemberId')) {
          const target = this.#get('members', a.waitingForMemberId, p.id);
          check(target.id !== m.id, '等待对象不能是执行人自己');
          waitInfo.toId = target.id;
        }
        // Keep the reviewer's instructions across a block/resume cycle.
        w.reworkFeedback = w.feedback;
        w.feedback = string(a.reason, '受阻原因', 4000, true);
        w.status = 'blocked';
        m.status = 'waiting';
        event = title + '受阻 · ' + w.feedback;
      } else {
        check(!w.phase || w.phase === w.phases.at(-1), '还有未完成的阶段，请按计划切换阶段后再提交');
        w.output = string(a.output, '交付成果', 60000, true);
        w.revision++;
        waitInfo = { kind: 'submitted', reviewerId: w.reviewerId, revision: w.revision };
        // Evidence is a display hint, never a scheduling or acceptance gate.
        if (has(a, 'evidencePackId')) {
          const source = this.#get('packs', a.evidencePackId, p.id);
          check(source.id !== w.id, '验收材料应来自另一项任务');
          if (!['review', 'done'].includes(source.status)) waitInfo.evidencePackId = source.id;
        }
        w.feedback = '';
        w.progress = 99;
        w.status = 'review';
        m.status = 'waiting';
        event = m.name + '提交' + title + '第 ' + w.revision + ' 版 · ' + w.output;
      }
    }
    w.updatedAt = modified(w.updatedAt);
    this.#sql('UPDATE members SET status=? WHERE id=?').run(m.status, m.id);
    this.#log(p.id, event, who, w.id, waitInfo);
    this.#save('packs', w, true);
    if (op === 'startPack') {
      return {
        ...w,
        supervisorId: this.#boss(m),
        scopeHint: (w.writeScope ? '只改可修改范围内的内容，只读材料不可写。' : '旧任务先核对原授权，未写明不等于允许写入。') +
          '范围有歧义先停相关操作，blockPack 传 needsClarification=true 和 reason 请直属主管确认。旧客户端的 reason 以“范围待确认 · ”开头。不直接询问用户。',
      };
    }
    if (op === 'progressPack' && has(a, 'nextPhase')) {
      const requiresStart = w.status !== 'working';
      return {
        ...w, requiresStart,
        next: requiresStart ? '已释放原名额。按最新 dispatch 和原有分工安排同一任务，startPack 获准前不要执行新阶段。'
          : '已进入' + phases[w.phase] + '，沿用当前名额。',
      };
    }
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
          thinking: m.effort,
          next: '验收人不要代修。按 dispatch 将原任务交回原执行人。分列可修改和只读范围，验收反馈不能扩大授权。新版由原验收人复验缺陷和受影响路径，按风险补测。',
        },
      };
    }
    return w;
  }
}

module.exports = { Store, defaultDbPath, disciplines, projectCapacity, phases, phaseSummary, phaseHold, quietPhase, activityKinds, usesSlot };
