'use strict';

// Desktop only. Observe thread settings and turn events, never task or reply content.
// Codex's on-disk format is not a stable API. An unreadable source is not an idle session.
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');

const idPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const quietMs = 5 * 60_000;
const firstPage = 32 * 1024;
const pageSize = 256 * 1024;
const deepPage = 1024 * 1024;
const quantum = 4 * 1024 * 1024;
const prefixSize = 384;
const unknown = Object.freeze({ state: 'unknown' });
const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);

// Only accept the top-level Codex event envelope. Never search arbitrary JSON strings
// for keywords: a user message or tool result may itself contain a complete event.
const header = /^\{"timestamp":"([\d:.TZ+-]+)",(?:"ordinal":\d+,)?"type":"event_msg","payload":\{"type":"(task_started|turn_started|task_complete|turn_complete|turn_aborted|item_started|item_completed)"/;

// Inspect only the event header and turn ID. No record content survives a read.
function record(bytes, start, trace, now) {
  if (bytes[start] !== 123) return; // '{'
  const prefix = bytes.subarray(start, start + prefixSize);
  const lf = prefix.indexOf(10);
  const line = prefix.toString('utf8', 0, lf < 0 ? prefix.length : lf);
  const match = header.exec(line);
  if (!match) return;
  const at = Date.parse(match[1]);
  if (!Number.isFinite(at) || at > now + 30_000) {
    trace.event = unknown;
    return;
  }
  const kind = match[2];
  const turn = /"turn_id":"([\w-]{1,128})"/.exec(line)?.[1];
  if (kind.startsWith('item_')) {
    trace.item ??= { turn, at };
  } else {
    const state = kind === 'turn_aborted' ? 'interrupted' : kind.endsWith('_complete') ? 'ended' : 'running';
    trace.event = { state, turn, at };
  }
}

function display({ event, item }, now) {
  if (event === unknown || (!event && !item)) return unknown;
  // Never join an unrelated item to an older turn, even if that start is recent.
  if (!event || (item && event.state === 'running' && (!item.turn || !event.turn)) ||
      (item?.turn && event.turn && event.turn !== item.turn))
    return { state: now - item.at > quietMs ? 'stale' : 'recent', at: item.at };
  if (event.state !== 'running') return { state: event.state, at: event.at };
  const at = event.turn && event.turn === item?.turn ? Math.max(event.at, item.at) : event.at;
  return { state: now - at > quietMs ? 'stale' : 'running', at };
}

// Scan backwards to the first lifecycle event. A newline belongs to exactly one
// page. The small overlap to its right lets us read a header split across pages,
// even when a single compacted record is much larger than the read budget.
async function scanBack(reader, trace, floor, lineStart, now) {
  while (!trace.event && trace.cursor > floor) {
    const depth = reader.size - trace.cursor;
    const overlap = Math.min(prefixSize, depth);
    const page = depth < quantum ? pageSize : deepPage;
    const length = Math.min(trace.cursor - floor, page, reader.left - overlap);
    if (length <= 0) return;
    trace.cursor -= length;
    const bytes = await reader.read(trace.cursor, length + overlap);
    for (let end = length; end > 0 && !trace.event;) {
      end = bytes.lastIndexOf(10, end - 1);
      if (end < 0) break;
      // Ignore a partial final line until its terminating newline has arrived.
      if (trace.complete == null) trace.complete = trace.cursor + end + 1;
      else record(bytes, end + 1, trace, now);
    }
    if (trace.cursor === floor && lineStart && !trace.event && trace.complete > floor)
      record(bytes, 0, trace, now);
  }
}

// A growing file can also be an in-place rewrite. Check a short fingerprint at
// the previous boundary before trusting the saved byte offset. Keep no log text.
async function fingerprint(reader, end) {
  const length = Math.min(end, 64);
  return createHash('sha256').update(await reader.read(end - length, length)).digest('hex');
}

function pending(trace) {
  return !trace.event && !trace.invalid && trace.cursor > 0;
}

// The first pass checks every changed tail. Later passes give each unfinished
// file one quantum at a time. The quantum limits work per turn, not search depth.
async function readTrace(file, size, prior, backfill, now, scratch) {
  const handle = await fs.open(file, 'r');
  const reader = {
    size, left: backfill ? quantum : firstPage,
    async read(offset, length) {
      this.left -= length;
      if ((await handle.read(scratch, 0, length, offset)).bytesRead !== length) throw Error('Incomplete session read');
      return scratch.subarray(0, length);
    },
  };
  try {
    const stamp = backfill ? prior.stamp : await fingerprint(reader, size);
    let trace = backfill ? { ...prior.trace } : { cursor: size };
    if (!backfill && prior && size > prior.size && prior.stamp === await fingerprint(reader, prior.size)) {
      // Keep the old boundary even if the append itself takes multiple reads.
      trace.base = { size: prior.size, trace: prior.trace };
    }

    const base = trace.base;
    const floor = base?.size ?? 0;
    const boundary = base ? base.trace.complete ?? (base.trace.cursor === 0 ? 0 : null) : 0;
    await scanBack(reader, trace, floor, boundary === floor, now);
    if (base && !trace.event && trace.cursor === floor) {
      // A line split across polls only needs its prefix, never its full body.
      if (trace.complete && boundary != null && boundary < floor)
        record(await reader.read(boundary, Math.min(prefixSize, size - boundary)), 0, trace, now);
      if (!trace.event)
        trace = { ...base.trace, item: trace.item || base.trace.item, complete: trace.complete ?? base.trace.complete };
    }
    if (trace.event) delete trace.base;
    if (backfill && pending(trace) && !trace.checked && !trace.item?.turn && !trace.base) {
      // Do not walk a huge unrelated or corrupt file with no usable signal.
      // A single legitimate Codex record can span many megabytes.
      const head = await reader.read(0, Math.min(size, prefixSize));
      trace.checked = true;
      trace.invalid = !/^\{"timestamp":"[\d:.TZ+-]+",(?:"ordinal":\d+,)?"type":"(?:session_meta|event_msg|response_item|compacted|turn_context)"/.test(head.toString('utf8'));
    }
    return { trace, stamp };
  } finally {
    await handle.close();
  }
}

function localPath(file) {
  // Rust may store a canonical drive path with the Windows extended-length prefix.
  return process.platform === 'win32' ? file.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '') : file;
}

function matches(root, file, id) {
  if (!path.isAbsolute(file)) return false;
  const relative = path.relative(root, file);
  if (path.isAbsolute(relative) || relative.startsWith('..')) return false;
  const name = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([a-f\d-]{36})(?:_[a-f\d-]{36})?\.jsonl$/i.exec(path.basename(file));
  return name?.[1].toLowerCase() === id;
}

async function lookup(home, ids) {
  const files = await fs.readdir(home, { withFileTypes: true });
  const index = files.filter((f) => f.isFile() && /^state_\d+\.sqlite$/.test(f.name))
    .sort((a, b) => parseInt(b.name.slice(6)) - parseInt(a.name.slice(6)))[0];
  if (!index) return [];
  const db = new DatabaseSync(path.join(home, index.name), { readOnly: true });
  try {
    // Older Codex indexes lack reasoning_effort. Only select supported metadata.
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map((column) => column.name));
    const fields = ['rollout_path', 'reasoning_effort'].filter((name) => columns.has(name));
    if (!fields.length) return [];
    const query = db.prepare('SELECT ' + fields.join(',') + ' FROM threads WHERE id=? AND archived=0');
    return ids.map((id) => [id, query.get(id)]);
  } finally {
    db.close();
  }
}

function createSessionObserver(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), { sliceMs = 32 } = {}) {
  const root = path.resolve(home, 'sessions');
  let cache = new Map();
  let resumeId;
  return async function observe(bindings, now = Date.now()) {
    const ids = [...new Set(bindings.filter((s) => typeof s === 'string' && idPattern.test(s)).map((s) => s.toLowerCase()))];
    const result = {};
    const previous = cache;
    const next = new Map();
    const queue = [];
    cache = next;
    if (!ids.length) return result;
    // One buffer per in-flight request. Reads are sequential and the cache
    // retains only parsed metadata, never a view of a log page.
    let rows, realRoot, scratch;
    try {
      rows = await lookup(home, ids);
      realRoot = await fs.realpath(root).catch(() => null);
    } catch {
      // A transient SQLite lock must not discard the starts of long turns.
      for (const id of ids) if (previous.has(id)) next.set(id, previous.get(id));
      return result;
    }
    for (const [id, row] of rows) {
      const raw = row?.rollout_path;
      if (!realRoot || !raw) continue;
      try {
        const candidate = localPath(raw);
        if (!matches(root, candidate, id)) continue;
        const file = await fs.realpath(candidate);
        if (!matches(realRoot, file, id)) continue;
        const stat = await fs.stat(file);
        if (!stat.isFile()) continue;
        // Modification times only invalidate the cache. They never imply a running turn.
        const identity = [file, stat.dev, stat.ino, stat.birthtimeMs].join('|');
        const key = [identity, stat.size, stat.mtimeMs, stat.ctimeMs].join('|');
        const last = previous.get(id);
        const prior = last?.identity === identity ? last : undefined;
        let entry = prior;
        if (prior?.key !== key) {
          scratch ??= Buffer.allocUnsafe(firstPage);
          const read = await readTrace(file, stat.size, prior, false, now, scratch);
          entry = { key, identity, size: stat.size, ...read };
        }
        next.set(id, entry);
        if (pending(entry.trace)) queue.push({ id, file });
        result[id] = display(entry.trace, now);
      } catch {
        // A missing or rotating file must not prevent other members from updating.
        if (previous.has(id)) next.set(id, previous.get(id));
      }
    }
    // Rotate fairly even when a slow disk allows just one quantum per slice.
    // Return partial results promptly. Only a visible viewer requests the next slice.
    const offset = queue.findIndex(({ id }) => id === resumeId);
    if (offset > 0) queue.push(...queue.splice(0, offset));
    if (queue.length) scratch = Buffer.allocUnsafe(deepPage + prefixSize);
    const deadline = performance.now() + sliceMs;
    while (queue.length && cache === next) {
      const { id, file } = queue.shift();
      const entry = next.get(id);
      try {
        const read = await readTrace(file, entry.size, entry, true, now, scratch);
        next.set(id, { ...entry, ...read });
        result[id] = display(read.trace, now);
        if (pending(read.trace)) queue.push({ id, file });
      } catch {
        // Retry an unreadable file on the normal poll, never in a tight loop.
        delete result[id];
      }
      if (performance.now() >= deadline) break;
    }
    if (cache === next) resumeId = queue[0]?.id;
    for (const { id } of queue) result[id] = { ...result[id], scanning: true };
    // A thread setting can change without a new turn or even an available log.
    // Merge after scanning so cached and partially scanned turns get the same fresh value.
    for (const [id, row] of rows) {
      if (efforts.has(row?.reasoning_effort))
        result[id] = { ...(result[id] || unknown), reasoningEffort: row.reasoning_effort };
    }
    return result;
  };
}

module.exports = { createSessionObserver };
