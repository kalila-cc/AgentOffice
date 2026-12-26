const test = require('node:test'),
  assert = require('node:assert/strict');
const { decide } = require('../core/capacity.cjs');
const base = { threads: 12, cores: 6, totalGB: 31.6, freeGB: 20.3, cpuPct: 13, now: 24000 };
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
