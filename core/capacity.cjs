'use strict';
// Resource admission is deliberately independent of model reasoning effort.
// Only starting a new heavy pack needs a slot. No pre-emption or model polling.
const os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const GiB = 2 ** 30;
const heavyIntervalMs = 12000;
const cpuLimit = 84;
const gpuLimit = 92;
let sample,
  observed = null,
  cpuWindow = null,
  graphics = null,
  lastGPU = 0,
  fetching = false,
  physical = null;
const round = (n) => Math.round(n * 10) / 10;
const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
function counters() {
  const cores = os.cpus();
  const total = cores.reduce((a, c) => a + c.times.user + c.times.nice + c.times.sys + c.times.idle, 0);
  const idle = cores.reduce((a, c) => a + c.times.idle, 0),
    now = Date.now();
  return { cores, idle, total, now };
}
function usage(previous, idle, total) {
  return clamp(Math.round(100 * (1 - (idle - previous.idle) / (total - previous.total))), 0, 100);
}
// Independent counters for short post-denial observations. They must never
// advance the scheduler's CPU window or feed back into a later decision.
function observePressure() {
  let previous = counters();
  return () => {
    const { idle, total, now } = counters();
    const rawCpuPct = total > previous.total ? usage(previous, idle, total) : null;
    const sampleMs = now - previous.now;
    previous = { idle, total, now };
    return { at: new Date(now).toISOString(), sampleMs, rawCpuPct, freeGB: round(os.freemem() / GiB) };
  };
}
function readCPU() {
  const { cores, idle, total, now } = counters();
  if (!sample || now - sample.now > 13000) {
    sample = { idle, total, now };
    observed = null;
    cpuWindow = null;
  } else if (now - sample.now >= 110 && total > sample.total) {
    const busy = usage(sample, idle, total);
    cpuWindow = { rawCpuPct: busy, sampleMs: now - sample.now, at: now };
    observed = observed === null ? busy : Math.max(busy, Math.round(observed * 0.54 + busy * 0.46));
    sample = { idle, total, now };
  }
  return {
    cpuPct: observed,
    cpuWindow,
    cpuName: cores[0]?.model?.trim() || '',
    threads: Math.min(os.availableParallelism(), cores.length || 1),
  };
}
function detectHardware() {
  if (process.platform !== 'win32') return;
  // One optional Windows inventory read in the desktop process. Other hosts use logical cores.
  const win = process.env.SystemRoot || 'C:\\Windows';
  const shell = path.join(win, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFile(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum',
    ],
    { windowsHide: true, timeout: 6500 },
    (e, res) => {
      if (!e && Number.isInteger(+res) && +res > 0) physical = +res;
    },
  );
}
const gpuArgs = [
  '--query-gpu=name,memory.total,memory.free,utilization.gpu',
  '--format=csv,noheader,nounits',
];
function parseGPU(data) {
  const [name, total, free, busy] = data
    .trim()
    .split('\n')[0]
    .split(',')
    .map((x) => x.trim());
  if (name && +total > 0 && free && busy && +free >= 0 && +free <= +total && +busy >= 0 && +busy <= 100)
    graphics = { name, total: round(+total / 1024), free: round(+free / 1024), busy: +busy, at: Date.now() };
}
function probeGPU(immediate = false) {
  if (process.platform !== 'win32' || fetching || Date.now() - lastGPU < 6500) return;
  const tool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
  lastGPU = Date.now();
  if (!fs.existsSync(tool)) return;
  fetching = true;
  const opts = { windowsHide: true, timeout: 1400, encoding: 'utf8' };
  if (immediate) {
    try {
      parseGPU(execFileSync(tool, gpuArgs, opts));
    } catch {
      // An absent driver or a slow probe must not prevent CPU/memory admission.
    } finally {
      fetching = false;
    }
    return;
  }
  execFile(tool, gpuArgs, opts, (error, data) => {
    fetching = false;
    if (!error) parseGPU(data);
  });
}

// Only the cold path waits, before the Store takes a transaction lock.
function point(cold = false) {
  if (!process.versions.electron) probeGPU(cold);
  let cpu = readCPU();
  if (cold && cpu.cpuPct === null && !process.versions.electron) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 125);
    cpu = readCPU();
  }
  // Don't reject the first start based on a brief process-launch spike.
  if (
    cold &&
    !process.versions.electron &&
    cpu.cpuWindow?.sampleMs < 1000 &&
    cpu.cpuWindow.rawCpuPct >= cpuLimit
  ) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 240);
    cpu = readCPU();
  }
  const now = Date.now();
  return {
    at: now,
    cpuWindow: cpu.cpuWindow,
    freeGB: round(os.freemem() / GiB),
    gpu: graphics && now - graphics.at < 16000 ? graphics : null,
  };
}

