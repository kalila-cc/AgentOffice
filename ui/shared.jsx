import { Portrait } from './Art';
import React, { createContext, useContext } from 'react';
import {
  Plus,
  Copy,
  CheckCircle,
  Package,
  ArrowRight,
  ClockClockwise,
  Check,
  WarningCircle,
  Moon,
  Hourglass,
  CircleDashed,
  Folders,
  TreeStructure,
  Tray,
  PlugsConnected,
  GearSix,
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
  settings: ['项目设置', GearSix],
};
export const effortLabel = { medium: '中等', high: '高', xhigh: '极高' };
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
export function Status({ value, member = false }) {
  const I = {
    sleeping: Moon,
    waiting: Hourglass,
    idle: CircleDashed,
    blocked: WarningCircle,
    rework: ClockClockwise,
    done: Check,
    review: Hourglass,
  }[value];
  return (
    <span className={'status s-' + value}>
      {I ? <I size={13} weight="bold" /> : <i />}
      {value === 'working' && member ? '工作中' : stateNames[value] || value}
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
export function Add({ onClick, children, plain = false, disabled = false }) {
  return (
    <button className={plain ? 'btn' : 'btn primary'} disabled={disabled} onClick={onClick}>
      <Plus size={16} weight="bold" />
      {children}
    </button>
  );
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
export function BoxLink({ p }) {
  const { open } = useDesk();
  return (
    <button className="boxlink" onClick={() => open('view', p.id)}>
      <div className="flex items-center gap-2">
        <Package size={16} className="shrink-0" />
        <span className="truncate">{p.title}</span>
        <ArrowRight size={15} className="ml-auto shrink-0" />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Status value={p.status} />
        <Progress value={p.progress} />
        <span className="mono text-xs">{p.progress}%</span>
      </div>
    </button>
  );
}
