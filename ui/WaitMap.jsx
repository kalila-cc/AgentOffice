'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowRight, ArrowSquareOut, CaretRight, CheckCircle, Clock,
  FlowArrow, HourglassMedium, Package, WarningCircle,
} from '@phosphor-icons/react';
import { Avatar, BoxLink, PanelTitle, phaseNames, resuming, taskState, useDesk } from './shared';
import { waitDuration } from './waiting.mjs';
import { traceWait, waitGraph } from './waitGraph.mjs';
import './waits.css';

// All visible clocks share one timer. A tick touches no project data or IPC.
const listeners = new Set();
let timer, observedAt = Date.now();
function tick() {
  observedAt = Date.now();
  for (const listener of listeners) listener();
}
function visibility() {
  clearInterval(timer);
  if (!document.hidden && listeners.size) {
    tick();
    timer = setInterval(tick, 1000);
  }
}
function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', visibility);
    visibility();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    }
  };
}
const readClock = () => observedAt;
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const stamp = (at) => Number.isFinite(at) ? timeFormat.format(at) : '时间未知';
function Ticking({ since, precise }) {
  const now = useSyncExternalStore(subscribe, readClock);
  return waitDuration(now - since, precise);
}
function Duration({ row, precise = false }) {
  if (!Number.isFinite(row.since)) return <span className="wait-duration">时间未知</span>;
  return (
    <span className="wait-duration" title={'开始于 ' + stamp(row.since)}>
      {row.approximate && '至少'}
      <Ticking since={row.since} precise={precise} />
    </span>
  );
}

const labels = {
  blocked: '任务受阻', scope: '确认范围', dependency: '前置任务',
  review: '等待验收', result: '等验收结论', evidence: '验收材料',
  department: '等部门交付', project: '等项目交付', confirm: '待本人确认', unlinked: '未关联任务',
};
function pendingLabel({ p, kind, target }) {
  if (kind === 'reviewer') return target ? '等验收材料' : p.reviewing ? '验收未结束' : '待本人验收';
  if (kind === 'assigned') return p.status === 'working' ? '任务未完成' : taskState(p);
  return labels[kind];
}
function recipient(row, byId) {
  return byId[row.kind === 'department' || row.kind === 'project' ? row.p.assigneeId : row.toId];
}
function reason(row, byId) {
  const name = recipient(row, byId)?.name;
  if (row.context) {
    if (name && (row.kind === 'department' || row.kind === 'project')) return '等' + name + '交付';
    if (name && row.target) return '等' + name + '提交材料';
    if (row.kind === 'unlinked') return ({ coordinate: '协调未结束', report: '汇报未完成' })[byId[row.fromId]?.activity?.kind] || '未登记原因';
    return pendingLabel(row);
  }
  switch (row.kind) {
    case 'scope': return '等' + (name || '主管') + '确认范围';
    case 'review': return '等' + (name || '指定验收人') + '验收';
    case 'result': return name ? '等' + name + '的验收结论' : '等验收结论';
    case 'dependency': return name && row.fromId !== row.toId ? '等' + name + '的任务通过验收' : '等前置任务通过验收';
    case 'evidence': return row.fromId === row.toId ? '等另一项任务提交材料' : '等' + (name || '其他成员') + '提交材料';
    default: return name ? '等待' + name + '协助' : row.note || '等待协调';
  }
}
function matches(row, byId, departmentId) {
  if (row.context) return !departmentId || byId[row.fromId]?.departmentId === departmentId;
  return !departmentId || [row.fromId, row.toId, row.p.status === 'review' && row.p.reviewerId]
    .some((id) => byId[id]?.departmentId === departmentId);
}

