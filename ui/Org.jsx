import { ProjectCover } from './Art';
import { WorkSheen } from './WorkSheen';
import { WaitMap, WaitLine, WaitShortcut } from './WaitMap';
import { GlassOptics, RoleGlass } from './RoleGlass';
import { SessionSignal, SessionDetail, SessionEffort, SessionSummary } from './Sessions';
import React, { useEffect, useState, useRef, useLayoutEffect } from 'react';

import {
  X,
  CrownSimple,
  Plus,
  Minus,
  ArrowsOutSimple,
  CaretDown,
  CaretRight,
  TreeStructure,
  FlowArrow,
  Rows,
  ArrowUpRight,
  Moon,
  Sidebar,
} from '@phosphor-icons/react';
import {
  useDesk,
  Select,
  Avatar,
  IconButton,
  PanelTitle,
  CopyBtn,
  BoxLink,
  Status,
  groupIcon,
  Progress,
  stateNames,
  phaseNames,
  pendingName,
  taskState,
  shortExcerpt,
  time,
} from './shared';

const order = ['working', 'blocked', 'rework', 'review', 'todo', 'done'];
function summarize(packs) {
  const counts = {};
  for (const p of packs) counts[p.status] = (counts[p.status] || 0) + 1;
  const accepted = counts.done || 0;
  const total = packs.length;
  return { total, accepted, counts, pct: total ? Math.floor((accepted * 100) / total) : null };
}
function tasksFor(data, byId, m) {
  return data.packs
    .filter((p) => {
      if (m.kind === 'project') return true;
      if (m.kind === 'lead') return byId[p.assigneeId]?.departmentId === m.departmentId;
      return p.assigneeId === m.id;
    })
    .sort(
      (a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.updatedAt.localeCompare(a.updatedAt),
    );
}
export function ProjectPulse() {
  const { data } = useDesk();
  const { counts, accepted, total } = summarize(data.packs);
  const reviewing = data.packs.filter((p) => p.reviewing).length;
  if (reviewing) counts.review -= reviewing;
  if (!total) return <span className="caption ml-auto">项目暂无任务</span>;
  return (
    <div className="project-pulse" role="group" aria-label="项目进度">
      {!!reviewing && <span className="s-review">验收中 {reviewing}</span>}
      {order
        .slice(0, -1)
        .filter((s) => counts[s])
        .map((s) => (
          <span key={s} className={'s-' + s}>
            {s === 'todo' ? pendingName(data.packs) : stateNames[s]} {counts[s]}
          </span>
        ))}
      <Progress value={(accepted * 100) / total} />
      <span>
        项目已验收{' '}
        <b>
          {accepted} / {total}
        </b>
      </span>
    </div>
  );
}
function Acceptance({ packs }) {
  const { accepted, total, pct } = summarize(packs);
  if (!total) return <p className="subtle">暂无任务</p>;
  const steps = Math.min(36, total);
  return (
    <>
      <div className="flex items-baseline justify-between mt-3 mb-1.5">
        <span className="text-[13px]">
          已验收 <b className="ml-1">{accepted}</b>
          <span className="text-muted"> / {total}</span>
        </span>
        <strong className="pct">{pct}%</strong>
      </div>
      <div className="steps" role="progressbar" aria-label="已验收任务比例" aria-valuenow={pct}>
        {Array.from({ length: steps }, (_, i) => (
          <span key={i}>
            <i style={{ width: Math.max(0, Math.min(100, ((accepted * steps) / total - i) * 100)) + '%' }} />
          </span>
        ))}
      </div>
    </>
  );
}
function WorkList({ packs }) {
  const [more, expand] = useState(false);
  return (
    <>
      {packs.slice(0, more ? undefined : 3).map((p) => (
        <BoxLink key={p.id} p={p} showUpdate />
      ))}
      {packs.length > 3 && (
        <button className="textbtn mt-3" onClick={() => expand(!more)}>
          {more ? '收起' : '查看全部 ' + packs.length + ' 项'}
        </button>
      )}
    </>
  );
}
function TeamProgress({ m, packs }) {
  const open = packs.filter((p) => p.status !== 'done');
  return (
    <div className="detailpart team-progress">
      <h3>{m.kind === 'project' ? '项目进度' : '部门进度'}</h3>
      <Acceptance packs={packs} />
      {!!packs.length && (
        <>
          <p className="subtle mt-4">
            {open.length ? '剩余任务 · ' + open.length + ' 项' : '全部通过验收 · 最近完成'}
          </p>
          <WorkList packs={open.length ? open : packs.slice(0, 1)} />
        </>
      )}
    </div>
  );
}
function LatestReport({ report, author }) {
  const [expanded, setExpanded] = useState(false);
  const { text, level } = report;
  // Keep decisions and urgent risks visible even if they come at the end.
  const preview = level === 'normal' && Array.from(text).length > 60 ? shortExcerpt(text, 60) : text;
  return (
    <div className="rounded-xl panel-note px-3.5 py-3">
      <div className="flex items-center gap-2 text-[13px] font-medium mb-2">
        <Avatar m={author} size={23} />
        <span className="truncate">{author.name}</span>
        <span className="text-muted text-[11px] shrink-0">项目负责人</span>
        {preview !== text && (
          <button className="textbtn ml-auto" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起' : '展开全文'}
          </button>
        )}
      </div>
      <p className="text-muted leading-[1.8] text-[13px] whitespace-pre-wrap wrap-anywhere">{expanded ? text : preview}</p>
    </div>
  );
}
function Overview({ openWait }) {
  const { data, byId, nav, viewTask, memberStatus } = useDesk(),
    { project, packs, members, reports } = data;
  const running = packs
    .filter((p) => p.status === 'working' || p.reviewing)
    .sort((a, b) => latest(b).localeCompare(latest(a)));
  function latest(p) {
    return (p.reviewing && byId[p.reviewerId]?.activity?.updatedAt) || p.updatedAt;
  }
  const items = packs.filter((p) => !p.reviewing && ['review', 'blocked', 'rework'].includes(p.status));
  const last = reports.find((r) => !r.toId);
  const statuses = [
    ['working', '工作中'],
    ['waiting', '等待中'],
    ['sleeping', '休眠'],
    ['idle', '空闲'],
  ].map(([s, n]) => [s, n, members.filter((m) => memberStatus(m) === s).length]);
  return (
    <>
      <div className="detailpart">
        <div className="scenery">
          <ProjectCover project={project} demo={data.demo} />
        </div>
        <div className="flex items-center justify-between gap-3 mt-4">
          <h2 className="truncate" title={project.name}>
            {project.name}
          </h2>
          <button className="textbtn" onClick={() => nav('packs')}>
            任务 <CaretRight />
          </button>
        </div>
        <p className="mt-2 text-muted text-[13px] leading-relaxed line-clamp-2" title={project.description}>
          {project.description}
        </p>
        <Acceptance packs={packs} />
        <WaitShortcut openWait={openWait} />
      </div>
      {!!running.length && (
        <div className="detailpart">
          <PanelTitle>
            进行中的任务 <span className="count">{running.length}</span>
          </PanelTitle>
          <WorkList packs={running} />
        </div>
      )}
      <div className="detailpart">
        <PanelTitle>成员工作状态</PanelTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
          {statuses.map(([s, n, num]) => (
            <div key={s} className="flex items-center gap-2">
              <span className={'dot ' + s} />
              <span className="text-muted text-[13px]">{n}</span>
              <b className="ml-auto font-medium">{num}</b>
            </div>
          ))}
        </div>
      </div>
      {!data.demo && <SessionSummary />}
      <div className="detailpart">
        <PanelTitle
          action={
            items.length > 3 && (
              <button className="textbtn" onClick={() => nav('packs')}>
                查看全部
              </button>
            )
          }
        >
          待处理 <span className="count">{items.length}</span>
        </PanelTitle>
        {items.slice(0, 3).map((p) => (
          <button key={p.id} className="todo-line" onClick={() => viewTask(p.id)}>
            <Avatar m={byId[p.assigneeId]} size={32} />
            <span className="flex flex-col text-left gap-0.5 min-w-0">
              <span className="truncate">{p.title}</span>
              <span className="text-[12px] text-muted">
                {byId[p.assigneeId].name} · {taskState(p)}
              </span>
            </span>
            <CaretRight className="text-muted ml-auto shrink-0" />
          </button>
        ))}
        {!items.length && <p className="text-sm text-muted">暂无待处理任务</p>}
      </div>
      <div className="detailpart">
        <PanelTitle
          action={
            <button className="textbtn" onClick={() => nav('reports')}>
              收件箱 <CaretRight />
            </button>
          }
        >
          最新汇报
        </PanelTitle>
        {last ? (
          <LatestReport key={last.id} report={last} author={byId[last.fromId]} />
        ) : (
          <p className="text-[13px] text-muted">项目负责人还没有提交汇报</p>
        )}
      </div>
    </>
  );
}
function Profile({ m, openWait }) {
  const { data, byId, select, memberStatus } = useDesk();
  const status = memberStatus(m);
  const d = data.departments.find((x) => x.id === m.departmentId);
  const parent = m.kind === 'project' ? null : byId[m.kind === 'lead' ? data.project.leadId : d.leadId];
  const assigned = tasksFor(data, byId, m);
  const manager = m.kind !== 'worker';
  const review = m.activity?.kind === 'review' && data.packs.find((p) => p.id === m.activity.packId);
  const pending = data.packs.filter(
    (p) => p.status === 'review' && p.reviewerId === m.id && !assigned.includes(p) && !p.reviewing,
  );
  return (
    <>
      <div className="detailpart">
        <div className="flex items-center gap-3 mb-3.5">
          <Avatar m={m} size={50} />
          <div className="min-w-0">
            <div className="text-lg font-semibold truncate">{m.name}</div>
            <div className="text-muted text-[13px] truncate">{m.role}</div>
          </div>
          <div className="ml-auto">
            <Status value={status} memberId={m.id} activity={m.activity} />
          </div>
        </div>
        <p className="leading-relaxed text-[13px] text-muted">
          {m.description || d?.description || '尚未填写职责'}
        </p>
        <WaitShortcut openWait={openWait} member={m} />
        {!data.demo && <SessionDetail member={m} />}
      </div>
      {m.activity && (
        <div className="detailpart" data-testid="member-activity">
          <PanelTitle>{status === 'working' ? '当前工作' : '已登记的工作'}</PanelTitle>
          {review && <BoxLink p={review} />}
          {m.activity.note && <p className="text-[13px] mt-2 break-words">{m.activity.note}</p>}
          <p className="subtle mt-2">
            {review && '第 ' + m.activity.revision + ' 版 · '}更新于 {time(m.activity.updatedAt)}
          </p>
        </div>
      )}
      {manager && <TeamProgress m={m} packs={assigned} />}
      <div className="detailpart">
        <dl>
          <dt>所属部门</dt>
          <dd>{d?.name || '项目组'}</dd>
          <dt>汇报对象</dt>
          <dd>
            {parent ? (
              <button onClick={() => select(parent.id)} className="textbtn">
                {parent.name} <ArrowUpRight />
              </button>
            ) : (
              '你'
            )}
          </dd>
          {!data.demo && (
            <>
              <dt>推理强度</dt>
              <dd><SessionEffort member={m} /></dd>
            </>
          )}
          <dt>会话 ID</dt>
          <dd>
            {m.sessionId ? (
              <>
                <span title={m.sessionId} className="truncate">
                  {m.sessionId}
                </span>
                <CopyBtn text={m.sessionId} label="复制会话 ID" />
              </>
            ) : (
              '尚未绑定'
            )}
          </dd>
          <dt>成员 ID</dt>
          <dd className="mono">
            {m.id.slice(0, 8)}
            <CopyBtn text={m.id} label="复制成员 ID" />
          </dd>
        </dl>
      </div>
      {pending.length > 0 && (
        <div className="detailpart">
          <PanelTitle>待此成员验收</PanelTitle>
          {pending.map((p) => (
            <BoxLink key={p.id} p={p} />
          ))}
        </div>
      )}
      {!manager && (!!assigned.length || (!m.activity && !pending.length)) && (
        <div className="detailpart">
          <PanelTitle>
            负责的任务 <span className="count">{assigned.length}</span>
          </PanelTitle>
          {assigned.length ? (
            assigned.map((p) => <BoxLink p={p} key={p.id} showUpdate />)
          ) : (
            <p className="text-[13px] text-muted">还没有分配任务</p>
          )}
        </div>
      )}
    </>
  );
}
function MemberLine({ m, onSelect, top = false }) {
  const { data, member, byId, memberStatus, waiting } = useDesk();
  const tasks = tasksFor(data, byId, m);
  const { accepted, total, pct } = summarize(tasks);
  const manager = m.kind !== 'worker';
  const s = memberStatus(m);
  const latest = waiting.entries.get(m.id)?.row;
  const own = latest?.p?.assigneeId === m.id ? latest.p : null;
  const pack = !manager && !m.activity ? own || (tasks[0]?.status !== 'done' ? tasks[0] : null) : null;
  const activityTitle = m.activity?.title || m.activity?.note;
  return (
    <button
      title={[m.name, m.role, activityTitle || pack?.title].filter(Boolean).join(' · ')}
      aria-pressed={member?.id === m.id}
      className={'member ' + (top ? 'root-employee ' : '') + (member?.id === m.id ? 'selected' : '')}
      onClick={() => onSelect(m.id)}
    >
      {(top || !manager) && <RoleGlass />}
      {s === 'working' && <WorkSheen memberId={m.id} />}
      <div className="relative shrink-0">
        <Avatar m={m} size={top ? 48 : 38} />
        <i className={'dot absolute ' + s} />
      </div>
      <div className="persontext">
        <strong>
          {m.name}
          {top && <CrownSimple size={16} weight="fill" />}
        </strong>
        <small>{m.role}</small>
      </div>
      {data.demo ? (
        <Status memberId={m.id} value={s} activity={m.activity} />
      ) : (
        <span className="member-states">
          <Status memberId={m.id} value={s} activity={m.activity} />
          <SessionSignal member={m} compact />
        </span>
      )}
      {!manager && activityTitle && (
        <div className="current-work">
          <span className="truncate">{activityTitle}</span>
          {m.activity.revision && <b className="text-muted shrink-0">第 {m.activity.revision} 版</b>}
        </div>
      )}
      {manager && !!total && (
        <div className="current-work team-work">
          <span className="truncate">
            {top ? '项目' : '部门'}已验收 {accepted} / {total}
          </span>
          <b className="mono">{pct}%</b>
          <Progress value={(accepted * 100) / total} />
        </div>
      )}
      {pack && (
        <div className={'current-work s-' + (pack.status === 'working' ? s : pack.status)}>
          <span className="truncate">{pack.phase && phaseNames[pack.phase] + ' · '}{pack.title}</span>
          <b>
            {pack.status !== 'working' && taskState(pack)} {(pack.status !== 'todo' || pack.progress > 0) && pack.progress + '%'}
          </b>
          {(pack.status !== 'todo' || pack.progress > 0) && <Progress value={pack.progress} />}
        </div>
      )}
      {pack && latest && !latest.context && <WaitLine task={pack} />}
    </button>
  );
}
function Department({ dep, onSelect }) {
  const { data, byId, member } = useDesk(),
    [collapsed, collapse] = useState(false);
  const members = data.members.filter((x) => x.departmentId === dep.id && x.kind === 'worker');
  const Icon = groupIcon(dep.name);
  useLayoutEffect(() => {
    if (member?.departmentId === dep.id && member.kind === 'worker') collapse(false);
  }, [member?.id]);
  return (
    <section className={'dept' + (member?.departmentId === dep.id ? ' focused' : '')}>
      <div className="boss">
        <RoleGlass />
        <div className="dept-top">
          <button
            className="flex items-center gap-2 min-w-0 grow"
            aria-expanded={!collapsed}
            title={collapsed ? '展开部门' : '收起部门'}
            onClick={() => collapse(!collapsed)}
          >
            <Icon size={19} weight="duotone" className="depticon shrink-0" />
            <b className="truncate">{dep.name}</b>
            <span className="count">{members.length + 1}</span>
            {collapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
          </button>
        </div>
        <MemberLine m={byId[dep.leadId]} onSelect={onSelect} />
      </div>
      <div className="dept-body">
        {!collapsed &&
          members.length > 0 &&
          members.map((m) => (
            <div className="twig" key={m.id}>
              <MemberLine m={m} onSelect={onSelect} />
            </div>
          ))}
      </div>
    </section>
  );
}
const clampZoom = (value, floor) => Math.min(1.7, Math.max(floor, Math.round(value * 1000) / 1000));

function MapView({ deps, onSelect, lead, views, viewKey }) {
  const { member } = useDesk();
  const area = useRef(),
    tree = useRef(),
    wheel = useRef(),
    drag = useRef();
  const [saved] = useState(() => views.get(viewKey));
  const [scale, zoom] = useState(saved?.scale ?? null),
    [auto, fit] = useState(1);
  const actual = scale ?? auto;
  const minZoom = Math.min(0.35, auto, actual);
  // Remember manual zoom and pan only for this window. A null scale always re-fits on mount.
  useLayoutEffect(() => {
    if (saved?.scale != null) area.current.scrollTo(saved.left, saved.top);
  }, [saved]);
  useLayoutEffect(() => {
    const el = area.current;
    return () => {
      views.set(viewKey, { ...views.get(viewKey), scale, left: el.scrollLeft, top: el.scrollTop });
    };
  }, [views, viewKey, scale]);
  useLayoutEffect(() => {
    const anchor = wheel.current;
    wheel.current = null;
    if (anchor && actual === anchor.next) {
      // CSS zoom changes both the tree size and its centered margins.
      const rect = tree.current.getBoundingClientRect();
      area.current.scrollBy(rect.left + rect.width * anchor.u - anchor.x, rect.top + rect.height * anchor.v - anchor.y);
      return;
    }
    if (!member) return;
    const frame = requestAnimationFrame(() =>
      tree.current
        ?.querySelector('.member.selected')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [member?.id, actual]);
  useEffect(() => {
    const el = area.current;
    const onWheel = (event) => {
      const { deltaY, deltaX, deltaMode, clientX: x, clientY: y } = event;
      if (!deltaY || event.shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) return;
      event.preventDefault();
      if (drag.current) return;
      // One mouse wheel notch is about 100 px or three lines. Preserve fine trackpad deltas.
      const unit = deltaMode === 0 ? 100 : deltaMode === 1 ? 3 : 1;
      const delta = Math.sign(deltaY) * Math.min(1, Math.abs(deltaY) / unit);
      const current = wheel.current?.next ?? actual;
      const next = clampZoom(current - delta * 0.1, minZoom);
      if (next === current) return;
      const rect = tree.current.getBoundingClientRect();
      wheel.current = { next, x, y, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height };
      zoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [actual, minZoom]);
  useLayoutEffect(() => {
    const measure = () => {
      const el = area.current;
      if (!el.clientWidth || !el.clientHeight) return;
      const padding = getComputedStyle(tree.current.parentElement);
      const w = el.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      const h = el.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom);
      const ratio = Math.min((w - 4) / tree.current.offsetWidth, (h - 4) / tree.current.offsetHeight);
      fit(Math.max(0.01, Math.min(1.16, Math.floor(ratio * 100) / 100)));
    };
    const ob = new ResizeObserver(measure);
    ob.observe(area.current);
    ob.observe(tree.current);
    measure();
    return () => ob.disconnect();
  }, [deps.length]);
  const n = deps.length;
  return (
    <>
      <div
        ref={area}
        className="canvas-scroll"
        onPointerDown={(e) => {
          if (e.target.closest('button') || e.button !== 0) return;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            l: area.current.scrollLeft,
            t: area.current.scrollTop,
          };
          area.current.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          area.current.scrollTo(d.l + d.x - e.clientX, d.t + d.y - e.clientY);
        }}
        onLostPointerCapture={() => (drag.current = null)}
      >
        <div className="tree-center">
          <GlassOptics />
          <div ref={tree} className="tree" style={{ zoom: actual }}>
            <MemberLine m={lead} onSelect={onSelect} top />
            {n > 0 ? (
              <>
                <div className="branches">
                  {deps.map((dep) => (
                    <Department key={dep.id} dep={dep} onSelect={onSelect} />
                  ))}
                </div>
              </>
            ) : (
              <div className="emptydept">
                <p>项目中还没有部门</p>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="zoomtools floating">
        <IconButton icon={Minus} label="缩小" onClick={() => zoom(clampZoom(actual - 0.1, minZoom))} />
        <button className="mono" title="恢复原始大小（100%）" onClick={() => zoom(1)}>
          {Math.round(actual * 100)}%
        </button>
        <IconButton icon={Plus} label="放大" onClick={() => zoom(clampZoom(actual + 0.1, minZoom))} />
        <span className="h-4 border-r border-line mx-1" />
        <IconButton icon={ArrowsOutSimple} label="显示完整架构图" onClick={() => zoom(null)} />
      </div>
    </>
  );
}
export default function Org({ views }) {
  const { data, byId, member, select, focusDept, nav, memberStatus } = useDesk();
  const viewKey = data.project.id + ':' + focusDept;
  const [mode, setMode] = useState(() => views.get(data.project.id)?.mode || 'tree'),
    [waitKey, setWaitKey] = useState(''),
    [panel, showPanel] = useState(() => views.get(viewKey)?.panel ?? window.innerWidth >= 1150);
  const list = mode === 'list';
  useLayoutEffect(() => {
    views.set(viewKey, { ...views.get(viewKey), panel });
    views.set(data.project.id, { mode });
  }, [views, viewKey, data.project.id, panel, mode]);
  useEffect(() => {
    if (member) showPanel(true);
  }, [member?.id]);
  const deps = data.departments.filter((d) => !focusDept || d.id === focusDept);
  const lead = byId[data.project.leadId];
  const onSelect = (id) => {
    select(id);
    showPanel(true);
  };
  const rows = data.members.filter((m) => !focusDept || m.departmentId === focusDept);
  function openWait(key) {
    setWaitKey(key);
    setMode('waits');
  }
  const toolbar = (
    <div className="map-tools">
      <div className="floating mode-switch">
        {[
          [TreeStructure, '架构图', 'tree'],
          [Rows, '成员列表', 'list'],
          [FlowArrow, '阻塞关系', 'waits'],
        ].map(([I, name, key]) => (
          <button key={key} aria-pressed={mode === key} onClick={() => key === 'waits' ? openWait('') : setMode(key)}>
            <I size={15} />
            {name}
          </button>
        ))}
      </div>
      <Select
        className="select dept-choice"
        aria-label="查看部门"
        value={focusDept}
        onChange={(e) => nav('org', e.target.value)}
      >
        <option value="">全部部门</option>
        {data.departments.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </Select>
      {!panel && mode !== 'waits' && (
        <button className="btn ml-auto" onClick={() => showPanel(true)}>
          <Sidebar size={15} />
          项目概览
        </button>
      )}
    </div>
  );
  if (mode === 'waits') return <WaitMap toolbar={toolbar} initialKey={waitKey} />;
  return (
    <div className="org-layout">
      <div className={'map-area ' + (list ? 'as-list' : '')}>
        {toolbar}
        {list ? (
          <div className="scroll-list">
            <div className={'row-table' + (data.demo ? '' : ' with-sessions')}>
              <div className="listrow hd">
                <span>成员</span>
                <span>部门 / 岗位</span>
                {!data.demo && <span>推理强度</span>}
                <span>工作状态</span>
                {!data.demo && <span>Codex 会话</span>}
              </div>
              {rows.map((m) => {
                const status = memberStatus(m);
                const tasks = tasksFor(data, byId, m);
                const { accepted, total } = summarize(tasks);
                const active = m.kind === 'worker' && tasks[0]?.status !== 'done' && tasks[0];
                return (
                  <button
                    key={m.id}
                    onClick={() => onSelect(m.id)}
                    className={'listrow ' + (member?.id === m.id ? 'chosen' : '')}
                  >
                    {status === 'working' && <WorkSheen memberId={m.id} />}
                    <span className="flex items-center gap-3 min-w-0">
                      <Avatar m={m} />
                      <span className="truncate" title={m.name}>
                        {m.name}
                      </span>
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate">
                        {deps.find((d) => d.id === m.departmentId)?.name || '项目组'} · {m.role}
                      </span>
                      {m.activity ? (
                        <span className="block truncate subtle mt-1">
                          {m.activity.title || m.activity.note || m.activity.label}
                        </span>
                      ) : !!total && (
                        <span className="block truncate subtle mt-1">
                          {active
                            ? taskState(active) + ' ' + active.progress + '% · ' + active.title
                            : '已验收 ' + accepted + ' / ' + total}
                        </span>
                      )}
                    </span>
                    {!data.demo && <SessionEffort member={m} />}
                    <span>
                      <Status memberId={m.id} value={status} activity={m.activity} />
                    </span>
                    {!data.demo && <SessionSignal member={m} />}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <MapView lead={lead} onSelect={onSelect} deps={deps} views={views} viewKey={viewKey} />
        )}
      </div>
      {panel && (
        <aside className="inspector">
          <div className="detailtitle">
            <h2>{member ? '成员详情' : '项目概览'}</h2>
            <IconButton
              label={member ? '返回项目概览' : '收起项目概览'}
              icon={X}
              onClick={() => (member ? select('') : showPanel(false))}
            />
          </div>
          <div key={member?.id || 'project'} className="detailscroll appear">
            {member ? <Profile m={member} openWait={openWait} /> : <Overview openWait={openWait} />}
          </div>
        </aside>
      )}
    </div>
  );
}
