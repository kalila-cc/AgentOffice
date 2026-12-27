import React, { useEffect, useState } from 'react';
import { ArrowUpRight, ClockClockwise } from '@phosphor-icons/react';
import { CopyBtn, Empty, Select, useDesk, phaseNames } from './shared';

const labels = { rejected: '已拒绝', started: '已启动', deferred: '暂缓记录', interrupted: '复核中断' };
const timestamp = (at) => new Date(at).toLocaleString('zh-CN', { hour12: false });
const percent = (n) => (n == null ? '未采集' : n + '%');
function elapsed(ms) {
  if (ms < 1000) return '不足 1 秒';
  const sec = Math.floor(ms / 1000);
  return (sec >= 60 ? Math.floor(sec / 60) + ' 分 ' : '') + (sec % 60) + ' 秒';
}
function Trigger({ check }) {
  const { gate, reason, limits: l } = check;
  if (gate === 'cpu' && l.thresholds)
    return (
      <>
        CPU 达到 {l.cpuPct}%，触发 {l.thresholds.cpuPct}% 的限制
      </>
    );
  if (gate === 'memory' && l.thresholds)
    return <>内存不足，至少需要 {l.thresholds.minFreeGB.toFixed(2)} GB 可用内存</>;
  if (gate === 'vram' && l.thresholds) return <>可用显存不足 {l.thresholds.minGpuGB} GB</>;
  if (gate === 'gpu' && l.thresholds)
    return (
      <>
        GPU 达到 {l.gpu.busy}%，触发 {l.thresholds.gpuPct}% 的限制
      </>
    );
  if (gate === 'cooldown' && l.cooldownMs) return <>仍在观察负载，剩余 {Math.ceil(l.cooldownMs / 1000)} 秒</>;
  return reason || '启动检查已通过';
}
function CheckDetails({ check }) {
  const { limits: l } = check;
  const cpu = l?.cpuWindow;
  return (
    <div className="heavy-check">
      <p>
        <time>{timestamp(check.at)}</time> · <Trigger check={check} />
      </p>
      <div className="heavy-metrics">
        <p>
          项目已占名额　{check.projectActive} / {check.projectMax} 人
        </p>
        {l ? (
          <p>
            全机高负载　{l.activeHeavy} / {l.ceiling ?? l.maxHeavy} 项，可新增{' '}
            {l.available ?? Math.max(0, l.maxHeavy - l.activeHeavy)} 项
          </p>
        ) : (
          <p>项目人数已满，未检查硬件</p>
        )}
        {l && (
          <>
            <p>
              CPU 判定值 {percent(l.cpuPct)}
              {cpu && (
                <>
                  ，原始值 {percent(cpu.rawCpuPct)}，采样时长 {cpu.sampleMs} 毫秒
                </>
              )}
            </p>
            {l.freeGB != null && (
              <p>
                可用内存　{l.freeGB} / {l.totalGB} GB
              </p>
            )}
            {l.window?.count >= 3 && (
              <p>
                近 {Math.round(l.window.spanMs / 1000)} 秒 CPU 平均 {percent(l.window.average)}， 峰值{' '}
                {percent(l.window.peakCpuPct)}，最低可用内存 {l.window.minFreeGB} GB
              </p>
            )}
            {l.workers && (
              <p>
                整机并行　{l.workers.active} / {l.workers.max} 人，启动观察间隔{' '}
                {l.thresholds.heavyIntervalMs / 1000} 秒
              </p>
            )}
            <p>
              {l.gpu ? (
                <>
                  GPU {percent(l.gpu.busy)}　可用显存 {l.gpu.free} / {l.gpu.total} GB
                </>
              ) : (
                '未采集显卡数据'
              )}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
function Entry({ item }) {
  const { viewTask } = useDesk();
  const { title, member, outcome, checks, running, samples, nextStartedAt, untilStartMs } = item;
  const last = checks.at(-1);
  return (
    <article className="heavy-entry">
      <header>
        <strong data-outcome={outcome}>{labels[outcome]}</strong>
        <h3>{title}</h3>
        <time className="subtle">{timestamp(last.at)}</time>
        <CopyBtn text={JSON.stringify(item, null, 2)} label="复制诊断记录" />
      </header>
      <p className="heavy-result">
        {member} · {item.phase && phaseNames[item.phase] + ' · '}{outcome === 'interrupted' ? '重试时校验未通过' : <Trigger check={last} />}
        {checks.length > 1 && <> · 自动重试 {checks.length - 1} 次</>}
      </p>
      {nextStartedAt && (
        <p className="heavy-next">
          该任务于 {timestamp(nextStartedAt)} 获准启动，距申请被拒 {elapsed(untilStartMs)}
        </p>
      )}
      {!!samples.length && (
        <div className="heavy-series">
          <span>拒绝后 CPU 复测 · 每秒一次</span>
          {samples.map((s, i) => (
            <span key={i} title={timestamp(s.at) + ' · 可用内存 ' + s.freeGB + ' GB'}>
              {percent(s.rawCpuPct)}
              <i
                style={{
                  '--value': (s.rawCpuPct ?? 0) + '%',
                  '--fill': s.rawCpuPct >= last.limits.thresholds?.cpuPct ? 'var(--red)' : 'var(--blue)',
                }}
              />
            </span>
          ))}
        </div>
      )}
      <div className="heavy-links">
        <details>
          <summary>检查详情 · {checks.length} 次</summary>
          {checks.map((c, i) => (
            <CheckDetails key={i} check={c} />
          ))}
          {!!running?.length && (
            <p className="subtle mt-2">
              当时本项目运行的高负载任务 · {running.map((p) => p.title).join('、')}
            </p>
          )}
        </details>
        <button className="textbtn" onClick={() => viewTask(item.packId)}>
          查看任务
          <ArrowUpRight />
        </button>
      </div>
    </article>
  );
}
const limit = 10;
export default function HeavyLog({ tabs }) {
  const { data } = useDesk();
  const [onlyRejected, filter] = useState(true),
    [packId, choose] = useState(''),
    [offset, page] = useState(0);
  const [result, show] = useState(null),
    [error, warn] = useState('');
  useEffect(() => {
    let live = true;
    const params = { projectId: data.project.id, onlyRejected, limit, offset, ...(packId && { packId }) };
    window.office
      .call('heavyLog', { demo: data.demo, params })
      .then((r) => {
        if (!live) return;
        warn('');
        if (!r.items.length && offset) page(0);
        else show(r);
      })
      .catch((e) => {
        if (live) warn(e.message);
      });
    return () => {
      live = false;
    };
  }, [data, onlyRejected, packId, offset]);
  const { counts = {}, items = [], total = 0 } = result || {};
  return (
    <>
      <div className="toolbar">
        {tabs}
        <div className="flex items-center gap-4">
          <label className="checkline">
            <input
              type="checkbox"
              checked={onlyRejected}
              onChange={(e) => {
                filter(e.target.checked);
                page(0);
              }}
            />
            只看被拒
          </label>
          <Select
            aria-label="按任务筛选启动记录"
            className="select max-w-[250px]"
            value={packId}
            onChange={(e) => {
              choose(e.target.value);
              page(0);
            }}
          >
            <option value="">全部任务</option>
            {data.packs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p>正在读取启动记录…</p>
      ) : (
        <>
          <p className="text-muted text-[13px] mb-4">
            已拒绝 {counts.rejected || 0} 次　已启动 {counts.started || 0} 次
            {!!(counts.deferred || counts.interrupted) && (
              <>　未获最终判定 {(counts.deferred || 0) + (counts.interrupted || 0)} 次</>
            )}
            <span className="ml-4">同一次申请的自动重试合并显示。</span>
          </p>
          {items.map((item) => (
            <Entry key={item.requestId} item={item} />
          ))}
          {!items.length && (
            <Empty
              icon={ClockClockwise}
              title={onlyRejected ? '暂无被拒的高负载申请' : '暂无高负载任务启动记录'}
              text="仅统计启用记录后提交的高负载任务启动申请。"
            />
          )}
          {total > limit && (
            <div className="flex gap-4 items-center justify-center mt-5">
              <button className="btn" disabled={!offset} onClick={() => page(offset - limit)}>
                上一页
              </button>
              <span className="subtle">
                {offset / limit + 1} / {Math.ceil(total / limit)}
              </span>
              <button className="btn" disabled={offset + limit >= total} onClick={() => page(offset + limit)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