export function WaitLine({ task }) {
  const { waits, byId } = useDesk();
  const first = waits?.byTask.get(task.id)?.[0];
  if (!first) return null;
  const text = reason(first, byId);
  return (
    <span className={'wait-line' + (first.kind === 'blocked' ? ' is-blocked' : '')}>
      <HourglassMedium size={13} className="shrink-0" />
      <span className="truncate" title={text}>{text}</span>
      <Duration row={first} />
    </span>
  );
}

export function WaitShortcut({ openWait, member }) {
  const { byId, focusDept, waiting } = useDesk();
  const rows = waiting.links.filter((row) => matches(row, byId, focusDept) &&
    (!member || row.fromId === member.id || row.toId === member.id || (row.p?.status === 'review' && row.p.reviewerId === member.id) ||
      (member.kind === 'lead' && byId[row.fromId]?.departmentId === member.departmentId) || member.kind === 'project'));
  if (!rows.length) return null;
  const first = rows.find((r) => r.fromId === member?.id) || rows[0];
  const caption = member && first.toId === member.id && first.fromId !== member.id ? '对方已等' : '已等';
  return (
    <button className="wait-shortcut" onClick={() => openWait(first.key)}>
      <FlowArrow size={17} />
      <span>阻塞关系</span>
      <span className="ml-auto">{first.context && !Number.isFinite(first.since)
        ? reason(first, byId) : <>{caption} <Duration row={first} /></>}</span>
      <CaretRight size={13} />
    </button>
  );
}

