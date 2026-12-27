import { Portrait } from './Art';
import { WorkSheen } from './WorkSheen';
import React, { createContext, useContext } from 'react';
import {
  Copy,
  CheckCircle,
  Package,
  ArrowRight,
  ClockClockwise,
  Check,
  WarningCircle,
  Moon,
  Hourglass,
  MagnifyingGlass,
  CircleDashed,
  Folders,
  TreeStructure,
  Tray,
  PlugsConnected,
  Info,
  Palette,
  Code,
  Flask,
  Buildings,
  FileText,
  Stack,
  BookOpenText,
} from '@phosphor-icons/react';

export const Context = createContext(null);
export const useDesk = () => useContext(Context);
// Save controls, not snapshots. Inactive projects don't need a mounted page.
export function useViewState(key, initial) {
  const { memory, tabs, page } = useDesk();
  const name = tabs.active + ':' + page + ':' + key;
  const [value, setValue] = React.useState(() => {
    if (memory.has(name)) return memory.get(name);
    return typeof initial === 'function' ? initial() : initial;
  });
  React.useLayoutEffect(() => {
    memory.set(name, value);
  }, [memory, name, value]);
  return [value, setValue];
}
export const stateNames = {
  sleeping: '休眠',
  waiting: '等待中',
  idle: '空闲',
  working: '进行中',
  blocked: '受阻',
  todo: '待开始',
  review: '待验收',
  done: '已验收',
  rework: '待修改',
};
export const labels = {
  projects: ['项目列表', Folders],
  org: ['组织架构', TreeStructure],
  packs: ['任务', Package],
  review: ['验收中心', CheckCircle],
  reports: ['汇报收件箱', Tray],
  context: ['共享上下文', BookOpenText],
  log: ['活动记录', ClockClockwise],
  bridge: ['接入 Codex', PlugsConnected],
  settings: ['项目信息', Info],
};
export const phaseNames = {
  analysis: '只读分析', development: '开发', check: '轻量自检', build: '构建',
  verify: '高负载验证', benchmark: '性能基准测试', report: '整理结果',
};
export function resuming(p) {
  return !!p.phase && ['todo', 'rework'].includes(p.status) && p.phase !== p.phases[0];
}
export function taskState(p) {
  if (p.status === 'review' && p.reviewing) return '验收中';
  return resuming(p) ? (p.status === 'rework' ? '返工待继续' : '待继续') : stateNames[p.status];
}
export function pendingName(packs) {
  const todo = packs.filter((p) => p.status === 'todo');
  if (!todo.some(resuming)) return stateNames.todo;
  return todo.every(resuming) ? '待继续' : '待开始 / 待继续';
}
export function phaseText(p) {
  return (resuming(p) ? taskState(p) + ' · ' : '') + phaseNames[p.phase];
}
export function PhaseBadge({ p, showState = false }) {
  if (!p.phase) return p.workload === 'heavy' && <span className="heavy">高负载</span>;
  const title = p.phases.map((v) => phaseNames[v]).join(' → ');
  return (
    <span className={p.workload === 'heavy' ? 'heavy shrink-0' : 'count shrink-0'} title={title}>
      {showState ? phaseText(p) : phaseNames[p.phase]}
    </span>
  );
}
export const reportLabels = { normal: '普通', important: '重要', urgent: '紧急' };
export const time = (t) =>
  new Date(t).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
