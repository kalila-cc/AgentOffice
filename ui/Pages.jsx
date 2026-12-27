import { Panorama, ProjectCover } from './Art';
import { WorkSheen } from './WorkSheen';
import { WaitLine } from './WaitMap';
import SharedContext from './SharedContext';
import HeavyLog from './HeavyLog';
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
  PlugsConnected,
  SealCheck,
  MagnifyingGlass,
  Tray,
  CheckCircle,
  ClockClockwise,
  UsersThree,
} from '@phosphor-icons/react';
import {
  useDesk,
  useViewState,
  Select,
  Avatar,
  CopyBtn,
  Status,
  Progress,
  Empty,
  stateNames,
  reportLabels,
  PhaseBadge,
  pendingName,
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
  const { data, go, tabs } = useDesk(),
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
            <ProjectCover project={p} />
            <div className="p-5 grow flex flex-col">
              <div className="flex items-center gap-2 mb-2">
                <h2 className="truncate" title={p.name}>{p.name}</h2>
                {p.id === tabs.active ? (
                  <span className="sample shrink-0">当前</span>
                ) : (
                  tabs.ids.includes(p.id) && <span className="count shrink-0">已打开</span>
                )}
                <CaretRight className="ml-auto shrink-0" />
              </div>
              <p className="text-muted line-clamp-2 text-[13px] mb-5" title={p.description}>
                {p.description || '暂无项目说明'}
              </p>
              <div className="flex justify-between subtle mt-auto">
                <span>{p.autoActive ? '并行人数自动调节' : '并行人数上限 ' + p.maxActive + ' 人'}</span>
                <span>{p.createdAt.slice(0, 10)}</span>
              </div>
            </div>
          </button>
        ))}
        {!projects.length && (
          <Empty
            title={search ? '未找到匹配的项目' : archived ? '暂无归档项目' : '暂无项目'}
            text={
              archived || search ? '试试其他关键词或切换项目状态。' : 'Codex 创建项目后，进度会自动显示在这里。'
            }
          />
        )}
      </div>
      {!archived && !search && (
        <button className="example-row" onClick={() => go('example')}>
          <Panorama />
          <div className="grow text-left">
            <h3>
              浮岛物语<span className="sample ml-3">示例项目</span>
            </h3>
            <p className="text-muted text-[13px] mt-1">查看示例团队的分工、任务进度和验收记录。</p>
          </div>
          <ArrowRight size={18} />
        </button>
      )}
    </>
  );
}

