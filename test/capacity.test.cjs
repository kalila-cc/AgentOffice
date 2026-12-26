const test = require('node:test'),
  assert = require('node:assert/strict');
const { decide, windowStats } = require('../core/capacity.cjs');
const base = { threads: 12, cores: 6, totalGB: 31.6, freeGB: 20.3, cpuPct: 13, now: 24000 };
function sampled(cpus, params = {}) {
  const samples = cpus.map((rawCpuPct, i) => {
    const at = base.now - (cpus.length - 1 - i) * 2000;
    return { at, freeGB: 16.5, cpuWindow: { rawCpuPct, at } };
  });
  const window = windowStats(samples, base.now);
  return decide({ ...base, freeGB: 16.5, cpuPct: window.cpuPct, window, ...params });
}
test('持续低负载逐级放宽两类上限，缩短启动观察期，手动上限始终有效', () => {
  for (const [n, max, ceiling, interval] of [
    [1, 4, 4, 12000],
    [3, 6, 5, 6000],
    [5, 8, 6, 3000],
  ]) {
    const s = sampled(Array(n).fill(20), { active: 4, activeHeavy: 2, lastHeavyAt: 23000 });
    assert.equal(s.workers.max, max);
    assert.equal(s.ceiling, ceiling);
    assert.equal(s.cooldownMs, interval - 1000);
  }
  assert.equal(sampled([20, 20, 20, 20, 20], { maxHeavy: 2 }).ceiling, 2);
  assert.equal(sampled([20, 20, 20, 20, 20], { threads: 4, cores: 2 }).ceiling, 2);
});
test('动态并行忽略短时波动，持续高压、极值和内存不足立即停止新增，保留在途任务', () => {
  const busy = { active: 5, activeHeavy: 3 };
  const stable = [10, 12, 11, 13, 15];
  assert.equal(sampled([...stable, 91], busy).workers.max, 8);
  for (const s of [
    sampled([...stable, 91, 88], busy),
    sampled([...stable, 99], busy),
    sampled(stable, { ...busy, freeGB: 3 }),
  ]) {
    assert.equal(s.workers.available, 0);
    assert.equal(s.workers.max, 5);
    assert.equal(s.maxHeavy, 3);
  }
  const gpu = sampled(stable, { ...busy, gpu: { busy: 96, free: 3, total: 8 } });
  assert.equal(gpu.gate, 'gpu');
  assert.ok(gpu.workers.available > 0);
});
test('动态并行丢弃旧样本和回拨后的数据，重复读取不能撑大窗口', () => {
  const point = (at) => ({ at, freeGB: 18, cpuWindow: { at, rawCpuPct: 5 } });
  const a = [point(2000), point(4000), point(6000)];
  assert.equal(windowStats(a, 12000).count, 0);
  assert.equal(windowStats(a, 5000).count, 0);
  assert.equal(windowStats([...a, point(6000), point(6000)], 6100).count, 3);
  assert.equal(windowStats([...a, point(20000)], 21000).count, 1);
});
test('资源拒绝的日志分类对应触发条件，边界保持原判定', () => {
  for (const [state, gate] of [
    [{ cpuPct: 83 }, null],
    [{ cpuPct: 84 }, 'cpu'],
    [{ activeHeavy: 4 }, 'heavy_limit'],
    [{ freeGB: 2 }, 'memory'],
    [{ gpu: { busy: 92, free: 7, total: 8 } }, 'gpu'],
    [{ gpu: { busy: 10, free: 0.5, total: 8 } }, 'vram'],
    [{ activeHeavy: 1, lastHeavyAt: 22000 }, 'cooldown'],
  ]) {
    const result = decide({ ...base, ...state });
    assert.equal(result.gate, gate);
    assert.equal(result.available === 0, gate !== null);
  }
});
test('只有观察期给出确定的剩余时间，资源不足和时钟回拨时不延迟启动任务', () => {
  const run = (args) => decide({ ...base, activeHeavy: 1, lastHeavyAt: 15000, ...args });
  assert.equal(run().cooldownMs, 3000);
  assert.equal(run({ now: 26999 }).cooldownMs, 1);
  assert.equal(run({ now: 27000 }).available, 3);
  for (const args of [
    { now: 27000 },
    { now: 12000 },
    { cpuPct: 90 },
    { maxHeavy: 1 },
    { freeGB: 2 },
    { gpu: { busy: 98 } },
  ]) {
    assert.equal(run(args).cooldownMs, undefined);
  }
});
test('自适应重活名额，机器空闲时释放多名额，人工上限只会收紧策略', () => {
  assert.equal(decide(base).available, 4);
  assert.equal(decide({ ...base, maxHeavy: 2 }).available, 2);
  assert.equal(decide({ ...base, cpuPct: 72 }).available, 1);
  assert.equal(decide({ ...base, threads: 4, cores: 4 }).available, 1);
});
test('资源不足时停止新增，不打断在跑工作，释放后逐项放行', () => {
  for (const state of [
    { cpuPct: 95 },
    { freeGB: 4.5 },
    { gpu: { busy: 93, total: 8, free: 6 } },
    { gpu: { busy: 32, total: 8, free: 0.3 } },
    { lastHeavyAt: 21000 },
  ]) {
    const result = decide({ ...base, ...state, activeHeavy: 2 });
    assert.equal(result.maxHeavy, 2);
    assert.ok(result.reason);
  }
  assert.equal(decide({ ...base, lastHeavyAt: 8000, activeHeavy: 2 }).available, 2);
});