export function groupIcon(name) {
  if (/艺术|设计|画|美术|素材/.test(name)) return Palette;
  if (/开发|工程|技术|研发/.test(name)) return Code;
  if (/测试|审|质/.test(name)) return Flask;
  if (/策划|文|内容/.test(name)) return FileText;
  return Buildings;
}
export function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="29" height="29" aria-hidden="true">
      <path fill="#f7c568" d="M1 28 13.5 4h6L7 28Z" />
      <path fill="#e59443" d="M11 28l10.2-19.6L31 28h-6.8l-3.1-6.35L17.8 28Z" />
    </svg>
  );
}
export function Avatar({ m, size = 34 }) {
  const { data } = useDesk();
  return (
    <Portrait
      index={Math.max(
        0,
        data.members.findIndex((x) => x.id === m?.id),
      )}
      size={size}
    />
  );
}
// A dedicated label lets a long selected value ellipsize without moving the dropdown indicator.
export function Select({ children, ...props }) {
  const ref = React.useRef(null);
  React.useLayoutEffect(() => {
    // A rename or a changed count may update the option without a selection event.
    const el = ref.current;
    const label = el.querySelector('selectedcontent');
    const name = el.selectedOptions[0]?.textContent || '';
    if (label && label.textContent !== name) label.textContent = name;
  });
  return (
    <select ref={ref} {...props}>
      {CSS.supports('appearance: base-select') && (
        <button type="button" aria-hidden="true" tabIndex={-1}>
          <selectedcontent />
        </button>
      )}
      {children}
    </select>
  );
}
export function IconButton({ icon: Icon, label, ...props }) {
  return (
    <button type="button" className="icon-btn" title={label} aria-label={label} {...props}>
      <Icon size={17} />
    </button>
  );
}
function MemberActivity({ memberId, value }) {
  // Offset each member's loop without timers or a fresh random value on data refresh.
  const phase = (parseInt(memberId.slice(0, 2), 16) || 0) * -18;
  return (
    <svg
      aria-hidden="true"
      className="member-activity"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      style={{ '--phase': phase + 'ms' }}
    >
      {value === 'working' ? (
        <g className="work-bars">
          <rect x="2" y="2" width="2.6" height="12" rx="1.3" />
          <rect x="6.7" y="2" width="2.6" height="12" rx="1.3" />
          <rect x="11.4" y="2" width="2.6" height="12" rx="1.3" />
        </g>
      ) : (
        <g className="hourglass">
          <path
            d="M3 1.75h10v1.5c0 2.1-2.85 3.55-5 4.75s-5 2.65-5 4.75v1.5h10v-1.5c0-2.1-2.85-3.55-5-4.75S3 5.35 3 3.25Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <path className="sand-top" d="M4.3 3.3h7.4Q11.7 4.65 8 6.7Q4.3 4.65 4.3 3.3Z" />
          <path className="sand-stream" d="M7.5 8h1v5h-1Z" />
          <path className="sand-base" d="M4.3 12.7h7.4Q11.7 11.35 8 9.3Q4.3 11.35 4.3 12.7Z" />
        </g>
      )}
    </svg>
  );
}
export function Status({ value, memberId, task, activity }) {
  const reviewHint = task?.status === 'review'
    ? task.reviewing ? '验收人已开始检查这项任务' : '尚未收到这项任务的验收开始记录'
    : undefined;
  const I = {
    sleeping: Moon,
    waiting: Hourglass,
    idle: CircleDashed,
    blocked: WarningCircle,
    rework: ClockClockwise,
    done: Check,
    review: task?.reviewing ? MagnifyingGlass : Hourglass,
  }[value];
  return (
    <span className={'status s-' + value} title={reviewHint}>
      {memberId && (value === 'working' || value === 'waiting') ? (
        <MemberActivity memberId={memberId} value={value} />
      ) : I ? (
        <I size={13} weight="bold" />
      ) : (
        <i />
      )}
      {task ? taskState(task) : value === 'working' && memberId ? activity?.label || '工作中' : stateNames[value] || value}
    </span>
  );
}
export function Progress({ value }) {
  return (
    <span className="progress">
      <span style={{ width: value + '%' }} />
    </span>
  );
}
export function Empty({ icon: Icon = Stack, title = '暂无记录', text, children }) {
  return (
    <div className="empty">
      <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl art-tile">
        <Icon size={25} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}
export function CopyBtn({ text, label = '复制' }) {
  let { copy } = useDesk();
  return <IconButton icon={Copy} label={label} onClick={() => copy(text)} />;
}
export function Person({ id }) {
  const { byId } = useDesk(),
    m = byId[id];
  return m ? (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar m={m} size={25} />
      <span className="truncate">{m.name}</span>
    </span>
  ) : (
    '你'
  );
}
export function PanelTitle({ children, action }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3>{children}</h3>
      {action}
    </div>
  );
}
const sentences = new Intl.Segmenter('zh-CN', { granularity: 'sentence' });
function latestProgress(p, events) {
  // Events are newest first, including updates that keep the same percentage.
  const prefix = '「' + p.title + '」进度 ' + p.progress + '%';
  const restart = '开始返工「' + p.title + '」';
  const event = events.find((e) => e.packId === p.id && e.memberId === p.assigneeId &&
    (e.text.startsWith(prefix) || (p.revision && e.text.includes(restart))));
  if (!event?.text.startsWith(prefix)) return;
  const body = event.text.slice(prefix.length).replace(/^ · /, '');
  // Split the explicit action before shortening the note. Never infer an action
  // from an arbitrary second sentence or borrow one from an older report.
  const actionLine = /(?:^|\n|(?<=[。！？]))下一步(?: · |[：:])[ \t]*([^\r\n]+)$/u.exec(body);
  const nextAction = actionLine?.[1].trim();
  const note = actionLine ? body.slice(0, actionLine.index).trimEnd() : body;
  // Only strip an automatic transition matching this task's actual phase plan.
  let text = note;
  let fallback = '';
  const phases = p.phases || [];
  const previous = phases[phases.indexOf(p.phase) - 1];
  if (previous) {
    for (const action of ['已进入', '等待启动']) {
      const transition = phaseNames[previous] + '完成，' + action + phaseNames[p.phase];
      if (note !== transition && !note.startsWith(transition + ' · ')) continue;
      // A working task has already passed this checkpoint. Use its start time
      // and leave the pre-start note, including its tooltip, in history only.
      if (action === '等待启动') return { note: phaseNames[previous] + '已完成，' + phaseNames[p.phase] + '已开始。', nextAction };
      text = note.slice(transition.length).replace(/^ · /, '');
      fallback = phaseNames[previous] + '完成，已进入' + phaseNames[p.phase];
      break;
    }
  }
  return { note, preview: shortExcerpt(text, 32, fallback), nextAction, createdAt: event.createdAt };
}