export function TaskWaits({ task }) {
  const { waits, byId, viewTask } = useDesk();
  const rows = waits?.byTask.get(task.id);
  if (!rows) return null;
  return (
    <div className="task-waits">
      {rows.map((row) => (
        <div key={row.key}>
          <div className="flex items-center gap-2">
            <Clock size={15} className="shrink-0" />
            <span className="truncate">{row.kind === 'blocked' && !row.toId ? '任务受阻' : reason(row, byId)}</span>
            <span className="ml-auto"><Duration row={row} /></span>
          </div>
          <small>从 {stamp(row.since)} 起{row.approximate && ' · 旧记录仅能确认最短时长'}</small>
          {row.target && (
            <button className="textbtn mt-1 flex max-w-full" onClick={() => viewTask(row.target.id)}>
              <span className="truncate">{byId[row.toId]?.name} · {row.target.title}</span><ArrowRight />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Node({ member, title, subtitle, missing, assignment }) {
  return (
    <span className="wait-node">
      {assignment ? <Package className="shrink-0 text-muted" size={26} /> :
        member ? <Avatar m={member} size={34} /> : <WarningCircle className="shrink-0 text-muted" size={28} />}
      <span className="min-w-0">
        <span className="flex items-center gap-2 min-w-0">
          <b className="truncate">{assignment || member?.name || missing}</b>
          {subtitle && <span className="wait-sub truncate">{subtitle}</span>}
        </span>
        <span className="wait-caption line-clamp-2" title={title}>{title}</span>
      </span>
    </span>
  );
}

function WaitNode({ node, current, choose, narrow }) {
  const { byId, data, viewTask } = useDesk();
  const { task, end, outgoing } = node;
  const sharedReview = !task && !node.memberId && node.incoming.length > 1;
  const incoming = current.to === node ? current : sharedReview ? node.incoming[0] : node.parent;
  const member = byId[node.memberId || (task ? task.assigneeId : end.toId)];
  let title, subtitle, assignment;
  if (node.memberId) {
    title = member.role;
    subtitle = data.departments.find((d) => d.id === member.departmentId)?.name || '项目组';
  } else if (task) {
    title = task.title;
    subtitle = task.status === 'working' ? (narrow ? '' : '进行中 ') + task.progress + '%' : taskState(task);
    if (outgoing[0]?.row.kind === 'evidence') subtitle = narrow ? '等材料' : '等验收材料';
    else if (!incoming && outgoing[0]?.row.revision) subtitle = '第 ' + task.revision + ' 版';
    if (node.incoming.some((e) => e.row.kind === 'assigned')) {
      const shared = node.incoming.some((e) => !e.row.context);
      assignment = shared ? member.name : phaseNames[task.phase] || taskState(task);
      subtitle = [shared && taskState(task), task.progress && task.progress + '%'].filter(Boolean).join(' ');
    }
  } else if (node.loop) {
    title = end.target.title;
    subtitle = '循环等待';
  } else if (end.kind === 'unlinked') {
    assignment = '暂无前置记录';
    title = byId[end.fromId].activity?.note || '尚未登记关联任务或等待对象';
  } else if (end.kind === 'reviewer') {
    assignment = '第 ' + end.p.revision + ' 版';
    subtitle = byId[end.p.assigneeId]?.name + ' 提交';
    title = end.p.title;
  } else if (end.kind === 'confirm') {
    assignment = '确认范围';
    title = end.p.feedback || end.p.title;
  } else if (sharedReview) {
    const checking = node.incoming.filter((e) => e.row.kind === 'result').length;
    const queued = node.incoming.length - checking;
    subtitle = '验收人';
    title = [checking && '验收中 ' + checking + ' 项', queued && '待验收 ' + queued + ' 项']
      .filter(Boolean).join(narrow ? '\n' : ' · ');
  } else {
    const dept = data.departments.find((d) => d.id === member?.departmentId)?.name;
    if (end.kind === 'review' || end.kind === 'result') {
      subtitle = end.kind === 'result' ? '验收中' : '验收人';
      title = [dept, member?.role].filter((s, i, a) => s && a.indexOf(s) === i).join(' · ');
    } else title = (outgoing.length ? '' : end.note) || dept || member?.role;
  }
  const own = outgoing[0]?.row;
  const detail = own || incoming?.row;
  return (
    <button
      className={incoming ? 'wait-dest' : 'wait-source'}
      data-task={task?.id}
      data-waiter={own?.fromId}
      data-current={current.to === node || current.from === node || undefined}
      data-state={node.loop ? 'loop' : sharedReview ? 'reviewer' : end?.kind}
      style={{ left: 'calc(' + node.level + ' * var(--stride))', top: 'calc(' + node.lane + ' * var(--pitch) + 6px)' }}
      onClick={() => detail ? choose(detail) : viewTask(task.id)}
      title={(detail ? '查看等待详情' : '查看任务') + ' · ' + (title || '尚未记录原因')}
    >
      <Node member={member} title={title || member?.role || '尚未记录原因'} subtitle={subtitle} assignment={assignment}
        missing={end?.p?.status === 'review' ? '未指定验收人' : '未指定协助人'} />
      {incoming && <CaretRight size={14} className="shrink-0" />}
    </button>
  );
}

// Every edge has space for its own timer, even where several paths converge.
// Elbows stay outside the cards. No DOM measurements per node or clock tick.
function route({ from, to, lane }, stride, card, pitch, turn) {
  const x = from.level * stride + card, right = to.level * stride;
  const y = (lane + 0.5) * pitch;
  const a = (from.lane + 0.5) * pitch, b = (to.lane + 0.5) * pitch;
  const leftBend = x + turn, rightBend = right - turn;
  const s = Math.sign(y - a), t = Math.sign(b - y);
  const r = Math.min(9, Math.abs(y - a) / 2), q = Math.min(9, Math.abs(b - y) / 2);
  let d = 'M' + x + ',' + a;
  if (s) d += ' H' + leftBend + ' V' + (y - s * r) + ' Q' + leftBend + ',' + y + ' ' + (leftBend + r) + ',' + y;
  if (t) d += ' H' + (rightBend - q) + ' Q' + rightBend + ',' + y + ' ' + rightBend + ',' + (y + t * q) + ' V' + b;
  d += ' H' + (right - 2);
  const head = 'M' + (right - 7) + ',' + (b - 4) + ' l5,4 -5,4';
  return { d, head, x: ((s ? leftBend : x) + (t ? rightBend : right)) / 2, y };
}

function WaitChains({ graph, selected, choose }) {
  const { byId } = useDesk();
  const frame = useRef();
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current;
    const measure = () => setWidth(el.clientWidth - 4);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  const { levels, lanes, nodes, edges } = graph;
  const dense = levels >= 3 && width < 800;
  const gap = Math.max(dense ? 62 : 101, Math.min(206, Math.floor(width / (2.7 * levels + 1.6))));
  const card = Math.max(dense ? 96 : 124, Math.floor((width - levels * gap) / (levels + 1)));
  const stride = card + gap, pitch = card < 124 ? 116 : card < 216 ? 104 : 96;
  const turn = Math.min(28, Math.floor(gap / 7));
  const current = edges.find((e) => e.row === selected);
  const trace = traceWait([current]);
  const routes = edges.map((e) => ({ e, ...route(e, stride, card, pitch, turn) }));
  return (
    <div className="wait-viewport" ref={frame}>
      <div className={'wait-graph' + (card < 216 ? ' compact' : '') + (dense ? ' dense' : '')}
        style={{ width: levels * stride + card, height: lanes * pitch,
          '--card-width': card + 'px', '--stride': stride + 'px', '--pitch': pitch + 'px', '--gap': gap + 'px' }}>
        <svg className="wait-wires" width="100%" height="100%" aria-hidden="true">
          {routes.toSorted((a, b) => Number(trace.has(a.e)) - Number(trace.has(b.e))).map(({ e, d, head }) => (
            <g key={e.row.key} className={trace.has(e) ? 'traced' : ''} data-context={e.row.context} onClick={() => choose(e.row)}>
              <path d={d} />
              <path d={head} />
              <path className="wire-hit" d={d} />
            </g>
          ))}
        </svg>
        {nodes.map((node) => <WaitNode key={node.key} node={node} current={current} narrow={card < 164} choose={choose} />)}
        {routes.map(({ e, x, y }) => {
          const { row } = e;
          return (
            <button key={row.key} className={'wait-path k-' + row.kind} data-wait={row.key} data-from={row.fromId}
              style={{ left: x, top: y }} aria-pressed={current === e} data-traced={trace.has(e) || undefined}
              title={byId[row.fromId]?.name + ' · ' + reason(row, byId)}
              onClick={() => choose(row)}>
              <span>{row.kind === 'unlinked' ? reason(row, byId) : row.context ? pendingLabel(row) : labels[row.kind]}</span>
              {(!row.context || Number.isFinite(row.since)) && <Duration row={row} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function assignmentNote(p) {
  if (p.status === 'working') return '任务仍在进行，当前未检测到会话运行。';
  if (resuming(p)) return phaseNames[p.phase] + '阶段尚未启动，任务进度已保留。';
  return p.status === 'rework' ? '验收已退回，等待修改。' : '任务已分配，尚未开始执行。';
}

function WaitLinks({ heading, items, choose, showTarget }) {
  const { byId } = useDesk();
  if (!items.length) return null;
  return (
    <div className="detailpart">
      <PanelTitle>{heading}</PanelTitle>
      {items.map((r) => (
        <button className="wait-follow" key={r.key} onClick={() => choose(r)}>
          <FlowArrow className="shrink-0" size={16} />
          <span className="min-w-0">
            <span className="block truncate">
              {byId[r.fromId]?.name} → {byId[r.toId]?.name || labels[r.kind]} · <Duration row={r} />
            </span>
            <span className="block truncate subtle">{reason(r, byId)}</span>
            <span className="block truncate subtle">{(showTarget && r.target?.title) || r.p.title}</span>
          </span>
          <CaretRight className="ml-auto shrink-0" />
        </button>
      ))}
    </div>
  );
}

function WaitDetail({ row, links, choose }) {
  const { byId, viewTask } = useDesk();
  const { p, target, kind, since } = row;
  const person = recipient(row, byId);
  if (row.context) {
    const timed = Number.isFinite(since);
    const label = pendingLabel(row);
    const member = byId[row.fromId];
    const summary = kind === 'assigned' ? assignmentNote(p)
      : kind === 'confirm' ? p.feedback || '待确认可修改和只读范围。'
      : kind === 'unlinked' ? member.activity?.note || '尚未登记前置任务或等待对象。'
      : kind === 'reviewer' && !target ? '这项任务已交给' + member.name + '验收。' : '';
    // Follow the same task IDs as the chart. Only the person on each
    // recorded link gets its timer, including when a manager selects it.
    const chain = [];
    const direct = new Map(links.map((r) => [r.p.id, r]));
    let task = target || (person && p);
    while (task && direct.has(task.id)) {
      const step = direct.get(task.id);
      direct.delete(task.id);
      chain.push(step);
      task = step.target;
    }
    return (
      <aside className="inspector wait-inspector" aria-label="等待详情">
        <div className="detailtitle"><h2>等待详情</h2></div>
        <div className="detailscroll appear" key={row.key}>
          <div className="detailpart">
            <PanelTitle>{member.name} · {label}</PanelTitle>
            {timed && <>
              <div className="wait-big"><Clock size={21} /><Duration row={row} precise /></div>
              <div className="wait-times">
                <span>{row.approximate ? '可追溯至' : '开始等待'}</span><time>{stamp(since)}</time>
              </div>
            </>}
            {person && <div className="wait-people">
              <Avatar m={member} size={23} /><span className="truncate">{member.name}</span>
              <ArrowRight className="shrink-0 text-muted" />
              <Avatar m={person} size={23} /><span className="truncate">{person.name}</span>
            </div>}
            {summary && <p className="wait-note">{summary}</p>}
          </div>
          <WaitLinks heading="前置阻塞" items={chain} choose={choose} showTarget />
          {p && <div className="detailpart">
            <PanelTitle>相关任务</PanelTitle>
            {target && <BoxLink p={target} showUpdate />}
            <BoxLink p={p} showUpdate />
          </div>}
        </div>
      </aside>
    );
  }
  const related = links.filter((other) => other.p.id === target?.id || other.target?.id === p.id);
  const sameTarget = links.filter((other) => other.p.id !== p.id && (target
    ? other.target?.id === target.id
    : row.toId && other.toId === row.toId && !other.target && (other.kind === kind ||
      (['review', 'result'].includes(kind) && ['review', 'result'].includes(other.kind)))));
  const note = row.note || ({
    dependency: '这项任务需要等前置任务通过验收后才能开始。',
    evidence: '验收需要另一项任务的交付材料。材料提交或开始验收后，这段等待结束。',
    review: '正在排队。验收人开始检查后，继续等验收结论。',
    result: person?.activity?.packId === p.id && person.activity.note,
    scope: '等待直属主管明确可修改和只读范围。',
  })[kind];
  return (
    <aside className="inspector wait-inspector" aria-label="等待详情">
      <div className="detailtitle"><h2>等待详情</h2></div>
      <div className="detailscroll appear" key={row.key}>
        <div className="detailpart">
          <div className="wait-big"><Clock size={21} className="shrink-0" /><Duration row={row} precise /></div>
          <div className="wait-times">
            <span>开始等待</span><time>{stamp(since)}</time>
            {kind === 'result' && Number.isFinite(row.reviewStartedAt) && (
              <>
                {!row.approximate && <><span>排队用时</span><span>{waitDuration(row.reviewStartedAt - since, true)}</span></>}
                <span>验收用时</span><span><Ticking since={row.reviewStartedAt} precise /></span>
              </>
            )}
          </div>
          {row.approximate && Number.isFinite(since) && (
            <p className="subtle mt-2">旧记录缺少准确的开始时间，仅显示能确认的最短时长。</p>
          )}
        </div>
        <div className="detailpart">
          <PanelTitle>{labels[kind]}</PanelTitle>
          <div className="wait-people">
            <span className="truncate">{byId[row.fromId]?.name}</span>
            <ArrowRight className="shrink-0 text-muted" />
            <span className="truncate">{row.fromId === row.toId ? '本人的另一项任务' : person?.name || '未指定'}</span>
          </div>
          {note && <p className="wait-note">{note}</p>}
          {target && <BoxLink p={target} showUpdate />}
        </div>
        <WaitLinks heading="关联等待" items={related} choose={choose} />
        <WaitLinks heading={target ? '也在等这项任务' : '也在等' + person?.name} items={sameTarget} choose={choose} />
        <div className="detailpart">
          <PanelTitle action={<button className="textbtn" onClick={() => viewTask(p.id)}>查看任务 <ArrowSquareOut /></button>}>
            等待中的任务
          </PanelTitle>
          <p className="text-[13px] wrap-anywhere">{p.title}</p>
          <p className="subtle mt-2">{byId[p.assigneeId]?.name} · 当前{taskState(p)}</p>
        </div>
      </div>
    </aside>
  );
}

function WaitingMembers({ members, selected, choose }) {
  const { byId } = useDesk();
  return (
    <section className="waiting-members" aria-label="等待中的成员">
      <h3>等待中的成员（{members.length}）</h3>
      <div>
        {members.map(({ member: m, row }) => {
          const label = reason(row, byId);
          return (
            <button key={m.id} data-member={m.id} aria-pressed={row === selected} onClick={() => choose(row)}
              title={[m.name, label, row.p?.title].filter(Boolean).join(' · ')}>
              <Avatar m={m} size={25} /><b className="truncate">{m.name}</b><span className="truncate">{label}</span><CaretRight size={12} />
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function WaitMap({ toolbar, initialKey }) {
  const { focusDept, byId, waiting } = useDesk();
  const graph = useMemo(() => waitGraph(waiting.links, focusDept && ((r) => matches(r, byId, focusDept))),
    [waiting, focusDept, byId]);
  const open = graph.edges.map((e) => e.row);
  const contextual = open.some((r) => r.context);
  const [picked, setPicked] = useState(() => open.find((r) => r.key === initialKey)?.fromId);
  const members = [...waiting.entries.values()].filter(({ member }) => !focusDept || member.departmentId === focusDept);
  const selected = open.find((r) => r.fromId === picked) || open[0];
  useEffect(() => {
    if (picked) document.querySelector('.wait-path[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [picked, selected?.key]);
  const choose = (row) => setPicked(row.fromId);
  return (
    <div className="org-layout">
      <div className="map-area wait-area">
        {toolbar}
        {open.length || members.length ? (
          <div className="wait-scroll">
            <section className="wait-board" aria-label="任务等待关系"
              style={{ maxWidth: Math.min(1840, 1180 + Math.max(0, graph.levels - 1) * 330) }}>
              {!!members.length && <WaitingMembers members={members} selected={selected} choose={choose} />}
              {open.length ? (
                <>
                  <div className="wait-head">
                    <span>{contextual ? '等待关系' : '最近受阻的任务'}（{open.length}） · 每人一项</span>
                    {contextual ? <span className="wait-legend">虚线表示待办或交付</span>
                      : <span>等待方 <ArrowRight size={15} /> 等待对象</span>}
                  </div>
                  <WaitChains graph={graph} selected={selected} choose={choose} />
                </>
              ) : <p className="subtle">当前等待未关联任务。</p>}
            </section>
          </div>
        ) : (
          <div className="wait-clear" role="status"><CheckCircle size={21} />当前没有等待中的成员或任务</div>
        )}
      </div>
      {selected && <WaitDetail row={selected} links={open.filter((r) => !r.context)} choose={choose} />}
    </div>
  );
}
