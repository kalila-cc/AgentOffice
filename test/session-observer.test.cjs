'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createSessionObserver } = require('../core/session-observer.cjs');

const now = Date.parse('2026-12-27T02:45:30Z');
const turn = 'turn-a';
function event(type, at = now, fields = {}) {
  return JSON.stringify({ timestamp: new Date(at).toISOString(), ordinal: 10, type: 'event_msg',
    payload: { type, turn_id: turn, ...fields } }) + '\n';
}
function measureReads(t) {
  const original = fs.promises.open;
  let total = 0;
  t.mock.method(fs.promises, 'open', async (file, mode) => {
    assert.equal(mode, 'r');
    const handle = await original(file, mode);
    const read = handle.read.bind(handle);
    handle.read = async (...args) => {
      const result = await read(...args);
      total += result.bytesRead;
      return result;
    };
    return handle;
  });
  return () => { const bytes = total; total = 0; return bytes; };
}

function compacted(length) {
  return JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'compacted',
    payload: { message: 'x'.repeat(length) } }) + '\n';
}

function appendCompaction(file, mib, tail = '') {
  const [head, end] = compacted(0).split('"message":""');
  const block = Buffer.alloc(1024 * 1024, 'x');
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, head + '"message":"');
    for (let i = 0; i < mib; i++) fs.writeSync(fd, block);
    fs.writeSync(fd, '"' + end + tail);
  } finally { fs.closeSync(fd); }
}

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sessions-'));
  const dir = path.join(home, 'sessions', '2026', '12', '27');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0)');
  function add(text, suffix = '') {
    const id = randomUUID();
    const file = path.join(dir, 'rollout-2026-12-27T02-45-30-' + id + suffix + '.jsonl');
    fs.writeFileSync(file, text);
    db.prepare('INSERT INTO threads (id,rollout_path) VALUES (?,?)').run(id, path.toNamespacedPath(file));
    return { id, file };
  }
  t.after(() => {
    db.close();
    assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
    assert.match(path.basename(home), /^ao-sessions-\w+$/);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  return { home, db, add, observe: createSessionObserver(home) };
}

test('only bound local session IDs yield lifecycle signals, never prompts, paths or tool data', async (t) => {
  const { db, add, observe } = fixture(t);
  const a = add(event('task_started', now, { prompt: 'private' }), '_' + randomUUID());
  const b = add(event('task_complete', now, { last_agent_message: 'sensitive' }));
  const c = add(event('turn_aborted'));
  const d = add(event('task_started'));
  const rows = await observe([a.id.toUpperCase(), a.id, b.id, c.id, '示例会话 A', '../' + d.id, '', null], now);
  assert.deepEqual(rows, {
    [a.id]: { state: 'running', at: now }, [b.id]: { state: 'ended', at: now },
    [c.id]: { state: 'interrupted', at: now },
  });
  assert.equal(db.prepare('SELECT count(*) n FROM threads').get().n, 4);
  assert.deepEqual(await observe([], now), {});
  assert.deepEqual(await observe([d.id], now), { [d.id]: { state: 'running', at: now } });
});

test('thread effort follows the index without rescanning turns or using stale or unrelated values', async (t) => {
  const { db, add, observe } = fixture(t);
  const active = add(event('task_started', now, { reasoning_effort: 'medium' }));
  const ended = add(event('task_complete'));
  const ids = [active.id, ended.id];
  const reads = measureReads(t);
  const poll = () => observe(ids, now);
  assert.deepEqual((await poll())[active.id], { state: 'running', at: now });
  assert.ok(reads() > 0);
  db.exec('ALTER TABLE threads ADD COLUMN reasoning_effort TEXT');
  const change = db.prepare('UPDATE threads SET reasoning_effort=? WHERE id=?');
  change.run('persistent', active.id);
  change.run('xhigh', ended.id);
  assert.deepEqual(await poll(), {
    [active.id]: { state: 'running', at: now, reasoningEffort: 'persistent' },
    [ended.id]: { state: 'ended', at: now, reasoningEffort: 'xhigh' },
  });
  change.run('high', active.id);
  change.run(null, ended.id);
  assert.deepEqual(await poll(), {
    [active.id]: { state: 'running', at: now, reasoningEffort: 'high' },
    [ended.id]: { state: 'ended', at: now },
  });
  change.run('unexpected private data', ended.id);
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(active.id);
  assert.deepEqual(await poll(), { [ended.id]: { state: 'ended', at: now } });
  assert.equal(reads(), 0);
});

test('an indexed effort stays available even if the turn log is missing or still scanning', async (t) => {
  const { home, db, add } = fixture(t);
  const { id, file } = add(event('task_started') + compacted(5_000_000) + event('item_completed'));
  db.exec("ALTER TABLE threads ADD COLUMN reasoning_effort TEXT DEFAULT 'medium'");
  const observe = createSessionObserver(home, { sliceMs: 0 });
  const poll = async () => (await observe([id], now))[id];
  assert.deepEqual(await poll(), { state: 'recent', at: now, scanning: true, reasoningEffort: 'medium' });
  assert.deepEqual(await poll(), { state: 'running', at: now, reasoningEffort: 'medium' });
  fs.unlinkSync(file);
  assert.deepEqual(await poll(), { state: 'unknown', reasoningEffort: 'medium' });
});

test('a partial write is ignored, then a new turn, interruption and completion take effect in file order', async (t) => {
  const { add, observe } = fixture(t);
  const { id, file } = add(event('task_complete', now - 100));
  const state = async () => (await observe([id], now))[id]?.state;
  fs.appendFileSync(file, event('turn_started').trimEnd().replace('"ordinal":10,', ''));
  assert.equal(await state(), 'ended');
  fs.appendFileSync(file, '\r\n');
  assert.equal(await state(), 'running');
  fs.appendFileSync(file, event('turn_aborted'));
  assert.equal(await state(), 'interrupted');
  fs.appendFileSync(file, event('task_started') + event('turn_complete'));
  assert.equal(await state(), 'ended');
  fs.writeFileSync(file, event('user_message', now, { message: event('task_started') }));
  assert.equal((await state()), 'unknown');
  fs.unlinkSync(file);
  assert.equal(await state(), undefined);
});

test('a silent run expires without touching the file, only same-turn activity refreshes it', async (t) => {
  const { add, observe } = fixture(t);
  const { id, file } = add(event('task_started'));
  const state = async (at) => (await observe([id], at))[id];
  assert.equal((await state(now)).state, 'running');
  const later = now + 301_000;
  assert.deepEqual(await state(later), { state: 'stale', at: now });
  fs.appendFileSync(file, event('item_completed', later, { turn_id: 'another' }));
  assert.deepEqual(await state(later), { state: 'recent', at: later });
  fs.appendFileSync(file, event('item_completed', later));
  assert.deepEqual(await state(later), { state: 'running', at: later });
  fs.appendFileSync(file, event('turn_complete', later));
  assert.equal((await state(later + 86_400_000)).state, 'ended');
});

test('a cold or warm viewer finds the same turn across compaction, then reads only new bytes', async (t) => {
  const { home, add, observe } = fixture(t);
  const { id, file } = add('x'.repeat(3_000_000) + '\n' + event('task_complete', now - 1000) + event('task_started'));
  const reads = measureReads(t);
  await observe([id], now);
  assert.ok(reads() < 34_000);
  const later = now + 480_000;
  fs.appendFileSync(file, compacted(1_305_000) + compacted(1_225_000) + event('item_completed', later));
  assert.deepEqual((await observe([id], later))[id], { state: 'running', at: later });
  assert.ok(reads() < 2_550_000);
  const reopened = createSessionObserver(home);
  assert.deepEqual((await reopened([id], later))[id], { state: 'running', at: later });
  const coldBytes = reads();
  assert.ok(coldBytes > 2_530_000 && coldBytes < 2_820_000, 'stop after the page containing the start');
  await reopened([id], later);
  assert.equal(reads(), 0);
  const step = event('item_completed', later + 1000);
  fs.appendFileSync(file, step);
  assert.deepEqual((await reopened([id], later + 1000))[id], { state: 'running', at: later + 1000 });
  assert.ok(reads() <= Buffer.byteLength(step) + 128);
  fs.appendFileSync(file, event('item_started', later, { turn_id: 'different' }));
  assert.deepEqual((await observe([id], later))[id], { state: 'recent', at: later });
  fs.appendFileSync(file, event('task_complete', later));
  assert.deepEqual((await observe([id], later))[id], { state: 'ended', at: later });
});

test('slow reads rotate between members, resume at the saved cursor and prioritize new signals', async (t) => {
  const { home, add } = fixture(t);
  const observe = createSessionObserver(home, { sliceMs: 0 }); // exactly one quantum per request
  const big = compacted(5_000_000) + event('item_completed');
  const a = add(event('task_started', now - 60_000) + big);
  const b = add(event('turn_started') + compacted(500_000) + event('item_completed'));
  const c = add(event('turn_started') + big);
  const d = add(event('task_complete'));
  const ids = [a.id, b.id, c.id, d.id];
  const reads = measureReads(t);
  let result = await observe(ids, now);
  for (const { id } of [a, b, c]) assert.deepEqual(result[id], { state: 'recent', at: now, scanning: true });
  assert.deepEqual(result[d.id], { state: 'ended', at: now });
  assert.ok(reads() <= 4 * 1024 * 1024 + ids.length * 32768);
  fs.appendFileSync(a.file, event('item_completed', now + 500));
  fs.appendFileSync(c.file, event('turn_aborted'));
  result = await observe(ids, now + 500);
  assert.deepEqual(result[a.id], { state: 'recent', at: now + 500, scanning: true });
  assert.deepEqual(result[b.id], { state: 'running', at: now });
  assert.deepEqual(result[c.id], { state: 'interrupted', at: now });
  assert.ok(reads() < 510_000, 'only b needs historical bytes');
  result = await observe(ids, now + 600);
  assert.deepEqual(result[a.id], { state: 'running', at: now + 500 });
  assert.ok(reads() < 1_000_000, 'continue from a saved cursor');
  await observe(ids, now + 700);
  assert.equal(reads(), 0);
});

test('deep starts and interruptions can be found beyond the former 64 and 16 MiB limits', async (t) => {
  const { home, add } = fixture(t);
  const observe = createSessionObserver(home, { sliceMs: Infinity });
  const a = add(event('task_started', now - 600_000));
  const b = add(event('task_started') + event('turn_aborted'));
  appendCompaction(a.file, 66, event('item_completed'));
  appendCompaction(b.file, 17);
  const reads = measureReads(t);
  const poll = () => observe([a.id, b.id], now);
  const result = await poll();
  assert.deepEqual(result[a.id], { state: 'running', at: now });
  assert.deepEqual(result[b.id], { state: 'interrupted', at: now });
  const bytes = reads();
  assert.ok(bytes > 83 * 1024 * 1024 && bytes < 84 * 1024 * 1024);
  await poll();
  assert.equal(reads(), 0);
  appendCompaction(a.file, 6, event('item_completed', now + 10));
  assert.deepEqual((await poll())[a.id], { state: 'running', at: now + 10 });
  assert.ok(reads() < 6.1 * 1024 * 1024, 'large appends stop at the previous file boundary');
});

test('invalid large files stop after one probe and still accept a new lifecycle event', async (t) => {
  const { add, observe } = fixture(t);
  const { file, id } = add('invalid header\n');
  fs.truncateSync(file, 12 * 1024 * 1024);
  const reads = measureReads(t);
  assert.deepEqual((await observe([id], now))[id], { state: 'unknown' });
  assert.ok(reads() < 4.1 * 1024 * 1024);
  await observe([id], now);
  assert.equal(reads(), 0);
  fs.appendFileSync(file, '\n' + event('task_complete'));
  assert.deepEqual((await observe([id], now))[id], { state: 'ended', at: now });
  assert.ok(reads() < 1024);
});

test('handles split headers and partial lines without guessing from file size or modification time', async (t) => {
  const { add, observe } = fixture(t);
  const start = event('turn_started');
  const item = event('item_completed');
  const filler = 'x'.repeat(32768 - start.length - item.length + 23) + '\n';
  const { id, file } = add(event('task_complete') + start + filler + item);
  assert.equal((await observe([id], now))[id].state, 'running');
  const end = event('task_complete', now, { last_agent_message: 'x'.repeat(135_000) });
  fs.appendFileSync(file, end.slice(0, 40));
  assert.equal((await observe([id], now))[id].state, 'running');
  fs.appendFileSync(file, end.slice(40, -1));
  assert.equal((await observe([id], now))[id].state, 'running');
  const reads = measureReads(t);
  fs.appendFileSync(file, '\n');
  assert.equal((await observe([id], now))[id].state, 'ended');
  assert.ok(reads() < 1024);
  // Same path and inode, new contents, larger size. Do not inherit the old checkpoint.
  fs.writeFileSync(file, event('turn_aborted') + compacted(250_000));
  assert.equal((await observe([id], now))[id].state, 'interrupted');
  fs.writeFileSync(file, event('item_completed'));
  assert.equal((await observe([id], now))[id].state, 'recent');
});

test('an incomplete first line grows without repeated reads of the original payload', async (t) => {
  const { add, observe } = fixture(t);
  const { id, file } = add(event('task_complete', now, { last_agent_message: 'x'.repeat(300_000) }).slice(0, -3));
  assert.equal((await observe([id], now))[id].state, 'unknown');
  const reads = measureReads(t);
  fs.appendFileSync(file, '}}\n');
  assert.equal((await observe([id], now))[id].state, 'ended');
  assert.ok(reads() < 1024);
});

test('missing turn IDs and malformed data never imply a running session', async (t) => {
  const { add, observe } = fixture(t);
  const old = add(event('task_started') + event('item_completed', now, { turn_id: null }));
  const junk = add('garbage\n{"type":"task_started"}\n');
  const future = add(event('task_started', now + 100_000));
  const huge = add(event('task_complete', now, { last_agent_message: 'a'.repeat(100_000) }));
  const states = await observe([old.id, junk.id, future.id, huge.id], now);
  assert.equal(states[old.id].state, 'recent');
  assert.equal(states[junk.id].state, 'unknown');
  assert.equal(states[future.id].state, 'unknown');
  assert.equal(states[huge.id].state, 'ended');
  const reads = measureReads(t);
  assert.deepEqual((await observe([old.id], now))[old.id], { state: 'recent', at: now });
  assert.equal(reads(), 0);
  fs.appendFileSync(old.file, event('task_complete'));
  assert.equal((await observe([old.id], now))[old.id].state, 'ended');
  assert.ok(reads() < 1024);
});

test('archived, mismatched and out-of-tree paths are ignored without affecting other members', async (t) => {
  const { home, db, add, observe } = fixture(t);
  const items = Array.from({ length: 4 }, () => add(event('task_started')));
  const [archived, outside, wrong, valid] = items;
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(archived.id);
  const other = path.join(home, path.basename(outside.file));
  fs.copyFileSync(outside.file, other);
  const replace = db.prepare('UPDATE threads SET rollout_path=? WHERE id=?');
  replace.run(other, outside.id);
  replace.run(valid.file, wrong.id);
  assert.deepEqual(await observe(items.map((x) => x.id), now), { [valid.id]: { state: 'running', at: now } });
  db.exec('DROP TABLE threads');
  assert.deepEqual(await observe([valid.id], now), {});
  const absent = path.join(home, 'missing');
  assert.deepEqual(await createSessionObserver(absent)([valid.id], now), {});
  assert.equal(fs.existsSync(absent), false);
});
