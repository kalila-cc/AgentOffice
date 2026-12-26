import React, { useEffect, useState } from 'react';
import './context.css';
import {
  Archive,
  ArrowCounterClockwise,
  BookOpenText,
  FileText,
  MagnifyingGlass,
  PencilSimple,
  ClockClockwise,
} from '@phosphor-icons/react';
import { useDesk, Select, CopyBtn, time } from './shared';

function Reader({ entry, scope }) {
  const { data, byId, open, readOnly, mutate } = useDesk();
  const [version, pick] = useState(entry.version);
  const [prior, setPrior] = useState(null);
  const [error, setError] = useState('');
  const latest = version === entry.version;
  const document = latest ? entry : prior;
  useEffect(() => {
    if (latest) return;
    let active = true;
    window.office
      .call('context', { demo: data.demo, params: { projectId: entry.projectId, contextId: entry.id, version } })
      .then((row) => {
        if (active) setPrior(row);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [entry.id, entry.projectId, version, latest, data.demo]);
  const archive = () =>
    mutate(
      'saveContext',
      {
        projectId: entry.projectId,
        contextId: entry.id,
        expectedVersion: entry.version,
        archived: !entry.archived,
      },
      entry.archived ? '条目已恢复' : '条目已移到归档，可随时恢复',
    );
  return (
    <article className="context-reader">
      <div className="context-tools">
        <span className="context-scope">{scope}</span>
        <div className="ml-auto flex items-center gap-2">
          <ClockClockwise size={16} aria-hidden="true" />
          <Select
            className="select"
            aria-label="查看版本"
            value={version}
            onChange={(e) => {
              setPrior(null);
              setError('');
              pick(Number(e.target.value));
            }}
          >
            {Array.from({ length: entry.version }, (_, i) => (
              <option key={i} value={entry.version - i}>
                第 {entry.version - i} 版{i === 0 ? ' · 当前' : ''}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {document ? (
        <div className="context-document">
          <h2>{document.title}</h2>
          <div className="context-meta">
            {byId[document.actorId]?.name || '本机用户'} · {time(document.updatedAt)}{' '}
            {document.archived ? ' · 已归档' : !latest ? ' · 历史版本' : ''}
            <CopyBtn text={document.content} />
          </div>
          <div className="context-text">{document.content}</div>
          {document.source && (
            <div className="context-source">
              <b>来源</b>
              <span>{document.source}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="empty">{error || '正在读取版本…'}</div>
      )}
      {!readOnly && (
        <div className="context-actions">
          {latest && (
            <button className="textbtn" onClick={archive}>
              {entry.archived ? <ArrowCounterClockwise /> : <Archive />}
              {entry.archived ? '恢复条目' : '归档'}
            </button>
          )}
          {!latest && (
            <button className="textbtn" onClick={() => pick(entry.version)}>
              返回当前版本
            </button>
          )}
          {document && !entry.archived && (
            <button
              className="btn ml-auto"
              onClick={() => open('context', entry.id, { entry: { ...document, version: entry.version } })}
            >
              <PencilSimple />
              {latest ? '编辑条目' : '用此版本编辑'}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export default function SharedContext() {
  const { data, contextId, setContextId, modal } = useDesk();
  const entries = data.context || [];
  const [query, search] = useState('');
  const [scope, filter] = useState('');
  const [archived, setArchived] = useState(false);
  useEffect(() => {
    if (modal?.type === 'context' && !modal.id) {
      search('');
      filter('');
      setArchived(false);
    }
  }, [modal]);
  const name = (id) => data.departments.find((d) => d.id === id)?.name || '整个项目';
  const rows = entries.filter(
    (row) =>
      row.archived === archived &&
      (!scope || scope === (row.departmentId || 'project')) &&
      [row.title, row.source, row.content].some((s) => s.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const current = rows.find((r) => r.id === contextId) || rows[0];
  return (
    <div className="context-page">
      <div className="context-workspace">
        <aside className="context-catalog">
          <div className="context-filter">
            <label>
              <MagnifyingGlass />
              <input
                type="search"
                aria-label="搜索共享上下文"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder="搜索标题、正文或来源"
              />
            </label>
            <Select
              className="select"
              aria-label="筛选适用范围"
              value={scope}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">全部范围</option>
              <option value="project">整个项目</option>
              {data.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
            <div className="context-tabs">
              {[false, true].map((v) => (
                <button key={String(v)} aria-pressed={v === archived} onClick={() => setArchived(v)}>
                  {v ? '已归档' : '使用中'} <span>{entries.filter((e) => e.archived === v).length}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="context-list">
            {rows.map((r) => (
              <button
                key={r.id}
                aria-current={current.id === r.id ? 'true' : undefined}
                onClick={() => setContextId(r.id)}
              >
                <FileText weight={current.id === r.id ? 'duotone' : 'regular'} />
                <div>
                  <b>{r.title}</b>
                  <span>
                    {name(r.departmentId)} · 第 {r.version} 版
                  </span>
                </div>
              </button>
            ))}
            {!current && (
              <div className="context-no-match">{entries.length ? '没有符合条件的条目' : '尚未发布条目'}</div>
            )}
          </div>
        </aside>
        {current ? (
          <Reader key={current.id + '-' + current.version} entry={current} scope={name(current.departmentId)} />
        ) : (
          <div className="context-empty">
            <BookOpenText weight="duotone" />
            <h2>{entries.length ? '此处没有条目' : '让团队共用一份开发规范'}</h2>
            <p>
              {entries.length
                ? '切换范围或清除搜索条件，查看其他条目。'
                : '在这里记录开发规范、验收标准或项目决策。项目负责人可以通过 MCP 发布，成员下次查询时就能看到更新。'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
