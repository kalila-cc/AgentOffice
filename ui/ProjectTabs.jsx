'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Archive,
  CaretLeft,
  CaretRight,
  Check,
  ClockCounterClockwise,
  Flask,
  Folder,
  FolderOpen,
  Folders,
  MagnifyingGlass,
  Plus,
  X,
} from '@phosphor-icons/react';
import './project-tabs.css';

const example = { id: 'example', name: '浮岛物语', demo: true };
const marker = (p) => (p.demo ? '示例' : p.archived ? '已归档' : '');

function ProjectIcon({ project, active }) {
  const Icon = project.demo ? Flask : project.archived ? Archive : active ? FolderOpen : Folder;
  return <Icon size={17} weight={active ? 'duotone' : 'regular'} aria-hidden />;
}

function ProjectPicker({ projects, workspace }) {
  const { tabs, open, showCatalog } = workspace;
  const picker = useRef(null);
  const [query, search] = useState('');
  const matches = projects.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  function choose(id) {
    picker.current.hidePopover();
    if (id) open(id);
    else showCatalog(true);
  }
  function onKeyDown(e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      if (matches.length) choose(matches[0].id);
    } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const items = [...picker.current.querySelectorAll('input,button')];
      const step = e.key === 'ArrowUp' ? -1 : 1;
      items[(items.indexOf(e.target) + step + items.length) % items.length].focus();
    }
  }
  return (
    <>
      <button
        id="open-project"
        className="icon-btn"
        aria-label="打开项目"
        title="打开项目 (Ctrl+T)"
        popoverTarget="project-picker"
      >
        <Plus size={19} weight="bold" />
      </button>
      <div
        id="project-picker"
        ref={picker}
        popover="auto"
        className="tab-popover"
        onKeyDown={onKeyDown}
        onToggle={(e) => {
          if (e.nativeEvent.newState === 'open') {
            picker.current.querySelector('input').focus();
            picker.current.querySelector('.picker-options').scrollTop = 0;
          } else search('');
        }}
      >
        <label className="flex items-center gap-2">
          <MagnifyingGlass size={17} />
          <input
            className="grow"
            aria-label="查找项目"
            placeholder="输入项目名称"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="picker-options">
          {matches.map((p) => (
            <button key={p.id} title={p.name} onClick={() => choose(p.id)}>
              <ProjectIcon project={p} active={p.id === tabs.active} />
              <span className="truncate">{p.name}</span>
              {marker(p) && <span className="subtle">{marker(p)}</span>}
              {p.id === tabs.active ? (
                <Check className="ml-auto" weight="bold" aria-label="当前项目" />
              ) : (
                tabs.ids.includes(p.id) && <span className="ml-auto subtle">已打开</span>
              )}
            </button>
          ))}
          {!matches.length && <p className="text-center py-4 text-muted">未找到匹配的项目</p>}
        </div>
        <div className="tab-menu-footer">
          {!!tabs.closed.length && (
            <button onClick={() => choose(tabs.closed[0])}>
              <ClockCounterClockwise size={17} />
              重新打开关闭的标签页<kbd>Ctrl Shift T</kbd>
            </button>
          )}
          <button onClick={() => choose()}>
            <Folders size={17} />
            查看项目列表
          </button>
        </div>
      </div>
    </>
  );
}

// Only tab order is committed to React. Pointer motion stays local to the strip.
function useTabDrag(strip, move) {
  const drag = useRef(null);
  const skipClick = useRef(false);
  function update(e) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!skipClick.current && Math.abs(e.clientX - d.x) < 5) return;
    skipClick.current = true;
    const el = strip.current;
    const { left, right } = el.getBoundingClientRect();
    if (e.clientX < left + 18) el.scrollLeft -= 12;
    if (e.clientX > right - 18) el.scrollLeft += 12;
    const x = Math.max(left + 10, Math.min(right - 10, e.clientX)) - left + el.scrollLeft;
    const next = [...el.children].find((item) => x >= item.offsetLeft && x < item.offsetLeft + item.offsetWidth);
    d.node.classList.add('dragging');
    d.node.style.setProperty('--slide', e.clientX - d.x + el.scrollLeft - d.scroll + 'px');
    if (d.target) delete d.target.dataset.drop;
    d.target = next !== d.node ? next : null;
    if (d.target) d.target.dataset.drop = d.target.offsetLeft > d.node.offsetLeft ? 'right' : 'left';
  }
  function finish(cancel) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.node.classList.remove('dragging');
    d.node.style.removeProperty('--slide');
    if (d.target) {
      delete d.target.dataset.drop;
      if (!cancel) move(d.node.dataset.id, d.target.dataset.id);
    }
  }
  return {
    onPointerDown(e) {
      if (e.button !== 0 || !e.isPrimary) return;
      skipClick.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        node: e.currentTarget.parentElement,
        x: e.clientX,
        scroll: strip.current.scrollLeft,
        pointer: e.pointerId,
      };
    },
    onPointerMove: update,
    onPointerUp(e) {
      update(e);
      finish(false);
    },
    onLostPointerCapture: () => finish(true),
    onClickCapture(e) {
      if (skipClick.current && e.detail) e.stopPropagation();
      skipClick.current = false;
    },
  };
}

