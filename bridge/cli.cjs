#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { lazyStore, tools, invoke } = require('./tools.cjs');

function main([op, input, ...extra]) {
  if (!op || ['--help', '-h'].includes(op)) {
    console.log(
      [
        `AgentOffice 本地协作工具 · 当前使用 Node.js ${process.versions.node}`,
        '  node --no-warnings bridge/cli.cjs --tools [操作名]',
        '  node --no-warnings bridge/cli.cjs guide  （查看 AI 协作指南目录）',
        '  node --no-warnings bridge/cli.cjs list',
        '  node --no-warnings bridge/cli.cjs 操作名 JSON对象',
        '  node --no-warnings bridge/cli.cjs 操作名 --stdin  （从标准输入读 UTF-8 JSON）',
        '',
        ...tools.map((t) => '  ' + t.name.padEnd(18) + t.description),
      ].join('\n'),
    );
    return;
  }
  if (extra.length) throw Error('参数过多。请将 JSON 作为一个参数传入，或使用 --stdin。');
  if (op === '--tools') {
    const selected = input ? tools.find((t) => t.name === input) : tools;
    if (!selected) throw Error('找不到该操作，请运行 --help');
    console.log(JSON.stringify(selected, null, 2));
    return;
  }
  if (!tools.some((t) => t.name === op)) throw Error('找不到该操作，请运行 --help');
  const raw = input === '--stdin' ? fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '') : (input ?? '{}');
  let params;
  try {
    params = JSON.parse(raw);
  } catch {
    throw Error('无效 JSON。PowerShell 用户可将 UTF-8 JSON 通过管道传入并指定 --stdin。');
  }
  const db = lazyStore();
  try {
    console.log(JSON.stringify(invoke(db, op, params, 'cli'), null, 2));
  } finally {
    db.close();
  }
}
try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
