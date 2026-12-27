import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';

// The sample's database ID changes at launch. Store its stable routing key instead.
export const projectKey = (data) => (data.demo ? 'example' : data.project.id);
const storageKey = 'office-tabs-v1';
const unique = (ids) => [...new Set(ids.filter((id) => typeof id === 'string' && id))];

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved?.ids) && Array.isArray(saved?.closed)) {
      const ids = unique(saved.ids);
      const closed = unique(saved.closed).filter((id) => !ids.includes(id));
      return { ids, closed, active: ids.includes(saved.active) ? saved.active : ids[0] || '' };
    }
    return { ids: [], closed: [], active: localStorage.getItem('office-project') || '' };
  } catch {
    return { ids: [], closed: [], active: '' };
  }
}

function reconcile(tabs, data, firstReal) {
  const available = new Set(['example', ...data.projects.map((p) => p.id)]);
  const closed = tabs.closed.filter((id) => available.has(id));
  const ids = tabs.ids.filter((id) => available.has(id));
  const known = new Set([...ids, ...closed]);
  // New projects open in the background. A refresh must never reopen a closed tab.
  const added = data.projects.filter((p) => !p.archived && !known.has(p.id)).map((p) => p.id);
  ids.push(...added);
  const key = projectKey(data);
  if (tabs.active === key && !ids.includes(key)) ids.push(key);
  if (!ids.length && !closed.length) ids.push(key);
  const active = firstReal && added.length ? added[0] : ids.includes(tabs.active) ? tabs.active : ids[0] || '';
  if (
    active === tabs.active &&
    ids.length === tabs.ids.length &&
    ids.every((id, i) => tabs.ids[i] === id) &&
    closed.length === tabs.closed.length
  )
    return tabs;
  return { ids, closed, active };
}

function change(tabs, action) {
  const { ids, closed, active } = tabs;
  const { id } = action;
  switch (action.type) {
    case 'sync':
      return reconcile(tabs, action.data, action.firstReal);
    case 'open':
      return { ids: ids.includes(id) ? ids : [...ids, id], closed: closed.filter((item) => item !== id), active: id };
    case 'close': {
      const removed = new Set(action.ids);
      const remaining = ids.filter((item) => !removed.has(item));
      const next = removed.has(active)
        ? ids.slice(ids.indexOf(active) + 1).find((item) => !removed.has(item)) || remaining.at(-1) || ''
        : active;
      return { ids: remaining, active: next, closed: unique([...action.ids, ...closed]) };
    }
    case 'move': {
      const from = ids.indexOf(id);
      const to = ids.indexOf(action.target);
      if (from < 0 || to < 0 || from === to) return tabs;
      const order = ids.slice();
      order.splice(from, 1);
      order.splice(to, 0, id);
      return { ...tabs, ids: order };
    }
    default:
      return tabs;
  }
}

export default function useProjectTabs(notify, onReport) {
  const [tabs, dispatch] = useReducer(change, null, restore);
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [refresh, request] = useReducer((i) => i + 1, 0);
  const manual = useRef(false);
  const [catalog, showCatalog] = useState(false);
  const { active } = tabs;
  const changed = useEffectEvent((event) => {
    if (event?.type === 'openReport') {
      open(event.projectId);
      onReport(event);
    }
    request();
  });
  useEffect(() => window.office.subscribe((event) => changed(event)), []);
  function reload() {
    manual.current = true;
    request();
  }
  // Only the visible project has a live snapshot. Ignore an older response
  // when switching quickly, including a refresh triggered by a database write.
  useEffect(() => {
    let live = true;
    setError('');
    window.office
      .call('load', { projectId: active })
      .then((result) => {
        if (!live) return;
        dispatch({ type: 'sync', data: result, firstReal: data?.projects.length === 0 && active === 'example' });
        setData(result);
        if (manual.current) notify('已刷新');
        manual.current = false;
      })
      .catch((e) => {
        if (!live) return;
        manual.current = false;
        setError(e.message);
        notify(e.message, true);
      });
    return () => {
      live = false;
    };
  }, [active, refresh]);

  useEffect(() => {
    if (!data) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(tabs));
      localStorage.setItem('office-project', active);
    } catch {
      notify('本机无法保存标签页布局', true);
    }
  }, [tabs, !!data]);

  function open(id) {
    showCatalog(false);
    dispatch({ type: 'open', id });
  }
  return {
    tabs,
    data,
    error,
    reload,
    catalog: catalog || !active,
    showCatalog,
    open,
    close: (ids) => dispatch({ type: 'close', ids }),
    move: (id, target) => dispatch({ type: 'move', id, target }),
  };
}