// Show consecutive sentences from the original. Do not rewrite the author's conclusions.
export function shortExcerpt(text, limit, fallback = '') {
  let preview = '';
  let count = 0;
  for (const { segment } of sentences.segment(text)) {
    if (!segment.trim()) continue;
    if (Array.from(preview + segment.trimEnd()).length > limit) break;
    preview += segment;
    if (++count === 2) break;
  }
  if (preview) return preview.trim();
  if (fallback) return fallback;
  const start = Array.from(text).slice(0, limit - 1).join('');
  const clause = start.replace(/[，；][^，；]*$/u, '');
  return (clause.length >= 8 ? clause : start) + '…';
}
function LatestUpdate({ p }) {
  const { data, byId } = useDesk();
  const review = p.reviewing && byId[p.reviewerId]?.activity;
  const working = p.status === 'working';
  const latest = working || resuming(p) ? latestProgress(p, data.events) : undefined;
  const progress = working ? latest : undefined;
  const phaseIndex = working && p.phase ? p.phases.indexOf(p.phase) : -1;
  const nextPhase = phaseIndex >= 0 && phaseNames[p.phases[phaseIndex + 1]];
  const plan = latest?.nextAction || nextPhase;
  let note = '';
  if (p.status === 'blocked' || p.status === 'rework') note = p.feedback;
  if (p.status === 'review') {
    const reviewer = byId[p.reviewerId]?.name || '你';
    note = review ? review.note || '正在检查第 ' + review.revision + ' 版' : '等待' + reviewer + '验收';
  }
  if (progress) note = progress.note;
  else if (resuming(p)) note = phaseText(p) + ' · 已保留进度 ' + p.progress + '%';
  else if (p.status === 'working' && p.progress === 0) note = '任务已开始，等待首次进度更新';
  return (
    <span className="block mt-2 subtle">
      <span className="flex items-baseline gap-2">
        <span className="truncate">{review ? byId[p.reviewerId]?.name : byId[p.assigneeId]?.name}</span>
        <span className="ml-auto shrink-0">
          {review ? '验收更新' : progress?.createdAt ? '进度更新' : '任务更新'} · {time(review?.updatedAt || progress?.createdAt || p.updatedAt)}
        </span>
      </span>
      {note && (
        <span className="line-clamp-2 mt-1.5 leading-relaxed break-words" title={note}>
          {review ? shortExcerpt(note, 32) : progress?.preview || note}
        </span>
      )}
      {plan && (
        <span className="mt-1.5 flex items-baseline gap-2 leading-relaxed">
          <span className="shrink-0 font-medium text-[var(--accent)]">{latest?.nextAction ? '下一步' : '下一阶段'}</span>
          <span className="line-clamp-2 min-w-0 break-words text-[var(--ink)]" title={plan}>{plan}</span>
        </span>
      )}
    </span>
  );
}
export function BoxLink({ p, showUpdate = false }) {
  const { viewTask } = useDesk();
  return (
    <button className="boxlink" onClick={() => viewTask(p.id)}>
      <WorkSheen task={p} />
      <div className="flex items-center gap-2">
        <Package size={16} className="shrink-0" />
        <span className="truncate">{p.title}</span>
        <ArrowRight size={15} className="ml-auto shrink-0" />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Status value={p.status} task={p} />
        <Progress value={p.progress} />
        <span className="mono text-xs">{p.progress}%</span>
      </div>
      {showUpdate && <LatestUpdate p={p} />}
    </button>
  );
}