export default function ProjectTabs({ workspace }) {
  const { data, tabs, open, close, move } = workspace;
  const { ids, active, closed } = tabs;
  const strip = useRef(null);
  const menu = useRef(null);
  const [target, setTarget] = useState('');
  const [slots, setSlots] = useState(0);
  const drag = useTabDrag(strip, move);
  const projects = [...data.projects, example];
  const byId = new Map(projects.map((p) => [p.id, p]));
  const current = ids.indexOf(active);
  const others = ids.filter((id) => id !== target);
  const after = ids.slice(ids.indexOf(target) + 1);

  useLayoutEffect(() => {
    const el = strip.current;
    const resize = () => {
      const control = document.getElementById('open-project').offsetWidth;
      const edge = parseFloat(getComputedStyle(el).paddingLeft);
      const available = el.parentElement.clientWidth - control - edge * 2;
      const minWidth = el.firstElementChild ? parseFloat(getComputedStyle(el.firstElementChild).minWidth) : 0;
      // Reserve both scroll buttons together. Keep whole tabs visible at either end.
      const count =
        ids.length * minWidth > available ? Math.max(1, Math.floor((available - control * 2) / minWidth)) : 0;
      if (count !== slots) {
        setSlots(count);
        return;
      }
      const item = el.querySelector('[aria-selected=true]')?.parentElement;
      if (!item) return;
      const right = item.offsetLeft + item.offsetWidth + edge;
      if (item.offsetLeft - edge < el.scrollLeft) el.scrollLeft = item.offsetLeft - edge;
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
    };
    resize();
    if (el.contains(document.activeElement)) {
      el.querySelector('[aria-selected=true]')?.focus({ preventScroll: true });
    }
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, ids, slots]);

  useEffect(() => {
    function shortcut(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing || document.querySelector('dialog[open]')) return;
      const key = e.key.toLowerCase();
      if (!['t', 'w', 'tab'].includes(key) && !/^[1-9]$/.test(key)) return;
      if (e.shiftKey && !['t', 'tab'].includes(key)) return;
      e.preventDefault();
      document.querySelector(':popover-open')?.hidePopover();
      if (key === 't') {
        if (!e.shiftKey) document.getElementById('open-project').click();
        else if (closed.length) open(closed[0]);
      } else if (active) {
        if (key === 'w') close([active]);
        else if (key === 'tab') open(ids[(current + (e.shiftKey ? -1 : 1) + ids.length) % ids.length]);
        else {
          const id = key === '9' ? ids.at(-1) : ids[Number(key) - 1];
          if (id) open(id);
        }
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [workspace]);

  function navigate(e, index) {
    const positions = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: ids.length - 1 };
    if (e.key === 'Delete') {
      close([ids[index]]);
      (strip.current.children[index + 1] || strip.current.children[index - 1])?.querySelector('[role=tab]').focus();
    } else if (Object.hasOwn(positions, e.key)) {
      e.preventDefault();
      const next = (positions[e.key] + ids.length) % ids.length;
      open(ids[next]);
      strip.current.children[next].querySelector('[role=tab]').focus();
    }
  }
  function context(e, id) {
    e.preventDefault();
    setTarget(id);
    menu.current.style.left = Math.min(e.clientX, window.innerWidth - 250) + 'px';
    menu.current.style.top = e.clientY + 'px';
    menu.current.showPopover();
  }
  function scroll(direction) {
    const el = strip.current;
    const width = el.firstElementChild.getBoundingClientRect().width;
    el.scrollLeft = (Math.round(el.scrollLeft / width) + direction) * width;
  }
  return (
    <div className="project-tabs flex min-w-0 items-center">
      {slots > 0 && (
        <button className="icon-btn" aria-label="向左滚动标签页" onClick={() => scroll(-1)}>
          <CaretLeft />
        </button>
      )}
      <motion.div
        layoutScroll
        ref={strip}
        role="tablist"
        aria-label="项目标签页"
        className="project-strip"
        style={slots ? { '--tab-flex': '0 0 ' + 100 / slots + '%' } : undefined}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {ids.map((id, i) => {
          const p = byId.get(id);
          if (!p) return null;
          const selected = active === id;
          return (
            <motion.div
              key={id}
              layout="position"
              layoutDependency={i}
              transition={{ type: 'spring', stiffness: 520, damping: 40 }}
              className="project-tab"
              data-id={id}
              onContextMenu={(e) => context(e, id)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) close([id]);
              }}
            >
              <button
                role="tab"
                aria-label={p.name}
                aria-selected={selected}
                aria-controls="project-view"
                tabIndex={selected ? 0 : -1}
                title={p.name + (marker(p) ? ' · ' + marker(p) : '')}
                onKeyDown={(e) => navigate(e, i)}
                onClick={() => open(id)}
                {...drag}
              >
                <ProjectIcon project={p} active={selected} />
                <span className="truncate">{p.name}</span>
                {marker(p) && <span className="tab-marker">{marker(p)}</span>}
              </button>
              <button
                className="tab-close"
                aria-label={'关闭标签页 ' + p.name}
                tabIndex={-1}
                title={selected ? '关闭标签页 (Ctrl+W)' : '关闭标签页'}
                onClick={() => close([id])}
              >
                <X size={13} weight="bold" />
              </button>
            </motion.div>
          );
        })}
      </motion.div>
      {slots > 0 && (
        <button className="icon-btn" aria-label="向右滚动标签页" onClick={() => scroll(1)}>
          <CaretRight />
        </button>
      )}
      <ProjectPicker workspace={workspace} projects={projects} />
      <div ref={menu} className="tab-popover tab-context" popover="auto" onClick={() => menu.current.hidePopover()}>
        <button onClick={() => close([target])}>关闭标签页{target === active && <kbd>Ctrl W</kbd>}</button>
        <button disabled={!others.length} onClick={() => close(others)}>
          关闭其他标签页
        </button>
        <button disabled={!after.length} onClick={() => close(after)}>
          关闭右侧标签页
        </button>
        <div className="tab-menu-footer">
          <button disabled={!closed.length} onClick={() => open(closed[0])}>
            重新打开关闭的标签页<kbd>Ctrl Shift T</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
