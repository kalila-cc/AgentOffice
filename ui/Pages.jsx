import { Panorama } from './Art';
import SharedContext from './SharedContext';
import React, { useState } from 'react';
import {
  ArrowClockwise,
  Kanban,
  Rows,
  ArrowRight,
  Check,
  Copy,
  CaretRight,
  ArrowUpRight,
  Code,
  Folder,
  Hourglass,
  Package,
  Archive,
  PlugsConnected,
  SealCheck,
  MagnifyingGlass,
  Tray,
  ArrowBendUpRight,
  CheckCircle,
  ClockClockwise,
  UsersThree,
} from '@phosphor-icons/react';
import {
  useDesk,
  Select,
  Avatar,
  CopyBtn,
  Status,
  Progress,
  Empty,
  Add,
  stateNames,
  reportLabels,
  Person,
  time,
} from './shared';
function Search({ value, update, placeholder }) {
  return (
    <div className="search">
      <MagnifyingGlass size={16} />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => update(e.target.value)}
      />
    </div>
  );
}
function ProjectList() {
  const { data, go, open } = useDesk(),
    [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const projects = data.projects.filter(
    (p) => p.archived === archived && p.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <>
      <div className="toolbar">
        <div className="tabs">
          <button aria-pressed={!archived} onClick={() => setArchived(false)}>
            进行中
          </button>
          <button aria-pressed={archived} onClick={() => setArchived(true)}>
            已归档
          </button>
        </div>
        <Search placeholder="搜索项目" value={search} update={setSearch} />
      </div>
      <div className="projects-grid">
        {projects.map((p) => (
          <button className="project-tile" key={p.id} onClick={() => go(p.id)}>
            <Panorama variant={p.name.length % 3} />
            <div className="p-5 grow flex flex-col">
              <div className="flex items-center gap-2 mb-2">
                <h2 className="truncate">{p.name}</h2>
                {p.id === data.project.id && <span className="sample">当前</span>}
                <CaretRight className="ml-auto shrink-0" />
              </div>
              <p className="text-muted line-clamp-2 text-[13px] mb-5" title={p.description}>
                {p.description || '暂无项目说明'}
              </p>
              <div className="flex justify-between subtle mt-auto">
                <span>最多 {p.maxActive} 人同时工作</span>
                <span>{p.createdAt.slice(0, 10)}</span>
              </div>
            </div>
          </button>
        ))}
        {!projects.length && (
          <Empty
            title={search ? '未找到匹配的项目' : archived ? '暂无归档项目' : '创建你的第一个项目'}
            text={
              archived || search ? '试试其他关键词或切换项目状态。' : '先给项目起个名字，再指定一名项目负责人。'
            }
          >
            {!archived && !search && <Add onClick={() => open('project')}>新建项目</Add>}
          </Empty>
        )}
      </div>
      {!archived && !search && (
        <button className="example-row" onClick={() => go('example')}>
          <Panorama />
          <div className="grow text-left">
            <h3>
              浮岛物语<span className="sample ml-3">示例项目</span>
            </h3>
            <p className="text-muted text-[13px] mt-1">
              在这里练习分工、汇报和验收。操作不会影响你的项目，也不会启动 Codex。
            </p>
          </div>
          <ArrowRight size={18} />
        </button>
      )}
    </>
  );
}
function Board({ items }) {
  const { data, byId, open } = useDesk();
  const columns = [
    ['todo', '待开始'],
    ['working', '处理中', 'blocked', 'rework'],
    ['review', '待验收'],
    ['done', '已验收'],
  ];
  return (
    <div className="board">
      {columns.map(([state, name, ...extra]) => {
        const packs = items.filter((p) => state === p.status || extra.includes(p.status));
        return (
          <section key={state} className={'lane lane-' + state}>
            <h3>
              <i />
              {name}
              <span className="count">{packs.length}</span>
            </h3>
            {!packs.length && <p className="text-center my-7 text-muted text-[13px]">暂无任务</p>}
            {packs.map((p) => {
              const queued = data.queued?.some((q) => q.packId === p.id);
              const wait = p.dependsOn.some((id) => data.packs.find((x) => x.id === id)?.status !== 'done');
              const assignee = byId[p.assigneeId];
              const dep = data.departments.find((x) => x.id === assignee?.departmentId);
              return (
                <button key={p.id} className="task" onClick={() => open('view', p.id)}>
                  <div className="flex gap-2 items-center mb-3 text-muted text-xs">
                    <Package size={15} />
                    <span className="truncate">{dep?.name || '项目组'}</span>
                    {p.workload === 'heavy' && <span className="heavy">高负载</span>}
                    {extra.includes(p.status) ? (
                      <Status value={p.status} />
                    ) : queued ? (
                      <span className="sample">已排队</span>
                    ) : wait ? (
                      <span className="ml-auto" title="需要先验收其他任务">
                        等待其他任务
                      </span>
                    ) : (
                      p.revision > 0 && <span className="ml-auto">第 {p.revision} 版</span>
                    )}
                  </div>
                  <strong className="line-clamp-2" title={p.title}>
                    {p.title}
                  </strong>
                  <p className="line-clamp-2">{p.description}</p>
                  {state === 'working' && (
                    <div className="flex items-center gap-2 mb-3">
                      <Progress value={p.progress} />
                      <span className="mono text-xs">{p.progress}%</span>
                    </div>
                  )}
                  <div className="task-footer">
                    <Person id={p.assigneeId} />
                    <span className="truncate text-muted" title="验收人">
                      验收 · {byId[p.reviewerId]?.name || '你'}
                    </span>
                  </div>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
function PackTable({ review }) {
  const { data, byId, open } = useDesk(),
    [s, filter] = useState(review ? 'review' : 'all'),
    [query, search] = useState(''),
    [owner, choose] = useState(''),
    [board, setBoard] = useState(() => !review && localStorage.getItem('pack-mode') !== 'list');
  const items = data.packs
    .filter(
      (p) =>
        (s === 'all' || s === p.status) &&
        (!owner || p.assigneeId === owner) &&
        (p.title + ' ' + byId[p.assigneeId]?.name).toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const noTasks = !review && !data.packs.length;
  const waitingForReview = review && s === 'review' && !owner && !query;
  const tabs = review
    ? ['review', 'rework', 'done']
    : ['all', 'todo', 'working', 'blocked', 'review', 'rework', 'done'];
  return (
    <>
      <div className="toolbar">
        {!review && (
          <div className="mode-switch floating">
            {[
              [Kanban, '看板'],
              [Rows, '列表'],
            ].map(([I, n], i) => (
              <button
                key={n}
                aria-pressed={board === !i}
                onClick={() => {
                  setBoard(!i);
                  localStorage.setItem('pack-mode', i ? 'list' : 'board');
                }}
              >
                <I size={16} />
                {n}
              </button>
            ))}
          </div>
        )}
        {review ? (
          <div className="tabs">
            {tabs.map((k) => (
              <button key={k} aria-pressed={s === k} onClick={() => filter(k)}>
                {stateNames[k] || '全部'}{' '}
                <span>{data.packs.filter((p) => p.status === k || k === 'all').length}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex gap-2">
          {!review && (
            <Select
              className="select compact"
              aria-label="按任务状态筛选"
              value={s}
              onChange={(e) => filter(e.target.value)}
            >
              {tabs.map((k) => (
                <option key={k} value={k}>
                  {stateNames[k] || '全部状态'} · {data.packs.filter((p) => p.status === k || k === 'all').length}
                </option>
              ))}
            </Select>
          )}
          <Select
            aria-label="按执行人筛选"
            className="select compact"
            value={owner}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">所有执行人</option>
            {data.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
          <Search value={query} update={search} placeholder="搜索任务" />
        </div>
      </div>
      {!items.length ? (
        <Empty
          icon={review ? SealCheck : Package}
          title={noTasks ? '还没有任务' : waitingForReview ? '暂时没有待验收的任务' : '没有符合条件的任务'}
          text={
            noTasks
              ? data.project.archived
                ? '项目已归档，恢复后可添加任务。'
                : '点击「新建任务」，写清交付内容、执行人和验收标准。'
              : waitingForReview
                ? '成员提交成果后，在这里验收。有问题就退回原执行人修改。'
                : '试试其他关键词、任务状态或执行人。'
          }
        />
      ) : board ? (
        <Board items={items} />
      ) : (
        <div className="row-table">
          <div className="packrow hd">
            <span>任务</span>
            <span>执行人</span>
            <span>验收人</span>
            <span>状态</span>
            <span>完成进度</span>
            <span>最后更新</span>
          </div>
          {items.map((p) => {
            const waiting = p.dependsOn.some((id) => data.packs.find((x) => x.id === id)?.status !== 'done');
            return (
              <button className="packrow" key={p.id} onClick={() => open('view', p.id)}>
                <span className="flex gap-2 items-center min-w-0">
                  <Package className="text-muted shrink-0" size={18} />
                  {p.workload === 'heavy' && <b className="heavy">高负载</b>}
                  <span className="truncate font-medium" title={p.title}>
                    {p.title}
                  </span>
                  {waiting && (
                    <Hourglass
                      className="text-muted shrink-0"
                      aria-label="需要先验收其他任务"
                      title="需要先验收其他任务"
                    />
                  )}
                </span>
                <Person id={p.assigneeId} />
                <span className="truncate">{byId[p.reviewerId]?.name || '你'}</span>
                <span>
                  {data.queued?.some((q) => q.packId === p.id) ? (
                    <span className="sample">已排队</span>
                  ) : (
                    <Status value={p.status} />
                  )}
                </span>
                <span className="flex items-center gap-2">
                  <Progress value={p.progress} />
                  <span className="mono text-xs">{p.progress}%</span>
                </span>
                <span className="subtle text-right">{time(p.updatedAt)}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
function Reports() {
  const { data, byId, mutate, readOnly, open } = useDesk(),
    [to, choose] = useState('user'),
    [only, filter] = useState(false);
  const match = (r) => to === 'all' || (r.toId || 'user') === to;
  const list = data.reports.filter((r) => match(r) && (!only || !r.read));
  const unread = (rows) => rows.filter((r) => !r.read).map((r) => r.id);
  const mark = (rs) => mutate('readReports', { projectId: data.project.id, ids: unread(rs) }, '汇报已标为已读');
  const groups = Object.groupBy(list, (r) =>
    r.level === 'normal' ? r.fromId + '-' + r.createdAt.slice(0, 10) + '-' + r.toId : r.id,
  );
  return (
    <>
      <div className="toolbar">
        <div className="flex gap-3 items-center">
          <Select
            aria-label="选择收件人"
            className="select max-w-[260px]"
            value={to}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="user">给我的汇报</option>
            <option value="all">全部汇报</option>
            {data.members
              .filter((m) => m.kind !== 'worker')
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}的收件箱
                </option>
              ))}
          </Select>
          <label className="checkline whitespace-nowrap">
            <input type="checkbox" checked={only} onChange={(e) => filter(e.target.checked)} />
            只看未读
          </label>
        </div>
        <button className="btn" disabled={readOnly || !unread(list).length} onClick={() => mark(list)}>
          <Check />
          全部标为已读
        </button>
      </div>
      <p className="mb-4 text-[13px] text-muted">
        普通汇报按天合并，发件人和收件人相同的放在一起。重要和紧急汇报单独列出。
      </p>
      <div className="reports">
        {!list.length && (
          <Empty
            title={only ? '没有未读汇报' : '还没有汇报'}
            icon={Tray}
            text={
              only
                ? '取消勾选「只看未读」可查看已读汇报。'
                : to === 'user'
                  ? '项目负责人发给你的汇报会显示在这里。'
                  : to === 'all'
                    ? '项目成员提交的汇报会显示在这里。'
                    : '这里显示直属成员发给这位负责人的汇报。'
            }
          />
        )}
        {Object.values(groups)
          .sort(
            (x, y) => Number(y[0].level === 'urgent' && !y[0].read) - Number(x[0].level === 'urgent' && !x[0].read),
          )
          .map((rows) => {
            const r = rows[0],
              m = byId[r.fromId];
            return (
              <article key={r.id} className="report">
                <div className="flex gap-2.5 items-center mb-2.5">
                  <Avatar m={m} size={30} />
                  <b>{m.name}</b>
                  <ArrowRight size={14} className="text-muted" />
                  {byId[r.toId]?.name || '你'}
                  <span className={'status s-' + r.level}>
                    {reportLabels[r.level]}
                    {rows.length > 1 ? ' · ' + rows.length + ' 条' : ''}
                  </span>
                  <span className="ml-auto subtle">{time(r.createdAt)}</span>
                  {unread(rows).length > 0 && !readOnly && (
                    <button className="textbtn" onClick={() => mark(rows)}>
                      标为已读
                    </button>
                  )}
                </div>
                {rows.map((x) => (
                  <div className="report-text" key={x.id}>
                    {!x.read && <i />}
                    <p>{x.text}</p>
                  </div>
                ))}
                {r.toId && !readOnly && (
                  <button
                    onClick={() =>
                      open('report', r.toId, {
                        digest: rows
                          .map((x) => x.text)
                          .join('\n')
                          .slice(0, 3500),
                      })
                    }
                    className="textbtn mt-2"
                  >
                    <ArrowBendUpRight />
                    整理后上报
                  </button>
                )}
              </article>
            );
          })}
      </div>
    </>
  );
}
function Log() {
  const { data, open } = useDesk(),
    [s, query] = useState(''),
    [cap, limit] = useState(100);
  const items = data.events.filter((e) => e.text.toLowerCase().includes(s.trim().toLowerCase()));
  return (
    <>
      <div className="toolbar">
        <span className="text-muted">共 {items.length} 条记录</span>
        <Search placeholder="搜索活动" value={s} update={query} />
      </div>
      <div className="activity">
        {items.slice(0, cap).map((e) => (
          <div key={e.id}>
            <span className="subtle">{time(e.createdAt)}</span>
            <span className="trackdot" />
            <p className="break-words min-w-0 whitespace-pre-wrap">{e.text}</p>
            {e.packId && (
              <button className="textbtn shrink-0 ml-auto" onClick={() => open('view', e.packId)}>
                查看
                <ArrowUpRight />
              </button>
            )}
          </div>
        ))}
      </div>
      {!items.length && <Empty icon={ClockClockwise} title="没有符合条件的活动记录" />}
      {items.length > cap && (
        <button className="btn mt-6" onClick={() => limit(cap + 100)}>
          加载更多记录
        </button>
      )}
    </>
  );
}
function CodeSnippet({ text }) {
  return (
    <div className="codeblock">
      <code>{text}</code>
      <CopyBtn text={text} />
    </div>
  );
}
function LiveStatus() {
  const { data, notify } = useDesk();
  const [scope, choose] = useState(''),
    [preview, show] = useState(null),
    [refresh, requestRefresh] = useState(0),
    [updated, setUpdated] = useState(false);
  const handled = React.useRef(0);
  const params = { projectId: data.project.id, ...(scope ? { memberId: scope } : {}), limit: 4 };
  React.useEffect(() => {
    if (!updated) return;
    const id = setTimeout(() => setUpdated(false), 1600);
    return () => clearTimeout(id);
  }, [updated]);
  React.useEffect(() => {
    let active = true;
    window.office
      .call('previewStatus', { demo: data.demo, params })
      .then((v) => {
        if (!active) return;
        show(v);
        if (refresh !== handled.current) {
          handled.current = refresh;
          setUpdated(true);
        }
      })
      .catch((e) => {
        if (!active) return;
        handled.current = refresh;
        notify(e.message, true);
      });
    return () => {
      active = false;
    };
  }, [data, scope, refresh]);
  return (
    <div className="live-panel">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <h2>
          <Code />
          Codex 可查询的项目进度
        </h2>
        <div className="preview-controls">
          <Select
            aria-label="选择查看范围"
            className="select"
            value={scope}
            onChange={(e) => {
              handled.current = refresh;
              setUpdated(false);
              choose(e.target.value);
            }}
          >
            <option value="">整个项目</option>
            {data.members.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name} · {m.role}
              </option>
            ))}
          </Select>
          <button
            type="button"
            className="btn"
            aria-label="刷新"
            onClick={() => {
              setUpdated(false);
              requestRefresh((n) => n + 1);
            }}
          >
            {updated ? <Check className="s-done" aria-hidden="true" /> : <ArrowClockwise aria-hidden="true" />}
            <span aria-live="polite">{updated ? '已刷新' : '刷新'}</span>
          </button>
        </div>
      </div>
      <p>
        选择负责人可查看整个项目或部门的进度，选择其他成员可查看个人任务。
        {data.demo && '示例数据仅供预览。'}
      </p>
      {preview && (
        <>
          <div className="live-summary">
            <span>
              已验收{' '}
              <b>
                {preview.progress.accepted} / {preview.progress.total}
              </b>
            </span>
            <span>
              待验收 <b>{preview.review.total}</b>
            </span>
            <span>
              等待其他任务 <b>{preview.unmet.total}</b>
            </span>
            <span>
              可开始 <b>{preview.ready.total}</b>
            </span>
          </div>
          <details>
            <summary>查看接口参数和返回数据（JSON）</summary>
            <p>
              用 status 查询当前进度。它会返回一个位置标记（cursor）。下次用相同的查询范围和这个标记调用
              changes，就能只读取之后发生的变化。
            </p>
            <h3>status 查询参数</h3>
            <CodeSnippet text={JSON.stringify(params)} />
            <h3>changes 查询参数</h3>
            <CodeSnippet text={JSON.stringify({ ...params, cursor: preview.cursor })} />
            <h3>status 返回结果</h3>
            <CodeSnippet text={JSON.stringify(preview, null, 2)} />
          </details>
        </>
      )}
    </div>
  );
}
function ConnectionSetup() {
  const { cfg, copy } = useDesk();
  const [link, setLink] = useState({ state: 'checking' });
  const { state, message } = link;
  const ready = state === 'registered';
  const busy = state === 'checking' || state === 'saving';
  const apply = state === 'missing' || state === 'needsCwd';
  const warning = state === 'blocked' || state === 'error';
  async function check(save = false) {
    setLink({ state: save ? 'saving' : 'checking' });
    try {
      setLink(await window.office.call(save ? 'setup' : 'registration'));
    } catch {
      setLink({ state: 'error', message: '检查未完成，请稍后重试。' });
    }
  }
  React.useEffect(() => {
    check();
  }, []);
  const verify =
    '请在当前会话原生调用 agentoffice 的 list，只读验证连接。若可用，再调用 guide({})，报告 runtime.revision 前 12 位和警告。若缺少工具或版本信息，请说明缺口，勿中断工作或重开 Codex。';
  const prompt = ready
    ? verify
    : cfg.setup &&
      "请用 PowerShell 运行 node.exe --no-warnings '" +
        cfg.setup.replaceAll("'", "''") +
        "' --apply，成功后" +
        verify;
  const kind = ready ? '验证' : '接入';
  return (
    <div className="setup-panel">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <h2>
          <PlugsConnected />
          本机连接（MCP）
          <span role="status" className={'status' + (ready ? ' s-done' : '')}>
            {ready && <CheckCircle />}
            {
              {
                checking: '正在检查…',
                saving: '正在配置…',
                registered: '已注册',
                missing: '未注册',
                needsCwd: '需要修复',
                blocked: '需确认',
                error: '检查未完成',
              }[state]
            }
          </span>
        </h2>
        <div className="actions">
          {!busy && state !== 'blocked' && (
            <button
              type="button"
              className={'btn' + (ready ? ' primary' : '')}
              disabled={!prompt}
              onClick={() => copy(prompt, '已复制' + kind + '提示词，请粘贴到本机的 Codex 会话')}
            >
              <Copy weight="bold" aria-hidden="true" />
              复制{kind}提示词
            </button>
          )}
          <button
            type="button"
            className={'btn' + (apply ? ' primary' : '')}
            disabled={busy}
            onClick={() => check(apply)}
          >
            {apply ? <PlugsConnected aria-hidden="true" /> : <ArrowClockwise aria-hidden="true" />}
            {apply ? (state === 'missing' ? '一键接入' : '修复接入') : '重新检查'}
          </button>
        </div>
      </div>
      {message && <p className={warning ? 'note warn' : ''}>{message}</p>}
      {ready && (
        <p>
          {link.revision && (
            <>
              本机 MCP 版本 <code>{link.revision}</code>。
            </>
          )}
          已连接的会话可自动加载兼容更新。用验证提示词核对运行版本。若仍缺少新工具，等手头工作结束后再重连。
        </p>
      )}
      <p>接入后，Codex 可读写所有非示例项目。成员 ID 不限制访问范围，请只使用可信的会话。</p>
      {!busy && state !== 'blocked' && prompt && (
        <details>
          <summary>预览{kind}提示词</summary>
          <div className="codeblock longtext">{prompt}</div>
        </details>
      )}
    </div>
  );
}
function TeamSetup() {
  const { data, copy } = useDesk();
  if (data.project.archived) return null;
  const scope = data.demo
    ? '按我的目标查找项目，缺少时创建项目并将当前会话登记为负责人'
    : '管理项目 ' + data.project.id;
  const prompt =
    '请使用 agentoffice ' +
    scope +
    '。读 project 和 sessions 指南，由项目负责人决定共享哪些规范，成员开工前按需查 context。按项目负责人、部门主管和一线成员三级分工。请直接为本项目现有及后续新增的主管和一线成员各创建一个独立的侧栏 Codex 会话，复用已有会话，绑定真实 ID 并核对，不用子代理。在本项目内请直接向这些会话发送必要的派工、恢复、验收和返工消息，无需逐人或逐批再次确认。保留在途工作和已有成果，按 dispatch 分批开工，遵守并发上限。验收不通过时，上级用 reviewPack 将原任务退回原执行人，写清问题和复验标准，不代修。';
  const bound = data.members.filter((m) => m.sessionId).length;
  return (
    <div className="live-panel team-panel">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <h2>
          <UsersThree />
          独立会话协作
          {!data.demo && (
            <span className="status">
              已绑定 {bound} / {data.members.length} 人
            </span>
          )}
        </h2>
        <button
          type="button"
          className="btn primary"
          onClick={() => copy(prompt, '已复制组队指令，请发给项目负责人')}
        >
          <Copy weight="bold" aria-hidden="true" />
          复制组队指令
        </button>
      </div>
      <p>
        把指令发给项目负责人，{data.demo ? '并说明项目目标。' : '即可为当前项目组队。'}
        负责人会复用已有会话，直接为缺少会话的成员和后续新增成员创建独立会话并派工。发送后可能消耗额度。
      </p>
      <details>
        <summary>预览组队指令</summary>
        <div className="codeblock longtext mt-2">{prompt}</div>
      </details>
    </div>
  );
}
function Bridge() {
  const { data } = useDesk();
  const query = data.demo
    ? '请使用 agentoffice，只读列出本机项目和各项目的进度，不创建会话或启动任务。'
    : '请使用 agentoffice 的 status 只读查询项目 ' +
      data.project.id +
      '。按当前会话的职责查看任务和直属成员的汇报。告诉我已验收的成果、遇到的问题和需要我决定的事项。不创建会话或启动任务。保存 cursor，收到新消息后再用 changes 查询变化。';
  return (
    <section className="settings-section">
      <ConnectionSetup />
      <TeamSetup />
      <LiveStatus />
      <h3>仅查询进度</h3>
      <CodeSnippet text={query} />
      <h3>两种协作方式</h3>
      <p>
        <b>使用已有会话</b> 让当前 Codex 会话通过 agentoffice 查看分工、更新进度并提交成果。绑定会话 ID
        后，应用不会接管这个窗口。
      </p>
      <p>
        <b>让应用启动 Codex</b> 在自己的项目里打开任务，点「交给
        Codex」，选择允许它修改的文件夹。每次确认只运行一次，可能消耗当前账号的额度。排队期间可以取消。
      </p>
      <h3>取消注册</h3>
      <CodeSnippet text="codex.exe mcp remove agentoffice" />
    </section>
  );
}
function LoadGauge({ label, value, detail }) {
  const measured = typeof value === 'number' && Number.isFinite(value);
  const pct = measured ? Math.min(100, Math.max(0, Math.round(value))) : 0;
  return (
    <div className="gauge">
      <span>{label}</span>
      <b>{measured ? pct + '%' : '检测中'}</b>
      {measured ? <meter aria-label={label} max="100" value={pct} /> : <div className="sampling" />}
      <small>{detail}</small>
    </div>
  );
}
function ResourceSettings() {
  const { data, notify, load } = useDesk();
  const [limits, setLimits] = useState(data.limits);
  const { activeHeavy, available, cpuPct, cpuName, cores, threads, freeGB, totalGB, ceiling, reason, gpu, manual } =
    limits;
  async function update() {
    try {
      setLimits(await window.office.call('resources', { demo: data.demo }));
    } catch (e) {
      notify(e.message, true);
    }
  }
  React.useEffect(() => {
    update();
    const id = setInterval(update, 2400);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="resources">
      <div className="flex gap-3 items-center justify-between flex-wrap">
        <h3>高负载任务上限 · {data.demo ? '示例项目' : '所有项目共用'}</h3>
        <Select
          className="select compact"
          aria-label="高负载任务上限"
          value={manual}
          onChange={async (e) => {
            try {
              const v = await window.office.call('limits', { maxHeavy: +e.target.value, demo: data.demo });
              setLimits(v);
              notify('已更新高负载任务上限');
              load();
            } catch (e) {
              notify(e.message, true);
            }
          }}
        >
          <option value={0}>自动调节</option>
          {Array.from({ length: 16 }, (_, i) => (
            <option key={i} value={i + 1}>
              最多 {i + 1} 个
            </option>
          ))}
        </Select>
      </div>
      <div className="resource-row">
        <span>
          正在运行 <b>{activeHeavy}</b>
        </span>
        <span>
          当前还可启动 <b>{available}</b>
        </span>
        <span>
          最多同时运行 <b>{ceiling}</b>
        </span>
      </div>
      <p>
        {reason && reason + '。'}已有高负载任务运行时，两次启动至少间隔 12
        秒。电脑繁忙时会延后启动新任务，已有任务继续运行。手动设置只能降低上限。
      </p>
      <div className="gauges">
        <LoadGauge label="CPU 负载" value={cpuPct} detail={(cores ? cores + ' 核 · ' : '') + threads + ' 线程'} />
        <LoadGauge
          label="内存占用"
          value={totalGB ? 100 * (1 - freeGB / totalGB) : null}
          detail={'可用 ' + freeGB + ' / ' + totalGB + ' GB'}
        />
        {gpu && (
          <>
            <LoadGauge label="显卡负载" value={gpu.busy} detail={gpu.name} />
            <LoadGauge
              label="显存占用"
              value={gpu.total ? 100 * (1 - gpu.free / gpu.total) : null}
              detail={'可用 ' + gpu.free + ' / ' + gpu.total + ' GB'}
            />
          </>
        )}
      </div>
      <p>处理器 · {cpuName}</p>
      <p>
        创建渲染、完整编译或批量转码任务时，请把「预计资源占用」设为「高负载」。
        {!gpu ? '暂时无法读取显卡数据，应用会根据 CPU 和内存调节。' : ''}
      </p>
    </div>
  );
}
function Settings() {
  const { data, open, cfg, mutate, go } = useDesk(),
    { project: p, demo } = data;
  return (
    <section className="settings-section">
      <div className="flex justify-between gap-3 items-center">
        <h2>
          <Folder />
          {p.name}
        </h2>
        {!demo && !p.archived && (
          <button onClick={() => open('project', p.id)} className="btn sm">
            编辑项目
          </button>
        )}
      </div>
      <p>{p.description || '未填写项目说明'}</p>
      {!demo && (
        <>
          <h3>项目 ID</h3>
          <CodeSnippet text={p.id} />
        </>
      )}
      <h3>任务执行与排队</h3>
      <p>
        本项目最多允许 {p.maxActive}{' '}
        名成员同时工作。排队或等待验收时，应用不会调用模型。退出应用会取消排队中的任务授权。
      </p>
      <h3>推理强度</h3>
      <p>
        负责人默认使用高（High），一线成员默认使用极高（XHigh）。只整理信息时，可以在「成员详情」中改为中等（Medium）。这些设置仅对「交给
        Codex」启动的任务生效。
      </p>
      <ResourceSettings />
      <h3>项目数据保存位置</h3>
      <CodeSnippet text={cfg.db} />
      {demo ? (
        <p>上面是你实际项目的数据库位置。示例数据单独保存，不会出现在 Codex 的查询结果中。</p>
      ) : p.archived ? (
        <button
          className="btn"
          onClick={() => mutate('updateProject', { projectId: p.id, archived: false }, '已恢复')}
        >
          恢复项目
        </button>
      ) : (
        <button className="btn" onClick={() => open('archive', p.id)}>
          <Archive />
          归档项目
        </button>
      )}
      <div className="mt-10 text-muted text-xs">AgentOffice · v{cfg.version}</div>
    </section>
  );
}
export default function Pages() {
  const { page } = useDesk();
  if (page === 'context') return <SharedContext />;
  return (
    <div className="page-scroll appear">
      <div className={['log', 'reports'].includes(page) ? 'max-w-[980px] mx-auto' : 'max-w-[1440px] mx-auto'}>
        {page === 'projects' ? (
          <ProjectList />
        ) : page === 'reports' ? (
          <Reports />
        ) : page === 'log' ? (
          <Log />
        ) : page === 'bridge' ? (
          <Bridge />
        ) : page === 'settings' ? (
          <Settings />
        ) : (
          <PackTable review={page === 'review'} />
        )}
      </div>
    </div>
  );
}
