'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const isThreadId = (value) =>
  typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);

// Resolve a native binary before changing cwd. Never run a project's codex.cmd
// or expand a user-provided prompt through a shell.
function locateCodex() {
  const windows = process.platform === 'win32';
  const candidates = (process.env.PATH || '')
    .split(path.delimiter)
    .map((s) => s.replace(/^"|"$/g, ''))
    .filter((s) => path.isAbsolute(s))
    .map((dir) => path.join(dir, windows ? 'codex.exe' : 'codex'));
  if (windows && process.env.APPDATA) {
    const vendor = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const root = path.join(process.env.APPDATA, 'npm/node_modules/@openai/codex');
    const pkg = '@openai/codex-win32-' + process.arch;
    for (const base of [path.join(root, 'node_modules', pkg), path.resolve(root, '..', '..', pkg), root]) {
      candidates.push(path.join(base, 'vendor', vendor + '-pc-windows-msvc', 'codex/codex.exe'));
    }
  }
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return fs.realpathSync.native(file);
    } catch {
      /* keep searching absolute PATH entries */
    }
  }
  throw new Error('未找到 Codex 命令行工具（CLI）。请先安装并登录，确认在终端输入 codex 可以启动。');
}

function buildArgs({ cwd, effort, threadId }) {
  if (!['medium', 'high', 'xhigh'].includes(effort)) throw new Error('不支持该推理强度，请在成员资料中重新选择。');
  if (threadId && !isThreadId(threadId)) throw new Error('应用启动的 Codex 会话 ID 无效。');
  const args = [
    'exec',
    '--json',
    '--cd',
    cwd,
    '--sandbox',
    'workspace-write',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--output-schema',
    path.join(__dirname, 'result.schema.json'),
    '-c',
    'model_reasoning_effort="' + effort + '"',
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-c',
    'sandbox_workspace_write.writable_roots=[]',
    '-c',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    '-c',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c',
    'web_search="disabled"',
    '-c',
    'features.multi_agent=false',
  ];
  if (threadId) args.push('resume', threadId);
  args.push('-');
  return args;
}

// Only return actionable diagnostics. Child stderr, tool output and the full
// execution transcript can contain private material and are never persisted.
function failure(text, code) {
  if (/unauthori[sz]ed|not logged in|log[ -]?in|401\b|authentication|api.?key/i.test(text))
    return 'Codex 登录不可用，请在终端运行 codex login 后重试。';
  if (/model_reasoning_effort|reasoning effort|unsupported.*model/i.test(text))
    return '当前模型不支持所选推理强度。请在「成员详情」中点「编辑」，选择其他强度。';
  if (/sandbox|permission denied|access denied/i.test(text))
    return 'Codex 沙盒或目录权限不可用，请检查本机沙盒配置与工作目录。';
  if (/rate limit|quota|429\b|usage limit/i.test(text))
    return 'Codex 额度不足或请求过于频繁，请检查剩余额度或稍后重试。';
  if (/no saved session|session not found|thread not found/i.test(text))
    return '本机找不到原会话。请检查会话记录，必要时在成员资料中清空会话 ID 后重试。';
  if (/unexpected argument|unknown option|unknown field/i.test(text))
    return '当前 Codex CLI 版本不兼容，请检查版本。';
  return (
    'Codex 执行未正常完成' + (code != null ? '（退出码 ' + code + '）' : '') + '，请检查本机 CLI、网络与登录状态。'
  );
}

/**
 * Start one CLI process and consume its JSONL protocol. No retry, heartbeat
 * or further turn is generated. processOptions is used only by local tests.
 */
function executeCodex(job, processOptions = {}) {
  const { cwd, prompt, signal, onThread } = job;
  const binary = processOptions.binary || locateCodex();
  const args = [...(processOptions.prefix || []), ...buildArgs(job)];
  const relative = path.relative(cwd, binary);
  if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    throw new Error('Codex 程序不能放在工作目录内。');
  if (signal.aborted) throw new Error('已停止执行。');
  const env = { ...process.env };
  for (const key of [
    'CODEX_THREAD_ID',
    'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
    'AGENTOFFICE_DB',
    'ELECTRON_RUN_AS_NODE',
  ])
    delete env[key];
  if (job.workload === 'heavy') {
    // Child-only hints for common build and numerical tools. They are not
    // system-wide CPU quotas, and a user's stricter single-job limit wins.
    for (const name of [
      'CMAKE_BUILD_PARALLEL_LEVEL',
      'CARGO_BUILD_JOBS',
      'OMP_NUM_THREADS',
      'OPENBLAS_NUM_THREADS',
      'MKL_NUM_THREADS',
    ]) {
      const key =
        process.platform === 'win32' ? Object.keys(env).find((k) => k.toUpperCase() === name) || name : name;
      if (!env[key] || Number(env[key]) > 2) env[key] = '2';
    }
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, windowsHide: true, shell: false, stdio: 'pipe', env });
    let pending = '',
      diagnostic = '',
      message = '',
      problem,
      hasId = false,
      complete = false,
      failed = false;
    function halt(error) {
      if (problem) return;
      problem = error;
      if (child.exitCode == null && child.signalCode == null && child.pid) child.kill();
    }
    const cancel = () => halt(new Error('执行已停止。已修改的文件会保留，请检查工作文件夹。'));
    signal.addEventListener('abort', cancel, { once: true });
    child.once('error', () => halt(new Error('无法启动 Codex CLI，请检查安装及目录权限。')));
    child.stdin.on('error', (err) => {
      // On startup failure wait for the CLI exit diagnostic instead of EPIPE.
      if (err.code !== 'EPIPE') halt(new Error('无法发送任务内容。'));
    });
    child.stderr.setEncoding('utf8').on('data', (part) => {
      diagnostic = (diagnostic + part).slice(-4096);
    });
    function consume(line) {
      if (problem || !line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (!event) return;
      if (event.type === 'thread.started') {
        if (hasId || !isThreadId(event.thread_id) || (job.threadId && event.thread_id !== job.threadId))
          return halt(new Error('Codex 返回的会话身份与预期不一致，已中止。'));
        try {
          onThread(event.thread_id);
          hasId = true;
        } catch (err) {
          halt(err);
        }
      } else if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        message = event.item.text;
      } else if (event.type === 'turn.completed') complete = true;
      else if (event.type === 'turn.failed' || event.type === 'error') {
        diagnostic = (diagnostic + (event.error?.message || event.message || '')).slice(-4096);
        if (event.type === 'turn.failed') failed = true;
      }
    }
    child.stdout.setEncoding('utf8').on('data', (part) => {
      if (problem) return;
      pending += part;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        consume(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
      if (pending.length > 16 * 1024 * 1024) halt(new Error('Codex 单条输出过大，请检查执行内容。'));
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', cancel);
      consume(pending);
      if (problem) return reject(problem);
      if (code !== 0 || failed || !hasId || !complete) return reject(new Error(failure(diagnostic, code)));
      try {
        resolve(JSON.parse(message));
      } catch {
        reject(new Error('Codex 未返回符合要求的结构化结果。请检查工作文件夹，确认已完成的内容。'));
      }
    });
    child.stdin.end(prompt, 'utf8');
  });
}

module.exports = { executeCodex, locateCodex, buildArgs, isThreadId };
