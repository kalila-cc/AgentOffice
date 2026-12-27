import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import {
  MagnifyingGlass,
  FolderSimple,
  Check,
  Bell,
  ArrowClockwise,
  Warning,
  CaretUpDown,
} from '@phosphor-icons/react';
import '@fontsource-variable/geist';
import '@fontsource/geist-mono/latin-400.css';
import './style.css';
import { Context, Logo, labels, IconButton } from './shared';
import ThemeSwitch from './ThemeSwitch';
import AccentPicker from './AccentPicker';
import Finder from './Finder';
import Org, { ProjectPulse } from './Org';
import { memberWorkStatus, useSessionStates } from './Sessions';
const Pages = React.lazy(() => import('./Pages'));
const Modal = React.lazy(() => import('./Modal'));
const api = window.office.call;
function App() {
  const [data, set] = useState(),
    [page, setPage] = useState('org'),
    [taskId, viewTask] = useState(''),
    [toast, setToast] = useState(null),
    [selected, select] = useState(''),
    [theme, setTheme] = useState(() => (localStorage.getItem('office-theme') === 'light' ? 'light' : 'dark')),
    [finding, find] = useState(false),
    [cfg, setCfg] = useState({}),
    [error, setError] = useState(''),
    [selectedDept, focus] = useState(''),
    [orgViews] = useState(() => new Map());
  const current = useRef(localStorage.getItem('office-project') || ''),
    tick = useRef(0),
    timer = useRef();
  const sessions = useSessionStates(data, page);
  const notify = (text, bad = false) => {
    setToast({ text, bad });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), bad ? 7200 : 2600);
  };
  async function load(id = current.current) {
    const seq = ++tick.current;
    try {
      const d = await api('load', { projectId: id });
      if (seq !== tick.current) return;
      if (!d.demo && current.current !== d.project.id) {
        viewTask('');
        select('');
        focus('');
      }
      current.current = d.demo ? (d.projects.length ? 'example' : '') : d.project.id;
      localStorage.setItem('office-project', current.current);
      set(d);
      setError('');
    } catch (e) {
      setError(e.message);
      notify(e.message, true);
    }
  }
  useEffect(() => {
    load();
    api('config').then(setCfg);
    return window.office.subscribe(() => {
      load();
    });
  }, []);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('office-theme', theme);
    api('theme', { mode: theme }).catch((e) => notify(e.message, true));
  }, [theme]);
  useEffect(() => {
    const onKey = (e) => {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !taskId) {
        e.preventDefault();
        find(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [taskId]);
  if (!data)
    return (
      <div className="grid h-dvh place-items-center">
        {error ? (
          <div className="max-w-xl">
            <h3>无法加载工作区</h3>
            <p>{error}</p>
            <button className="btn" onClick={() => load()}>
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
  const { project, departments, members, packs, demo, reports } = data;
  const focusDept = page === 'org' && departments.some((d) => d.id === selectedDept) ? selectedDept : '';
  const byId = Object.fromEntries(members.map((x) => [x.id, x]));
  const unread = reports.filter((r) => !r.read && !r.toId).length;
  const reviews = packs.filter((p) => p.status === 'review').length;
  const member = byId[selected];
  function nav(p, dept = '') {
    setPage(p);
    viewTask('');
    if (p === 'org') focus(dept);
    select('');
  }
  function go(id) {
    nav('org');
    load(id);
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
      active = page === k;
    return (
      <button
        key={k}
        title={label}
        aria-current={active ? 'page' : undefined}
        className={'navlink ' + (active ? 'active' : '')}
        onClick={() => nav(k, k === 'org' ? selectedDept : '')}
      >
        {active && <motion.i layoutId="nav" transition={{ type: 'spring', stiffness: 340, damping: 33 }} />}
        <I size={22} weight={active ? 'duotone' : 'regular'} />
        <span>{label}</span>
        {badge > 0 && <em>{badge}</em>}
      </button>
    );
  }
  const ctx = {
    data,
    sessions,
    memberStatus: (m) => demo ? m.status : memberWorkStatus(m, sessions),
    byId,
    cfg,
    nav,
    go,
    member,
    select,
    taskId,
    viewTask,
    close,
    notify,
    copy,
    focusDept,
    focus,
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
            <button className="project-name" title="切换项目" onClick={() => nav('projects')}>
              <FolderSimple size={18} weight="duotone" />
              <span className="truncate">{project.name}</span>
              <CaretUpDown size={14} />
            </button>
            {demo && <span className="sample">示例项目</span>}
            {project.archived && <span className="sample">已归档</span>}
            <div className="ml-auto flex items-center gap-1.5">
              <button className="findbtn" aria-label="全局搜索" onClick={() => find(true)}>
                <MagnifyingGlass size={16} />
                搜索<kbd>Ctrl K</kbd>
              </button>
              <ThemeSwitch theme={theme} onChange={setTheme} />
              <AccentPicker />
              <IconButton
                icon={ArrowClockwise}
                label="刷新项目数据"
                onClick={() => load().then(() => notify('已刷新'))}
              />
              <button className="icon-btn relative" aria-label="查看发给我的汇报" onClick={() => nav('reports')}>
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
          <main>
            <div className="pagehead">
              <h1>{focusDept ? departments.find((d) => d.id === focusDept)?.name : labels[page][0]}</h1>
              {page === 'org' && !focusDept && (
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
              {page === 'org' && <ProjectPulse />}
            </div>
            {page === 'org' ? (
              <Org key={project.id + focusDept} views={orgViews} />
            ) : (
              <React.Suspense
                fallback={
                  <div className="empty text-muted" role="status">
                    正在加载页面…
                  </div>
                }
              >
                <Pages key={page + project.id} />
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