function Board({ items }) {
  const { data, byId, viewTask } = useDesk();
  const columns = [
    ['todo', pendingName(items)],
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
              const wait = p.dependsOn.some((id) => data.packs.find((x) => x.id === id)?.status !== 'done');
              const assignee = byId[p.assigneeId];
              const dep = data.departments.find((x) => x.id === assignee?.departmentId);
              return (
                <button key={p.id} className="task" onClick={() => viewTask(p.id)}>
                  <WorkSheen task={p} />
                  <div className="flex gap-2 items-center mb-3 text-muted text-xs">
                    <Package size={15} />
                    <span className="truncate">{dep?.name || '项目组'}</span>
                    <PhaseBadge p={p} showState={p.status === 'todo'} />
                    {extra.includes(p.status) || p.reviewing ? (
                      <Status value={p.status} task={p} />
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
                  <WaitLine task={p} />
                  {(state === 'working' || (p.phase && state === 'todo' && p.progress > 0)) && (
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
  const { data, byId, viewTask } = useDesk(),
    [s, filter] = useViewState('status', review ? 'review' : 'all'),
    [query, search] = useViewState('query', ''),
    [owner, choose] = useViewState('owner', ''),
    [board, setBoard] = useViewState('board', () => !review && localStorage.getItem('pack-mode') !== 'list');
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
                  {k === 'todo' ? pendingName(data.packs) : stateNames[k] || '全部状态'} · {data.packs.filter((p) => p.status === k || k === 'all').length}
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
              ? '负责人分配任务后，进度会显示在这里。'
              : waitingForReview
                ? '成员提交成果后，可在这里查看交付说明和验收记录。'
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
              <button className="packrow" key={p.id} onClick={() => viewTask(p.id)}>
                <WorkSheen task={p} />
                <span className="flex gap-2 items-center min-w-0">
                  <Package className="text-muted shrink-0" size={18} />
                  <PhaseBadge p={p} />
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
                  <Status value={p.status} task={p} />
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
  const { data, byId, reportTarget, targetReport } = useDesk(),
    [to, choose] = useViewState('recipient', 'user'),
    [only, filter] = useViewState('unread', false);
  React.useLayoutEffect(() => {
    if (reportTarget?.projectId !== data.project.id) return;
    if (to !== 'user' || only) {
      choose('user');
      filter(false);
      return;
    }
    const row = document.getElementById('report-' + reportTarget.reportId);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'center' });
    targetReport(null);
  }, [reportTarget, data, to, only]);
  const match = (r) => to === 'all' || (r.toId || 'user') === to;
  const list = data.reports.filter((r) => match(r) && (!only || !r.read));
  const groups = Object.groupBy(list, (r) =>
    !r.completed && r.level === 'normal' ? r.fromId + '-' + r.createdAt.slice(0, 10) + '-' + r.toId : r.id,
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
      </div>
      <p className="mb-4 text-[13px] text-muted">
        只有项目负责人提交完成汇报时，才会发送系统通知。普通汇报按天合并。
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
              <article key={r.id} className="report" id={'report-' + r.id} tabIndex={-1}>
                <div className="flex gap-2.5 items-center mb-2.5">
                  <Avatar m={m} size={30} />
                  <b>{m.name}</b>
                  <ArrowRight size={14} className="text-muted" />
                  {byId[r.toId]?.name || '你'}
                  {r.completed && <span className="status s-done">任务完成</span>}
                  {(!r.completed || r.level !== 'normal') && <span className={'status s-' + r.level}>
                    {reportLabels[r.level]}
                    {rows.length > 1 ? ' · ' + rows.length + ' 条' : ''}
                  </span>}
                  <span className="ml-auto subtle">{time(r.createdAt)}</span>
                </div>
                {rows.map((x) => (
                  <div className="report-text" key={x.id}>
                    {!x.read && <i />}
                    <p>{x.text}</p>
                  </div>
                ))}
              </article>
            );
          })}
      </div>
    </>
  );
}
// Keep dispatch recommendations in the MCP history, out of the viewer.
function activityText({ text, packId }) {
  if (packId || !/^(新增|更新)成员「/.test(text)) return text;
  return text.replace(/ · 建议推理强度 (?:medium|high|xhigh)(?: → (?:medium|high|xhigh))?$/, '');
}

