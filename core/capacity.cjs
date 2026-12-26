'use strict';
// Resource admission is deliberately independent of model reasoning effort.
// Only starting a new heavy pack needs a slot. No pre-emption or model polling.
const os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { execFile } = require('node:child_process');
const GiB = 2 ** 30;
const heavyIntervalMs = 12000;
let sample,
  observed = null,
  graphics = null,
  lastGPU = 0,
  fetching = false,
  physical = null;
const round = (n) => Math.round(n * 10) / 10;
const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
function readCPU() {
  const cores = os.cpus();
  const total = cores.reduce((a, c) => a + c.times.user + c.times.nice + c.times.sys + c.times.idle, 0);
  const idle = cores.reduce((a, c) => a + c.times.idle, 0),
    now = Date.now();
  if (!sample || now - sample.now > 13000) {
    sample = { idle, total, now };
    observed = null;
  } else if (now - sample.now >= 110 && total > sample.total) {
    const busy = clamp(Math.round(100 * (1 - (idle - sample.idle) / (total - sample.total))), 0, 100);
    observed = observed === null ? busy : Math.max(busy, Math.round(observed * 0.54 + busy * 0.46));
    sample = { idle, total, now };
  }
  return {
    cpuPct: observed,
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
function probeGPU() {
  if (process.platform !== 'win32' || fetching || Date.now() - lastGPU < 6500) return;
  const tool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
  lastGPU = Date.now();
  if (!fs.existsSync(tool)) return;
  fetching = true;
  execFile(
    tool,
    ['--query-gpu=name,memory.total,memory.free,utilization.gpu', '--format=csv,noheader,nounits'],
    { windowsHide: true, timeout: 3500 },
    (error, data) => {
      fetching = false;
      if (error) return;
      const [name, total, free, busy] = data
        .trim()
        .split('\n')[0]
        .split(',')
        .map((x) => x.trim());
      if (name && +total > 0 && Number.isFinite(+free) && Number.isFinite(+busy))
        graphics = { name, total: round(+total / 1024), free: round(+free / 1024), busy: +busy, at: Date.now() };
    },
  );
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
  cpuName = '',
  gpu = null,
  now = Date.now(),
}) {
  const reserve = clamp(totalGB * 0.16, 2, 8);
  const machine = clamp(
    Math.min(Math.floor(threads / 3), Math.floor((cores || threads) * 0.75), Math.floor((totalGB - reserve) / 4)),
    1,
    16,
  );
  const ceiling = maxHeavy > 0 ? Math.min(maxHeavy, machine) : machine;
  const remaining = activeHeavy > 0 && lastHeavyAt > 0 ? lastHeavyAt + heavyIntervalMs - now : 0;
  const freeSlots = Math.floor((freeGB - reserve) / Math.min(3.5, Math.max(1, totalGB * 0.15)));
  let slots = Math.max(0, Math.min(ceiling - activeHeavy, freeSlots)),
    reason = '',
    cooldownMs = 0;
  if (activeHeavy >= ceiling) {
    reason = '高负载任务已达上限';
  } else if (slots < 1) {
    slots = 0;
    reason = '可用内存不足，正在等待释放';
  } else if (cpuPct >= 84) {
    slots = 0;
    reason = 'CPU 繁忙，等待负载下降';
  } else if (gpu && (gpu.busy >= 92 || gpu.free < Math.max(0.8, gpu.total * 0.1))) {
    slots = 0;
    reason = '显卡繁忙或可用显存不足';
  } else if (remaining > 0) {
    slots = 0;
    if (remaining <= heavyIntervalMs) cooldownMs = remaining;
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
    maxHeavy: activeHeavy + slots,
    available: slots,
    mode: maxHeavy ? 'manual' : 'auto',
    manual: maxHeavy,
    ceiling,
    machine,
    reason,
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
function capacity(input) {
  let cpu = readCPU();
  // A short-lived CLI process has no background sampler. Measure once locally.
  if (cpu.cpuPct === null && !process.versions.electron) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 125);
    cpu = readCPU();
  }
  return decide({
    ...input,
    ...cpu,
    cores: physical,
    freeGB: os.freemem() / GiB,
    totalGB: os.totalmem() / GiB,
    gpu: graphics && Date.now() - graphics.at < 17000 ? graphics : null,
  });
}
readCPU();
module.exports = { capacity, decide, detectHardware, probeGPU, readCPU };
