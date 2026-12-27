import React, { useEffect, useState } from 'react';
import { TerminalWindow, PauseCircle, Question, ClockCountdown } from '@phosphor-icons/react';
import { useDesk, time, PanelTitle } from './shared';

const empty = {};
// The viewer observes turns independently of the MCP snapshot and the scheduler.
export function useSessionStates(data, page) {
  const [snapshot, setSnapshot] = useState(null);
  const visible = data && !data.demo && page === 'org';
  const projectId = visible && data.project.id;
  const bindings = visible && data.members.map((m) => m.sessionId).filter(Boolean).join(',');
  useEffect(() => {
    if (!bindings) {
      setSnapshot(null);
      return;
    }
    let closed = false, busy = false, timer;
    async function refresh() {
      clearTimeout(timer);
      if (closed) return;
      if (document.hidden) {
        setSnapshot(null);
        return;
      }
      if (busy) return;
      busy = true;
      const states = await window.office.call('sessionStates', { projectId }).catch(() => empty);
      busy = false;
      if (closed || document.hidden) return;
      const key = JSON.stringify(states);
      setSnapshot((old) => old?.projectId === projectId && old.bindings === bindings && old.key === key
        ? old : { projectId, bindings, key, states });
      // Finish an interrupted scan immediately, then return to the normal poll.
      const scanning = Object.values(states).some((s) => s.scanning);
      timer = setTimeout(refresh, scanning ? 0 : 2000);
    }
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [projectId, bindings]);
  return projectId && snapshot?.projectId === projectId && snapshot.bindings === bindings ? snapshot.states : empty;
}

const labels = {
  running: '运行中', ended: '上轮结束', interrupted: '已中断',
  recent: '近期活跃', stale: '信号过期', unknown: '状态未知', unbound: '未绑定',
};
const help = {
  running: '已记录本轮开始，尚未收到结束信号。工作进度由成员另行同步。',
  ended: '本轮已结束，任务进度以成员提交的记录为准。',
  interrupted: '上轮会话中断，任务状态保持不变。',
  recent: '最近有活动，暂时无法确认本轮是否仍在运行。',
  stale: '超过 5 分钟没有新活动，暂时无法确认会话状态。',
  unknown: '未找到可用的本机会话记录，请核对会话 ID 和 Codex 数据目录。',
  unbound: '该成员尚未绑定 Codex 会话。',
};

function signal(sessions, m) {
  if (!m.sessionId) return { state: 'unbound' };
  const id = m.sessionId.toLowerCase();
  return Object.hasOwn(sessions, id) ? sessions[id] : { state: 'unknown' };
}

// A task or activity can remain open between turns. Never feed the displayed
// state back into task progress, capacity accounting or dispatch decisions.
export function memberWorkStatus(member, sessions) {
  if (signal(sessions, member).state === 'running') return 'working';
  return member.status === 'working' ? 'waiting' : member.status;
}

function Badge({ state, at, compact }) {
  const Icon = { interrupted: PauseCircle, unknown: Question, stale: ClockCountdown }[state] || TerminalWindow;
  const label = 'Codex 会话 · ' + labels[state];
  return (
    <span className="session-badge" data-session={state} aria-label={label}
      title={label + (at ? ' · ' + time(at) : '') + '\n' + help[state]}>
      <Icon size={14} weight="bold" aria-hidden="true" />
      {compact && (state === 'running' || state === 'interrupted') && '会话'}{labels[state]}
    </span>
  );
}

export function SessionSignal({ member, compact = false }) {
  const { sessions } = useDesk();
  return <Badge {...signal(sessions, member)} compact={compact} />;
}

export function SessionEffort({ member }) {
  const { sessions } = useDesk();
  const { state, reasoningEffort } = signal(sessions, member);
  if (state === 'unbound') return <span className="text-muted" title="尚未绑定 Codex 会话">—</span>;
  if (!reasoningEffort) return <span className="text-muted" title="未读到此会话的推理强度">未知</span>;
  return <span className="mono" title="当前 Codex 会话的推理强度">{reasoningEffort}</span>;
}

export function SessionDetail({ member }) {
  const { sessions } = useDesk();
  const { state, at } = signal(sessions, member);
  return (
    <div className="session-detail">
      <div className="flex items-center justify-between gap-2">
        <span>Codex 会话</span>
        <Badge state={state} at={at} />
      </div>
      {at && <p className="subtle mt-1">最近事件　<time dateTime={new Date(at).toISOString()}>{time(at)}</time></p>}
      <p className="subtle mt-1">
        {state === 'ended' && member.status === 'working'
          ? '本轮已结束，未完成的工作保留原进度。'
          : help[state]}
      </p>
    </div>
  );
}

export function SessionSummary() {
  const { data, sessions } = useDesk();
  const bound = data.members.filter((m) => m.sessionId);
  const counts = new Map();
  for (const m of bound) {
    const { state } = signal(sessions, m);
    counts.set(state, (counts.get(state) || 0) + 1);
  }
  return (
    <div className="detailpart session-summary">
      <PanelTitle action={<span className="subtle">已绑定 {bound.length} / {data.members.length}</span>}>Codex 会话</PanelTitle>
      {bound.length ? (
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
          {Object.keys(labels).filter((key) => key === 'running' || counts.has(key)).map((key) => (
            <div key={key} className="flex items-center justify-between">
              <Badge state={key} /><b className="font-medium">{counts.get(key) || 0}</b>
            </div>
          ))}
        </div>
      ) : <p className="subtle">项目成员尚未绑定会话。</p>}
    </div>
  );
}