function Log() {
  const { data, viewTask } = useDesk(),
    [heavy, setHeavy] = useViewState('heavy', false),
    [s, query] = useViewState('query', ''),
    [cap, limit] = useState(100);
  const tabs = (
    <div className="tabs">
      <button aria-pressed={!heavy} onClick={() => setHeavy(false)}>
        项目动态
      </button>
      <button aria-pressed={heavy} onClick={() => setHeavy(true)}>
        高负载任务
      </button>
    </div>
  );
  if (heavy) return <HeavyLog key={data.project.id} tabs={tabs} />;
  const search = s.trim().toLowerCase();
  const items = search ? data.events.filter((e) => activityText(e).toLowerCase().includes(search)) : data.events;
  return (
    <>
      <div className="toolbar">
        {tabs}
        <span className="text-muted mr-auto">共 {items.length} 条记录</span>
        <Search placeholder="搜索活动" value={s} update={query} />
      </div>
      <div className="activity">
        {items.slice(0, cap).map((e) => (
          <div key={e.id}>
            <span className="subtle">{time(e.createdAt)}</span>
            <span className="trackdot" />
            <p className="break-words min-w-0 whitespace-pre-wrap">{activityText(e)}</p>
            {e.packId && (
              <button className="textbtn shrink-0 ml-auto" onClick={() => viewTask(e.packId)}>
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
  const busy = state === 'checking';
  const warning = state === 'blocked' || state === 'error';
  async function check() {
    setLink({ state: 'checking' });
    try {
      setLink(await window.office.call('registration'));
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
          <button className="btn" type="button" disabled={busy} onClick={check}>
            <ArrowClockwise aria-hidden="true" />
            重新检查
          </button>
        </div>
      </div>
      {state === 'missing' || state === 'needsCwd' ? (
        <p>
          {state === 'needsCwd' && '服务的启动目录需要修复。'}
          复制接入提示词，发给本机的 Codex 会话。等会话完成配置后，点「重新检查」。
        </p>
      ) : (
        message && <p className={warning ? 'note warn' : ''}>{message}</p>
      )}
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
function TeamOverview() {
  const { data } = useDesk();
  if (data.demo) return null;
  const bound = data.members.filter((m) => m.sessionId).length;
  return (
    <div className="live-panel team-panel">
      <h2>
        <UsersThree />
        Codex 会话
        <span className="status">
          已绑定 {bound} / {data.members.length} 人
        </span>
      </h2>
      <p>「组织架构」只在检测到成员的 Codex 会话运行时显示「工作中」。本轮结束后，未完成的任务保留原进度，成员显示「等待中」。关闭窗口不会中断协作。</p>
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
      <TeamOverview />
      <LiveStatus />
      <h3>仅查询进度</h3>
      <CodeSnippet text={query} />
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
function ResourceUsage() {
  const { data, notify } = useDesk();
  const [limits, setLimits] = useState(data.limits);
  const budget = limits.project;
  const interval = (limits.thresholds?.heavyIntervalMs ?? 12000) / 1000;
  const {
    activeHeavy,
    available,
    cpuPct,
    cpuName,
    cores,
    threads,
    freeGB,
    totalGB,
    ceiling,
    reason,
    gpu,
    manual,
  } = limits;
  async function update() {
    try {
      setLimits(await window.office.call('resources', { demo: data.demo, projectId: data.project.id }));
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
        <h3>项目并行人数</h3>
        <span className="subtle">
          {data.project.autoActive ? '自动调节' : '手动上限 ' + data.project.maxActive + ' 人'}
        </span>
      </div>
      <div className="resource-row" data-testid="worker-capacity">
        <span>
          已占名额 <b>{budget?.active ?? data.members.filter((m) => m.status === 'working' && (!m.activity || m.kind === 'worker')).length}</b>
        </span>
        <span>
          可新增 <b>{budget?.available ?? '—'}</b>
        </span>
        <span>
          当前上限 <b>{budget?.max ?? '—'}</b>
        </span>
      </div>
      <p>
        {budget?.reason && budget.reason + '。'}
        {limits.window?.count >= 3 ? (
          <>
            近 {Math.round(limits.window.spanMs / 1000)} 秒 CPU 平均 {limits.window.average}%，可用内存最低{' '}
            {limits.window.minFreeGB} GB。
          </>
        ) : (
          '采样期间按当前负载安排任务。'
        )}
        {budget?.machineMax != null && <>所有项目共用 {budget.machineMax} 个并行名额。</>}
        一线成员登记验收和整理汇报时占用普通名额，管理者的协调工作不占名额。
      </p>
      <div className="flex gap-3 items-center justify-between flex-wrap">
        <h3>高负载任务上限 · {data.demo ? '示例项目' : '所有项目共用'}</h3>
        <span className="subtle">{manual ? '手动上限 ' + manual : '自动调节'}</span>
      </div>
      <div className="resource-row">
        <span>
          运行中 <b>{activeHeavy}</b>
        </span>
        <span>
          可新增 <b>{available}</b>
        </span>
        <span>
          当前上限 <b>{ceiling}</b>
        </span>
      </div>
      <p>
        {reason && reason + '。'}高负载任务也占用并行名额。连续启动的观察间隔当前为 {interval}{' '}
        秒，随负载调整。 电脑繁忙时只暂停新增任务。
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
        渲染、完整编译和批量转码等高负载任务共用以上名额。
        {!gpu ? '暂时无法读取显卡数据，应用会根据 CPU 和内存调节。' : ''}
      </p>
    </div>
  );
}
function ProjectInfo() {
  const { data, cfg } = useDesk(),
    { project: p, demo } = data;
  return (
    <section className="settings-section">
      <div className="flex justify-between gap-3 items-center">
        <h2>
          <Folder />
          {p.name}
        </h2>
      </div>
      <p>{p.description || '未填写项目说明'}</p>
      {!demo && (
        <>
          <h3>项目 ID</h3>
          <CodeSnippet text={p.id} />
        </>
      )}
      <ResourceUsage key={p.id} />
      <h3>项目数据保存位置</h3>
      <CodeSnippet text={cfg.db} />
      {demo && <p>上方是实际项目的数据库位置。示例仅供预览，不会出现在 Codex 的查询结果中。</p>}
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
          <ProjectInfo />
        ) : (
          <PackTable review={page === 'review'} />
        )}
      </div>
    </div>
  );
}
