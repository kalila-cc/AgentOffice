import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import {
  MagnifyingGlass,
  Check,
  Bell,
  ArrowClockwise,
  Warning,
} from '@phosphor-icons/react';
import '@fontsource-variable/geist';
import '@fontsource/geist-mono/latin-400.css';
import './style.css';
import { Context, Logo, labels, IconButton } from './shared';
import ThemeSwitch from './ThemeSwitch';
import AccentPicker from './AccentPicker';
import ProjectTabs from './ProjectTabs';
import useProjectTabs, { projectKey } from './useProjectTabs';
import Finder from './Finder';
import Org, { ProjectPulse } from './Org';
import { buildWaits, memberWaits } from './waiting.mjs';
import { memberWorkStatus, useSessionStates } from './Sessions';
const Pages = React.lazy(() => import('./Pages'));
const Modal = React.lazy(() => import('./Modal'));
const api = window.office.call;
function App() {
  const [views, setViews] = useState({}),
    [memory] = useState(() => new Map()),
    [taskId, viewTask] = useState(''),
    [reportTarget, targetReport] = useState(null),
    [toast, setToast] = useState(null),
    [theme, setTheme] = useState(() => (localStorage.getItem('office-theme') === 'light' ? 'light' : 'dark')),
    [finding, find] = useState(false),
    [cfg, setCfg] = useState({}),
    [orgViews] = useState(() => new Map());
  const timer = useRef();
  const notify = (text, bad = false) => {
    setToast({ text, bad });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), bad ? 7200 : 2600);
  };
  const workspace = useProjectTabs(notify, (event) => {
    viewTask('');
    find(false);
    remember({ page: 'reports', selected: '' }, event.projectId);
    targetReport(event);
  });
  const { data, tabs, error, reload, catalog, showCatalog, open: go } = workspace;
  const { active } = tabs;
  const ready = data && active === projectKey(data);
  const { page: savedPage = 'org', selected = '', selectedDept = '' } = views[active] || {};
  const page = catalog ? 'projects' : savedPage;
  const sessions = useSessionStates(ready ? data : null, page);
  const waits = React.useMemo(() => ready ? buildWaits(data) : null, [ready, data]);
  const memberStatus = React.useCallback((m) => data?.demo ? m.status : memberWorkStatus(m, sessions), [data, sessions]);
  const waiting = React.useMemo(() => waits && memberWaits(data, waits, (m) => memberStatus(m) === 'waiting'),
    [data, waits, memberStatus]);
  const remember = (patch, key = active) =>
    setViews((old) => ({ ...old, [key]: { ...old[key], ...patch } }));
  const select = (selected) => remember({ selected });
  useEffect(() => {
    api('config').then(setCfg);
  }, []);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('office-theme', theme);
    api('theme', { mode: theme }).catch((e) => notify(e.message, true));
  }, [theme]);
  useEffect(() => {
    const onKey = (e) => {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !taskId && !finding) {
        e.preventDefault();
        document.querySelector(':popover-open')?.hidePopover();
        if (ready) find(true);
        else document.getElementById('open-project')?.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [taskId, ready, finding]);
  if (!data)
    return (
      <div className="grid h-dvh place-items-center">
        {error ? (
          <div className="max-w-xl">
            <h3>无法加载工作区</h3>
            <p>{error}</p>
            <button className="btn" onClick={reload}>
              重试
            </button>
          </div>
        ) : (
          <div className="animate-pulse flex gap-3 items-center">
            <Logo />
            正在加载项目…
          </div>
        )}
      </div>
    );
  const { project, departments, members, packs, reports } = data;
  const focusDept = ready && page === 'org' && departments.some((d) => d.id === selectedDept) ? selectedDept : '';
  const byId = Object.fromEntries(members.map((x) => [x.id, x]));
  const unread = ready ? reports.filter((r) => !r.read && !r.toId).length : 0;
  const reviews = ready ? packs.filter((p) => p.status === 'review').length : 0;
  const member = byId[selected];
  function nav(p, dept = '') {
    viewTask('');
    showCatalog(p === 'projects');
    if (p === 'projects') return;
    const key = active || projectKey(data);
    if (!active) go(key);
    remember({ page: p, selected: '', ...(p === 'org' && { selectedDept: dept }) }, key);
  }
  function close() {
    viewTask('');
  }
  function copy(text, message = '已复制到剪贴板') {
    api('copy', { text })
      .then(() => notify(message))
      .catch((e) => notify(e.message, true));
  }
  function item(k, badge = 0) {
    const [label, I] = labels[k],
      currentPage = page === k;
    return (
      <button
        key={k}
        title={label}
        disabled={!active && !['projects', 'bridge'].includes(k)}
        aria-current={currentPage ? 'page' : undefined}
        className={'navlink ' + (currentPage ? 'active' : '')}
        onClick={() => nav(k, k === 'org' ? selectedDept : '')}
      >
        {currentPage && <motion.i layoutId="nav" transition={{ type: 'spring', stiffness: 340, damping: 33 }} />}
        <I size={22} weight={currentPage ? 'duotone' : 'regular'} />
        <span>{label}</span>
        {badge > 0 && <em>{badge}</em>}
      </button>
    );
  }
  const ctx = {
    data,
    waits,
    sessions,
    memberStatus,
    waiting,
    byId,
    cfg,
    nav,
    go,
    tabs,
    memory,
    member,
    select,
    taskId,
    viewTask,
    reportTarget,
    targetReport,
    close,
    notify,
    copy,
    focusDept,
    page,
  };
  return (
    <Context.Provider value={ctx}>
      <MotionConfig reducedMotion="user">
        <div className="shell">
          <header className="titlebar">
            <div className="brand">
              <Logo />
              <span>AgentOffice</span>
            </div>
            <ProjectTabs workspace={workspace} />
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <button
                className="findbtn"
                aria-label="全局搜索"
                title="搜索 (Ctrl+K)"
                onClick={() => ready ? find(true) : document.getElementById('open-project')?.click()}
              >
                <MagnifyingGlass size={16} />
                搜索<kbd>Ctrl K</kbd>
              </button>
              <ThemeSwitch theme={theme} onChange={setTheme} />
              <AccentPicker />
              <IconButton icon={ArrowClockwise} label="刷新项目数据" onClick={reload} />
              <button className="icon-btn relative" aria-label="查看发给我的汇报" disabled={!active} onClick={() => nav('reports')}>
                <Bell size={18} />
                {unread > 0 && <i className="newdot" />}
              </button>
            </div>
          </header>
          <aside className="sidebar">
            <div className="navgroup">
              {item('projects')}
              {item('org')}
              {item('packs')}
              {item('review', reviews)}
              {item('reports', unread)}
              {item('context')}
              {item('log')}
            </div>
            <div className="bottomnav">
              {item('bridge')}
              {item('settings')}
              <div className="local" title={error || '仅展示本机项目，数据由 Codex 更新'}>
                <i className={error ? 'off' : ''} />
                {error ? '异常' : '本地 · 只读'}
              </div>
            </div>
          </aside>
          <main id="project-view" aria-busy={!catalog && !ready && !error}>
            <div className="pagehead">
              <h1>{focusDept ? departments.find((d) => d.id === focusDept)?.name : labels[page][0]}</h1>
              {ready && page === 'org' && !focusDept && (
                <span className="caption">
                  {departments.length} 个部门<span>·</span>
                  {members.length} 名成员
                </span>
              )}
              {page === 'org' && focusDept && (
                <button className="textbtn" onClick={() => nav('org')}>
                  全部部门
                </button>
              )}
              {ready && page === 'org' && <ProjectPulse />}
            </div>
            {!catalog && !ready ? (
              <div className="empty text-muted" role="status">
                {error ? <button className="btn" onClick={reload}>重新加载项目</button> : '正在加载项目…'}
              </div>
            ) : page === 'org' ? (
              <Org key={project.id + focusDept} views={orgViews} />
            ) : (
              <React.Suspense
                fallback={
                  <div className="empty text-muted" role="status">
                    正在加载页面…
                  </div>
                }
              >
                <Pages key={catalog ? 'projects' : page + project.id} />
              </React.Suspense>
            )}
          </main>
          {finding && <Finder dismiss={() => find(false)} />}
          {taskId && (
            <React.Suspense fallback={null}>
              <Modal key={taskId} />
            </React.Suspense>
          )}
          <AnimatePresence>
            {toast && (
              <motion.div
                role="status"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                className={'toast ' + (toast.bad ? 'err' : '')}
                onClick={() => setToast(null)}
              >
                {toast.bad ? <Warning size={20} /> : <Check size={17} />}
                <span>{toast.text}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </MotionConfig>
    </Context.Provider>
  );
}
createRoot(document.getElementById('root')).render(<App />);
