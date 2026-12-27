import React, { useState, useRef, useLayoutEffect } from 'react';
import { MagnifyingGlass, Package, Folder, ArrowBendDownLeft, X } from '@phosphor-icons/react';
import { useDesk, Avatar, IconButton, labels, groupIcon, stateNames } from './shared';

export default function Finder({ dismiss }) {
  const { data, byId, nav, go, select, viewTask } = useDesk();
  const dialog = useRef(null);
  const [query, search] = useState(''),
    [index, highlight] = useState(0);
  const q = query.trim().toLowerCase();
  const pages = Object.entries(labels).map(([id, [name, Icon]]) => ({
    name,
    Icon,
    group: '导航',
    aliases: { packs: '工作包', projects: '项目大厅', org: '推理强度', settings: '重活 高负载 并发', bridge: 'MCP' }[id],
    run: () => nav(id),
  }));
  const results = q
    ? [
        ...data.members.map((m) => ({
          name: m.name,
          person: m,
          group: m.role,
          run: () => {
            nav('org');
            select(m.id);
          },
        })),
        ...data.departments.map((d) => ({
          name: d.name,
          Icon: groupIcon(d.name),
          group: '部门',
          run: () => nav('org', d.id),
        })),
        ...data.packs.map((p) => ({
          name: p.title,
          Icon: Package,
          group: byId[p.assigneeId]?.name + ' · ' + stateNames[p.status],
          run: () => viewTask(p.id),
        })),
        ...data.projects.map((p) => ({
          name: p.name,
          Icon: Folder,
          group: p.archived ? '已归档' : '项目',
          run: () => go(p.id),
        })),
        { name: '浮岛物语', Icon: Folder, group: '示例项目', run: () => go('example') },
        ...pages,
      ].filter((x) => [x.name, x.group, x.aliases].join(' ').toLowerCase().includes(q))
    : pages;
  const current = Math.min(index, results.length - 1);
  useLayoutEffect(() => {
    const d = dialog.current;
    d.showModal();
    d.querySelector('input').focus();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    dialog.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current, query]);
  function choose(row) {
    if (row) {
      dismiss();
      row.run();
    }
  }
  function key(e) {
    if (e.nativeEvent.isComposing || !results.length) return;
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      highlight((current + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[current]);
    }
  }
  return (
    <dialog
      className="finder"
      ref={dialog}
      aria-label="全局搜索"
      onCancel={dismiss}
      onClick={(e) => {
        if (e.target === dialog.current) dismiss();
      }}
    >
      <div className="find-input">
        <MagnifyingGlass size={21} />
        <input
          type="search"
          role="combobox"
          autoComplete="off"
          aria-controls="findlist"
          aria-expanded="true"
          aria-activedescendant={current >= 0 ? 'result' + current : undefined}
          aria-label="查找项目、成员、部门、任务或页面"
          placeholder="搜索项目、部门、成员、任务或页面…"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            highlight(0);
          }}
          onKeyDown={key}
        />
        <IconButton icon={X} label="关闭搜索" onClick={dismiss} />
      </div>
      <div className="findlist" id="findlist" role="listbox" aria-label="搜索结果">
        {results.map(({ Icon, name, person, group }, i) => (
          <button
            type="button"
            tabIndex={-1}
            key={i}
            id={'result' + i}
            role="option"
            aria-selected={current === i}
            onClick={() => choose(results[i])}
          >
            {person ? <Avatar m={person} size={22} /> : <Icon size={20} />}
            <span className="truncate">{name}</span>
            <small className="ml-auto text-muted truncate">{group}</small>
            {current === i && <ArrowBendDownLeft />}
          </button>
        ))}
        {!results.length && <p className="p-6 text-muted text-center">未找到匹配项，试试其他关键词</p>}
      </div>
      <footer>↑ ↓ 选择　 Enter 打开　 Esc 关闭</footer>
    </dialog>
  );
}
