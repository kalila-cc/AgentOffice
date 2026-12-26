'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only the installation's guide is readable. Never resolve a path supplied by
// the caller or search the current project for a similarly named file.
const app = path.resolve(__dirname, '..');
const packaged = path.basename(app) === 'app' && path.basename(path.dirname(app)) === 'resources';
const file = path.resolve(app, packaged ? '../..' : '.', 'README.ai.md');

// Topic IDs are the public API. The actual instructions live in README.ai.md.
const chapters = {
  project: '项目负责人',
  engineering: '研发项目的质量组与架构组',
  sessions: '独立会话的创建与复用',
  context: '共享上下文',
  department: '部门主管',
  worker: '一线成员',
  reporting: '分级汇报',
  workload: '高负载任务',
  review: '验收与返工',
  workflow: '每轮工作',
  status: '读懂状态再决定下一步',
  execution: '确认执行方式',
  managed: '托管交付',
  setup: '接入与验证',
  all: '完整指南',
};

function guide(topic) {
  if (topic === undefined) {
    return { topics: Object.entries(chapters).map(([topic, title]) => ({ topic, title })) };
  }
  if (!Object.hasOwn(chapters, topic)) throw Error('未知主题。请调用 guide({}) 查看目录。');
  let markdown;
  try {
    markdown = fs.readFileSync(file, 'utf8');
  } catch {
    throw Error('无法读取 README.ai.md。请确认安装目录中的指南文件完整且可读。');
  }
  const title = chapters[topic];
  if (topic === 'all') return { topic, title, content: markdown };
  const sections = markdown.split(/\r?\n(?=## )/);
  const section = sections.find((part) => part.split(/\r?\n/, 1)[0] === '## ' + title);
  const content = section?.slice(('## ' + title).length).trim();
  if (!content) throw Error('README.ai.md 中缺少「' + title + '」内容，请核对指南版本。');
  return { topic, title, content };
}

module.exports = { guide, topics: Object.keys(chapters) };
