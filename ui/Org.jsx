import { Panorama } from './Art';
import React, { useEffect, useState, useRef, useLayoutEffect } from 'react';

import {
  X,
  CrownSimple,
  Plus,
  Minus,
  ArrowsOutSimple,
  CaretDown,
  CaretRight,
  TreeStructure,
  Rows,
  PaperPlaneTilt,
  PencilSimple,
  ArrowUpRight,
  Moon,
  Sidebar,
} from '@phosphor-icons/react';
import {
  useDesk,
  Select,
  Avatar,
  IconButton,
  PanelTitle,
  CopyBtn,
  BoxLink,
  effortLabel,
  Status,
  groupIcon,
  Progress,
  Add,
  stateNames,
} from './shared';

function Overview() {
  const { data, byId, nav, open, select, readOnly } = useDesk(),
    { project, packs, members, reports } = data;
  const accepted = packs.filter((p) => p.status === 'done').length;
  const pct = packs.length ? Math.round((accepted * 100) / packs.length) : 0;
  const items = packs.filter((p) => ['review', 'blocked', 'rework'].includes(p.status));
  const last = reports.find((r) => !r.toId);
  const statuses = [
    ['working', '工作中'],
    ['waiting', '等待中'],
    ['sleeping', '休眠'],
    ['idle', '空闲'],
  ].map(([s, n]) => [s, n, members.filter((m) => m.status === s).length]);
  return (
    <>
      <div className="detailpart">
        <div className="scenery">
          <Panorama variant={data.demo ? 0 : project.name.length % 3} />
        </div>
        <div className="flex items-center justify-between gap-3 mt-4">
          <h2 className="truncate" title={project.name}>
            {project.name}
          </h2>
          <button className="textbtn" onClick={() => nav('packs')}>
            任务 <CaretRight />
          </button>
        </div>
        <p className="mt-2 text-muted text-[13px] leading-relaxed line-clamp-2" title={project.description}>
          {project.description}
        </p>
        <div className="flex items-baseline justify-between mt-3 mb-1.5">
          <span className="text-[13px]">
            已验收 <b className="ml-1">{accepted}</b>
            <span className="text-muted"> / {packs.length}</span>
          </span>
          <strong className="pct">{pct}%</strong>
        </div>
        <div className="steps" role="progressbar" aria-label="已验收任务比例" aria-valuenow={pct}>
          {Array.from({ length: Math.min(36, packs.length || 1) }, (_, i) => (
            <span key={i}>
              <i
                style={{
                  width:
                    Math.max(
                      0,
                      Math.min(100, ((accepted / (packs.length || 1)) * Math.min(36, packs.length) - i) * 100),
                    ) + '%',
                }}
              />
            </span>
          ))}
        </div>
      </div>
      <div className="detailpart">
        <PanelTitle>成员状态</PanelTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
          {statuses.map(([s, n, num]) => (
            <div key={s} className="flex items-center gap-2">
              <span className={'dot ' + s} />
              <span className="text-muted text-[13px]">{n}</span>
              <b className="ml-auto font-medium">{num}</b>
            </div>
          ))}
        </div>
      </div>
      <div className="detailpart">
        <PanelTitle
          action={
            items.length > 3 && (
              <button className="textbtn" onClick={() => nav('packs')}>
                查看全部
              </button>
            )
          }
        >
          待处理 <span className="count">{items.length}</span>
        </PanelTitle>
        {items.slice(0, 3).map((p) => (
          <button key={p.id} className="todo-line" onClick={() => open('view', p.id)}>
            <Avatar m={byId[p.assigneeId]} size={32} />
            <span className="flex flex-col text-left gap-0.5 min-w-0">
              <span className="truncate">{p.title}</span>
              <span className="text-[12px] text-muted">
                {byId[p.assigneeId].name} · {stateNames[p.status]}
              </span>
            </span>
            <CaretRight className="text-muted ml-auto shrink-0" />
          </button>
        ))}
        {!items.length && <p className="text-sm text-muted">暂无待处理任务</p>}
      </div>
      <div className="detailpart">
        <PanelTitle
          action={
            <button className="textbtn" onClick={() => nav('reports')}>
              收件箱 <CaretRight />
            </button>
          }
        >
          最新汇报
        </PanelTitle>
        {last ? (
          <div className="rounded-xl panel-note px-3.5 py-3">
            <div className="flex items-center gap-2 text-[13px] font-medium mb-2">
              <Avatar m={byId[last.fromId]} size={23} />
              {byId[last.fromId].name}
              <span className="text-muted text-[11px]">项目负责人</span>
            </div>
            <p className="text-muted leading-[1.8] line-clamp-5 text-[13px]">{last.text}</p>
          </div>
        ) : (
          <p className="text-[13px] text-muted">项目负责人还没有提交汇报</p>
        )}
      </div>
    </>
  );
}
function Profile({ m }) {
  const { data, byId, open, select, mutate, readOnly } = useDesk();
  const d = data.departments.find((x) => x.id === m.departmentId);
  const parent = m.kind === 'project' ? null : byId[m.kind === 'lead' ? data.project.leadId : d.leadId];
  const assigned = data.packs.filter((p) => p.assigneeId === m.id);
  const pending = data.packs.filter((p) => p.status === 'review' && p.reviewerId === m.id);
  const sleeping = m.status === 'sleeping';
  return (
    <>
      <div className="detailpart">
        <div className="flex items-center gap-3 mb-3.5">
          <Avatar m={m} size={50} />
          <div className="min-w-0">
            <div className="text-lg font-semibold truncate">{m.name}</div>
            <div className="text-muted text-[13px] truncate">{m.role}</div>
          </div>
          <div className="ml-auto">
            <Status value={m.status} member />
          </div>
        </div>
        <p className="leading-relaxed text-[13px] text-muted">
          {m.description || d?.description || '尚未填写职责'}
        </p>
        <dl className="mt-4">
          <dt>所属部门</dt>
          <dd>{d?.name || '项目组'}</dd>
          <dt>汇报对象</dt>
          <dd>
            {parent ? (
              <button onClick={() => select(parent.id)} className="textbtn">
                {parent.name} <ArrowUpRight />
              </button>
            ) : (
              '你'
            )}
          </dd>
          <dt>推理强度</dt>
          <dd className="mono">{effortLabel[m.effort]}</dd>
          <dt>Codex 会话</dt>
          <dd>
            {m.sessionId ? (
              <>
                <span title={m.sessionId} className="truncate">
                  {data.managed.includes(m.id) ? '应用创建 · ' : ''}
                  {m.sessionId}
                </span>
                <CopyBtn text={m.sessionId} label="复制会话 ID" />
              </>
            ) : (
              '尚未绑定'
            )}
          </dd>
          <dt>成员 ID</dt>
          <dd className="mono">
            {m.id.slice(0, 8)}
            <CopyBtn text={m.id} label="复制成员 ID" />
          </dd>
        </dl>
        {!readOnly && (
          <div className="flex flex-wrap gap-2 mt-4">
            <button className="btn sm" onClick={() => open('person', m.id)}>
              <PencilSimple />
              编辑
            </button>
            <button className="btn sm" onClick={() => open('report', m.id)}>
              <PaperPlaneTilt />
              汇报
            </button>
            {['idle', 'sleeping'].includes(m.status) && (
              <button
                className="btn sm"
                title="只更改成员状态，不会启动或停止 Codex"
                onClick={() =>
                  mutate(
                    'updateMember',
                    { memberId: m.id, status: sleeping ? 'idle' : 'sleeping' },
                    '成员状态已更新',
                  )
                }
              >
                <Moon />
                {sleeping ? '设为空闲' : '休眠'}
              </button>
            )}
          </div>
        )}
      </div>
      {pending.length > 0 && (
        <div className="detailpart">
          <PanelTitle>待此成员验收</PanelTitle>
          {pending.map((p) => (
            <BoxLink key={p.id} p={p} />
          ))}
        </div>
      )}
      <div className="detailpart">
        <PanelTitle
          action={
            !readOnly && (
              <IconButton icon={Plus} label="分配任务" onClick={() => open('pack', '', { assignee: m.id })} />
            )
          }
        >
          负责的任务 <span className="count">{assigned.length}</span>
        </PanelTitle>
        {assigned.length ? (
          assigned.map((p) => <BoxLink p={p} key={p.id} />)
        ) : (
          <p className="text-[13px] text-muted">还没有分配任务</p>
        )}
      </div>
      {d && m.kind === 'lead' && !readOnly && (
        <div className="detailpart flex gap-2">
          <button className="btn sm" onClick={() => open('department', d.id)}>
            编辑部门
          </button>
          <button className="btn sm" onClick={() => open('person', '', { departmentId: d.id })}>
            添加成员
          </button>
        </div>
      )}
    </>
  );
}
function MemberLine({ m, onSelect, top = false }) {
  const { data, member } = useDesk();
  const running = data.packs.find((p) => p.assigneeId === m.id && p.status === 'working');
  const submitted = data.packs.find(
    (p) => p.assigneeId === m.id && ['review', 'rework', 'blocked'].includes(p.status),
  );
  const pack = running || submitted;
  const s = running ? 'working' : m.status;
  return (
    <button
      title={m.name + ' · ' + m.role + (pack ? ' · ' + pack.title : '')}
      aria-pressed={member?.id === m.id}
      className={'member ' + (top ? 'root-employee ' : '') + (member?.id === m.id ? 'selected' : '')}
      onClick={() => onSelect(m.id)}
    >
      <div className="relative shrink-0">
        <Avatar m={m} size={top ? 48 : 38} />
        <i className={'dot absolute ' + s} />
      </div>
      <div className="persontext">
        <strong>
          {m.name}
          {top && <CrownSimple size={16} weight="fill" />}
        </strong>
        <small>{m.role}</small>
      </div>
      <Status member value={s} />
      {pack && (
        <div className={'current-work s-' + pack.status}>
          <span className="truncate">{pack.title}</span>
          {running ? <b className="mono">{running.progress}%</b> : <b>{stateNames[pack.status]}</b>}
          {running && <Progress value={running.progress} />}
        </div>
      )}
    </button>
  );
}
function Department({ dep, onSelect }) {
  const { data, byId, open, readOnly, member } = useDesk(),
    [collapsed, collapse] = useState(false);
  const members = data.members.filter((x) => x.departmentId === dep.id && x.kind === 'worker');
  const Icon = groupIcon(dep.name);
  useLayoutEffect(() => {
    if (member?.departmentId === dep.id && member.kind === 'worker') collapse(false);
  }, [member?.id]);
  return (
    <section className={'dept' + (member?.departmentId === dep.id ? ' focused' : '')}>
      <div className="boss">
        <div className="dept-top">
          <button
            className="flex items-center gap-2 min-w-0 grow"
            aria-expanded={!collapsed}
            title={collapsed ? '展开部门' : '收起部门'}
            onClick={() => collapse(!collapsed)}
          >
            <Icon size={19} weight="duotone" className="depticon shrink-0" />
            <b className="truncate">{dep.name}</b>
            <span className="count">{members.length + 1}</span>
            {collapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
          </button>
          {!readOnly && (
            <>
              <IconButton
                icon={PencilSimple}
                label={'编辑' + dep.name}
                onClick={() => open('department', dep.id)}
              />
              <IconButton
                icon={Plus}
                label={'为' + dep.name + '添加成员'}
                onClick={() => open('person', '', { departmentId: dep.id })}
              />
            </>
          )}
        </div>
        <MemberLine m={byId[dep.leadId]} onSelect={onSelect} />
      </div>
      <div className="dept-body">
        {!collapsed &&
          members.length > 0 &&
          members.map((m) => (
            <div className="twig" key={m.id}>
              <MemberLine m={m} onSelect={onSelect} />
            </div>
          ))}
        {!collapsed && !members.length && !readOnly && (
          <button className="textbtn mx-auto my-3" onClick={() => open('person', '', { departmentId: dep.id })}>
            <Plus />
            添加成员
          </button>
        )}
      </div>
    </section>
  );
}
function MapView({ deps, onSelect, lead }) {
  const { open, readOnly, member } = useDesk();
  const area = useRef(),
    tree = useRef(),
    drag = useRef();
  const [scale, zoom] = useState(null),
    [auto, fit] = useState(1);
  const actual = scale || auto;
  useEffect(() => {
    if (!member) return;
    const frame = requestAnimationFrame(() =>
      tree.current?.querySelector('.member.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [member?.id, actual]);
  useLayoutEffect(() => {
    const measure = () => {
      const el = area.current;
      const w = (el.clientWidth - 46) / tree.current.offsetWidth;
      const h = (el.clientHeight - 36) / tree.current.offsetHeight;
      fit(Math.min(1.16, Math.max(0.82, Math.min(w, h))));
    };
    const ob = new ResizeObserver(measure);
    ob.observe(area.current);
    ob.observe(tree.current);
    measure();
    return () => ob.disconnect();
  }, [deps.length]);
  const n = deps.length;
  return (
    <>
      <div
        ref={area}
        className="canvas-scroll"
        onPointerDown={(e) => {
          if (e.target.closest('button') || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, l: area.current.scrollLeft, t: area.current.scrollTop };
          area.current.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          area.current.scrollTo(d.l + d.x - e.clientX, d.t + d.y - e.clientY);
        }}
        onLostPointerCapture={() => (drag.current = null)}
      >
        <div className="tree-center">
          <div ref={tree} className="tree" style={{ zoom: actual }}>
            <MemberLine m={lead} onSelect={onSelect} top />
            {n > 0 ? (
              <>
                <div className="branches">
                  {deps.map((dep) => (
                    <Department key={dep.id} dep={dep} onSelect={onSelect} />
                  ))}
                </div>
              </>
            ) : (
              <div className="emptydept">
                <p>{readOnly ? '项目中还没有部门' : '先创建部门并指定负责人，再添加成员。'}</p>
                {!readOnly && <Add onClick={() => open('department')}>创建第一个部门</Add>}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="zoomtools floating">
        <IconButton icon={Minus} label="缩小" onClick={() => zoom(Math.max(0.35, actual - 0.1))} />
        <button className="mono" title="恢复原始大小（100%）" onClick={() => zoom(1)}>
          {Math.round(actual * 100)}%
        </button>
        <IconButton icon={Plus} label="放大" onClick={() => zoom(Math.min(1.7, actual + 0.1))} />
        <span className="h-4 border-r border-line mx-1" />
        <IconButton icon={ArrowsOutSimple} label="显示完整架构图" onClick={() => zoom(null)} />
      </div>
    </>
  );
}
export default function Org() {
  const { data, byId, member, select, focusDept, nav } = useDesk();
  const [list, setList] = useState(false),
    [panel, showPanel] = useState(() => window.innerWidth >= 1150);
  useEffect(() => {
    if (member) showPanel(true);
  }, [member?.id]);
  const deps = data.departments.filter((d) => !focusDept || d.id === focusDept);
  const lead = byId[data.project.leadId];
  const onSelect = (id) => {
    select(id);
    showPanel(true);
  };
  const rows = data.members.filter((m) => !focusDept || m.departmentId === focusDept);
  return (
    <div className="org-layout">
      <div className={'map-area ' + (list ? 'as-list' : '')}>
        <div className="map-tools">
          <div className="floating mode-switch">
            {[
              [TreeStructure, '架构图'],
              [Rows, '成员列表'],
            ].map(([I, name], i) => (
              <button key={name} aria-pressed={list === !!i} onClick={() => setList(!!i)}>
                <I size={15} />
                {name}
              </button>
            ))}
          </div>
          <Select
            className="select dept-choice"
            aria-label="查看部门"
            value={focusDept}
            onChange={(e) => nav('org', e.target.value)}
          >
            <option value="">全部部门</option>
            {data.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
          {!panel && (
            <button className="btn ml-auto" onClick={() => showPanel(true)}>
              <Sidebar size={15} />
              项目概览
            </button>
          )}
        </div>
        {list ? (
          <div className="scroll-list">
            <div className="row-table">
              <div className="listrow hd">
                <span>成员</span>
                <span>部门 / 岗位</span>
                <span>推理强度</span>
                <span>状态</span>
              </div>
              {rows.map((m) => (
                <button
                  key={m.id}
                  onClick={() => onSelect(m.id)}
                  className={'listrow ' + (member?.id === m.id ? 'chosen' : '')}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Avatar m={m} />
                    <span className="truncate" title={m.name}>
                      {m.name}
                    </span>
                  </span>
                  <span className="truncate">
                    {deps.find((d) => d.id === m.departmentId)?.name || '项目组'} · {m.role}
                  </span>
                  <span>{effortLabel[m.effort]}</span>
                  <span>
                    <Status member value={m.status} />
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <MapView lead={lead} onSelect={onSelect} deps={deps} />
        )}
      </div>
      {panel && (
        <aside className="inspector">
          <div className="detailtitle">
            <h2>{member ? '成员详情' : '项目概览'}</h2>
            <IconButton
              label={member ? '返回项目概览' : '收起项目概览'}
              icon={X}
              onClick={() => (member ? select('') : showPanel(false))}
            />
          </div>
          <div key={member?.id || 'project'} className="detailscroll appear">
            {member ? <Profile m={member} /> : <Overview />}
          </div>
        </aside>
      )}
    </div>
  );
}