// A short, contiguous window damps one-off spikes. Two high samples or a
// critical reading take effect immediately. Never average away memory pressure.
function windowStats(samples, now) {
  const recent = [];
  let last = now;
  for (const item of samples.slice(-6).reverse()) {
    if (item.at > last || last - item.at > 5000 || now - item.at > 14000) break;
    if (
      item.cpuWindow?.rawCpuPct == null ||
      item.cpuWindow.at > item.at ||
      item.at - item.cpuWindow.at > 1000
    )
      break;
    if (recent.length && last - item.at < 1000) continue;
    recent.push(item);
    last = item.at;
  }
  const cpus = recent.map((p) => p.cpuWindow.rawCpuPct);
  const count = cpus.length;
  const average = count ? Math.round(cpus.reduce((a, b) => a + b, 0) / count) : null;
  const sustained = count < 3 ? cpus[0] : cpus.toSorted((a, b) => b - a)[1];
  const critical = cpus[0] >= 96 || (cpus[0] >= cpuLimit && cpus[1] >= cpuLimit);
  const cpuPct = count < 3 || critical ? (cpus[0] ?? null) : Math.max(average, Math.min(cpus[0], cpus[1]));
  const gpu = recent.find((p) => p.gpu && now >= p.gpu.at && now - p.gpu.at < 16000)?.gpu || null;
  return {
    count,
    average,
    cpuPct,
    gpu,
    sustained,
    spanMs: count ? recent[0].at - last : 0,
    minFreeGB: count ? Math.min(...recent.map((p) => p.freeGB)) : null,
    peakCpuPct: count ? Math.max(...cpus) : null,
  };
}
function decide({
  activeHeavy = 0,
  maxHeavy = 0,
  lastHeavyAt = 0,
  threads,
  cores = null,
  totalGB,
  freeGB,
  cpuPct = null,
  cpuWindow = null,
  cpuName = '',
  gpu = null,
  window = null,
  active = activeHeavy,
  now = Date.now(),
}) {
  const reserve = clamp(totalGB * 0.16, 2, 8);
  const baseline = clamp(
    Math.min(
      Math.floor(threads / 3),
      Math.floor((cores || threads) * 0.75),
      Math.floor((totalGB - reserve) / 4),
    ),
    1,
    16,
  );
  const slotGB = Math.min(3.5, Math.max(1, totalGB * 0.15));
  const freeSlots = Math.floor((freeGB - reserve) / slotGB);
  const minGpuGB = gpu ? Math.max(0.8, gpu.total * 0.1) : null;
  const steady =
    window?.count >= 3 &&
    window.spanMs >= 3500 &&
    window.sustained < 70 &&
    cpuPct < 48 &&
    window.minFreeGB >= reserve + slotGB * 2 &&
    freeSlots >= 2;
  const light =
    steady &&
    window.count >= 5 &&
    window.spanMs >= 7500 &&
    window.sustained < 50 &&
    cpuPct < 32 &&
    window.minFreeGB >= reserve + slotGB * 3;
  const boost = light ? 2 : steady ? 1 : 0;
  const gpuRoom = !gpu || (gpu.busy < 60 && gpu.free >= Math.max(2, minGpuGB * 2));
  const heavyBoost = gpuRoom ? boost : 0;
  const machine = Math.max(
    baseline,
    Math.min(16, baseline + heavyBoost, Math.floor(threads / 2), Math.floor((totalGB - reserve) / 4)),
  );
  const ceiling = maxHeavy > 0 ? Math.min(maxHeavy, machine) : machine;
  const interval = heavyBoost === 2 ? 3000 : heavyBoost === 1 ? 6000 : heavyIntervalMs;
  const remaining = activeHeavy > 0 && lastHeavyAt > 0 ? lastHeavyAt + interval - now : 0;

  // A machine-wide budget also covers ordinary work across projects. Count
  // running workers again under BEGIN IMMEDIATE, never reserve on a status read.
  const machineWorkers = clamp(
    Math.min(Math.floor((threads * 2) / 3), Math.floor((totalGB - reserve) / 2)),
    1,
    32,
  );
  const target = Math.min(machineWorkers, Math.max(2, baseline + 2 * boost));
  const busy = cpuPct >= cpuLimit || freeGB < reserve + Math.min(1.5, slotGB);
  const normalSlots = busy
    ? 0
    : Math.min(
        Math.max(0, target - active),
        Math.max(0, Math.floor((freeGB - reserve) / Math.min(1.5, slotGB))),
        cpuPct == null || cpuPct >= 70 ? 1 : cpuPct >= 55 ? 2 : target,
      );
  const workers = {
    active,
    max: active + normalSlots,
    available: normalSlots,
    target,
    reason:
      normalSlots > 0
        ? ''
        : cpuPct >= cpuLimit
          ? 'CPU 繁忙，等待负载下降'
          : busy
            ? '可用内存不足，等待释放'
            : '已达到整机当前并行上限',
  };
  let gate = null;
  let slots = Math.max(0, Math.min(ceiling - activeHeavy, freeSlots)),
    reason = '',
    cooldownMs = 0;
  if (activeHeavy >= ceiling) {
    gate = 'heavy_limit';
    reason = '高负载任务已达上限';
  } else if (slots < 1) {
    gate = 'memory';
    slots = 0;
    reason = '可用内存不足，正在等待释放';
  } else if (cpuPct >= cpuLimit) {
    gate = 'cpu';
    slots = 0;
    reason = 'CPU 繁忙，等待负载下降';
  } else if (gpu && (gpu.busy >= gpuLimit || gpu.free < minGpuGB)) {
    gate = gpu.busy >= gpuLimit ? 'gpu' : 'vram';
    slots = 0;
    reason = '显卡繁忙或可用显存不足';
  } else if (remaining > 0) {
    gate = 'cooldown';
    slots = 0;
    if (remaining <= interval) cooldownMs = remaining;
    reason = '上一项高负载任务刚启动，正在观察电脑负载';
  } else if (cpuPct === null) {
    slots = Math.min(slots, 1);
    reason = '正在检测 CPU 负载';
  } else {
    const cpuSlots = Math.max(1, Math.floor(((88 - cpuPct) * threads) / 220));
    slots = Math.min(slots, cpuSlots);
    if (gpu && (gpu.busy > 65 || gpu.free < 2)) slots = Math.min(1, slots);
    if (slots < ceiling - activeHeavy) reason = '系统已根据当前负载调低可同时运行的任务数';
  }
  return {
    activeHeavy,
    workers,
    window: window && {
      count: window.count,
      spanMs: window.spanMs,
      average: window.average,
      peakCpuPct: window.peakCpuPct,
      minFreeGB: window.minFreeGB,
    },
    maxHeavy: activeHeavy + slots,
    available: slots,
    mode: maxHeavy ? 'manual' : 'auto',
    manual: maxHeavy,
    ceiling,
    machine,
    reason,
    gate,
    cpuWindow,
    thresholds: {
      cpuPct: cpuLimit,
      minFreeGB: reserve + slotGB,
      gpuPct: gpuLimit,
      minGpuGB,
      heavyIntervalMs: interval,
    },
    lastHeavyAt: lastHeavyAt || null,
    // Only the observation window has a known end. Never auto-retry resource pressure.
    ...(cooldownMs ? { cooldownMs } : {}),
    threads,
    cores,
    cpuName,
    totalGB: round(totalGB),
    freeGB: round(freeGB),
    cpuPct,
    gpu,
  };
}
function capacity(input, samples = []) {
  const now = Date.now();
  const cpu = readCPU();
  const window = windowStats(samples, now);
  const latest = samples.at(-1);
  const fallback = graphics && now - graphics.at < 16000 ? graphics : null;
  return decide({
    ...input,
    ...cpu,
    window,
    cpuPct: window.cpuPct ?? cpu.cpuPct,
    cpuWindow: window.count ? latest.cpuWindow : cpu.cpuWindow,
    cores: physical,
    freeGB: os.freemem() / GiB,
    totalGB: os.totalmem() / GiB,
    gpu: (fallback?.at ?? 0) > (window.gpu?.at ?? 0) ? fallback : window.gpu,
  });
}
readCPU();
module.exports = { capacity, decide, detectHardware, probeGPU, readCPU, observePressure, point, windowStats };
