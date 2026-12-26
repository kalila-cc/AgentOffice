import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  X,
  Check,
  ArrowRight,
  ArrowUUpLeft,
  Pause,
  Play,
  HandPalm,
  PencilSimple,
  TerminalWindow,
  Warning,
  Package,
  Copy,
  Clock,
  ClockClockwise,
} from '@phosphor-icons/react';
import {
  useDesk,
  Select,
  Avatar,
  IconButton,
  CopyBtn,
  BoxLink,
  Status,
  Progress,
  Person,
  time,
  stateNames,
} from './shared';
function Field({
  label,
  name,
  value = '',
  hint,
  placeholder = '',
  required = false,
  area = 0,
  list,
  type = 'text',
  ...props
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required && <i> *</i>}
      </span>
      {list ? (
        <Select className="select" name={name} required={required} defaultValue={value} {...props}>
          {list.map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
        </Select>
      ) : area ? (
        <textarea
          name={name}
          required={required}
          placeholder={placeholder}
          rows={area}
          defaultValue={value}
          maxLength={4000}
          {...props}
        />
      ) : (
        <input
          type={type}
          name={name}
          required={required}
          placeholder={placeholder}
          defaultValue={value}
          maxLength={128}
          {...props}
        />
      )}
      {hint && <small>{hint}</small>}
    </label>
  );
}
function PackageActions({ pack: p }) {
  const { data, readOnly, mutate, notify, run, load, open, close, byId } = useDesk();
  const id = p.id,
    queued = data.queued.find((x) => x.packId === id),
    active = data.running.some((x) => x.packId === id);
  const external = byId[p.assigneeId]?.sessionId && !data.managed.includes(p.assigneeId);
  const pending = p.dependsOn.some((id) => data.packs.find((pk) => pk.id === id)?.status !== 'done');
  const edit = ['todo', 'rework', 'blocked'].includes(p.status);
  async function direct(action) {
    try {
      await window.office.call(action, { packId: id });
      await load();
    } catch (e) {
      notify(e.message, true);
    }
  }
  if (readOnly || p.status === 'done')
    return (
      <button className="btn" onClick={close}>
        关闭
      </button>
    );
  if (queued)
    return (
      <>
        <span className="mr-auto text-muted text-sm">{queued.reason}</span>
        <button className="btn" onClick={() => direct('cancel')}>
          取消排队
        </button>
      </>
    );
  if (active)
    return (
      <>
        <span className="text-muted mr-auto">本机 Codex 正在执行</span>
        <button className="btn danger" onClick={() => open('stop', id)}>
          停止执行
        </button>
      </>
    );
  if (edit)
    return (
      <>
        <button className="btn mr-auto" onClick={() => open('pack', id)}>
          <PencilSimple />
          编辑
        </button>
        <button
          className="btn"
          disabled={pending}
          title={pending ? '请先验收列表中的相关任务' : '只更改任务状态，不会启动 Codex'}
          onClick={() => mutate('startPack', { packId: id }, '已标记为进行中，未启动 Codex')}
        >
          标记为进行中
        </button>
        {!data.demo && !external && (
          <button className="btn primary" onClick={() => run(id)}>
            <TerminalWindow />
            交给 Codex
          </button>
        )}
      </>
    );
  if (p.status === 'working')
    return (
      <>
        <button className="btn mr-auto" onClick={() => open('block', id)}>
          标记为受阻
        </button>
        <button className="btn" onClick={() => open('progress', id)}>
          更新进度
        </button>
        <button className="btn primary" onClick={() => open('submit', id)}>
          提交验收
        </button>
      </>
    );
  return (
    <>
      <button className="btn" onClick={() => open('reject', id)}>
        <ArrowUUpLeft />
        退回修改
      </button>
      <button className="btn primary" onClick={() => open('accept', id)}>
        <Check />
        通过验收
      </button>
    </>
  );
}
function Detail({ p }) {
  const { data, byId, open } = useDesk(),
    external = !data.demo && byId[p.assigneeId].sessionId && !data.managed.includes(p.assigneeId);
  const upcoming = ['todo', 'rework', 'blocked'].includes(p.status);
  return (
    <>
      <div className="flex items-center gap-3 mb-2">
        <Status value={p.status} />
        <span className="mono text-xs">{p.progress}%</span>
        <Progress value={p.progress} />
        <CopyBtn text={p.id} label="复制任务 ID" />
      </div>
      <div className="flex flex-wrap gap-4 items-center text-[13px] mb-5">
        <span className="text-muted">执行人</span>
        <Person id={p.assigneeId} />
        <ArrowRight className="text-muted" />
        <span className="text-muted">验收人</span>
        <Person id={p.reviewerId} />
        <span className="ml-auto subtle">
          {p.workload === 'heavy' ? '高负载 · ' : ''}
          {p.revision ? '已提交第 ' + p.revision + ' 版' : '尚未提交'}
        </span>
      </div>
      {p.feedback && (
        <div className={'note ' + (p.status !== 'done' ? 'warn' : '')}>
          <b>{p.status === 'blocked' ? '受阻原因' : '验收意见'}</b>
          <p>{p.feedback}</p>
        </div>
      )}
      {p.reworkFeedback && (
        <div className="note">
          <b>仍需完成的修改</b>
          <p>{p.reworkFeedback}</p>
        </div>
      )}
      {p.revision >= 3 && p.status === 'rework' && (
        <div className="note warn">这项任务已多次退回。建议先和验收人确认修改要求。</div>
      )}
      <h3>工作内容</h3>
      <p className="longtext">{p.description || '未填写工作说明'}</p>
      <h3>验收标准</h3>
      <p className="longtext">{p.criteria || '尚未指定'}</p>
      {!!p.dependsOn.length && (
        <div className="mb-4">
          <h3>以下任务通过验收后才能开始</h3>
          {p.dependsOn.map((x) => (
            <BoxLink key={x} p={data.packs.find((a) => a.id === x)} />
          ))}
        </div>
      )}
      {p.output && (
        <>
          <h3>第 {p.revision} 版交付内容</h3>
          <p className="longtext">{p.output}</p>
        </>
      )}
      {upcoming && !data.queued.some((q) => q.packId === p.id) && !data.running.some((r) => r.packId === p.id) && (
        <div className="note">
          {data.demo
            ? '示例项目可以手动更新进度、提交成果和验收，不会启动 Codex。'
            : external
              ? '请在执行人已绑定的 Codex 会话中继续工作。这里可以手动记录进度。'
              : '「标记为进行中」只更改状态并占用一个工作名额。要让 Codex 执行任务，请点「交给 Codex」，选择工作文件夹并确认授权。'}
        </div>
      )}
      <details>
        <summary>工作记录</summary>
        {data.events
          .filter((e) => e.packId === p.id)
          .map((e) => (
            <div key={e.id} className="py-2 border-b border-line">
              <small className="subtle">{time(e.createdAt)}</small>
              <p className="whitespace-pre-wrap break-words text-[13px]">{e.text}</p>
            </div>
          ))}
      </details>
    </>
  );
}
export default function Modal() {
  const { data, byId, modal, open, close, write, load, toast, setContextId } = useDesk();
  const { project, departments, members, packs } = data;
  const { type: t, id } = modal;
  const m = byId[id],
    d = departments.find((d) => d.id === id);
  const p = packs.find((p) => p.id === id),
    projectId = project.id,
    edit = !!id;
  const [assignee, pick] = useState(
    p?.assigneeId || modal.assignee || members.find((x) => x.kind === 'worker')?.id || project.leadId,
  );
  const [from, choose] = useState(m?.id || project.leadId);
  const [reviewRevision] = useState(p?.revision);
  const [error, warn] = useState(''),
    [busy, wait] = useState(false);
  const ref = useRef();
  const personOptions = members.map((x) => [x.id, x.name + ' · ' + x.role]);
  const label = {
    context: edit ? '编辑条目' : '新建条目',
    project: edit ? '编辑项目' : '新建项目',
    department: edit ? '编辑部门' : '新建部门',
    person: edit ? '编辑成员' : '添加成员',
    pack: edit ? '编辑任务' : '新建任务',
    archive: '归档项目',
    stop: '停止本次执行',
    view: p?.title,
    report: '提交汇报',
    progress: '更新进度',
    submit: '提交验收',
    block: '标记为受阻',
    accept: '通过验收',
    reject: '退回修改',
  }[t];
  const back = () => (p && t !== 'view' ? open('view', p.id) : close());
  const assigned = byId[assignee];
  function boss(x) {
    return x.kind === 'project'
      ? '你'
      : byId[x.kind === 'lead' ? project.leadId : departments.find((v) => v.id === x.departmentId)?.leadId]?.name;
  }
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    if (t !== 'view') el.querySelector('input:not([type=checkbox]),textarea,select')?.focus();
    return () => el.close();
  }, []);
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget),
      fields = Object.fromEntries(f.entries());
    wait(true);
    warn('');
    try {
      switch (t) {
        case 'context': {
          const result = await write(
            'saveContext',
            {
              projectId,
              title: fields.title,
              content: fields.content,
              source: fields.source,
              ...(edit
                ? { contextId: id, expectedVersion: modal.entry.version }
                : fields.departmentId
                  ? { departmentId: fields.departmentId }
                  : {}),
            },
            '共享上下文已保存',
          );
          setContextId(result.id);
          break;
        }
        case 'project':
          await write(
            edit ? 'updateProject' : 'createProject',
            { ...fields, maxActive: +fields.maxActive, ...(edit ? { projectId } : {}) },
            edit ? '项目已更新' : '项目已创建，负责人已添加',
          );
          break;
        case 'department':
          await write(
            edit ? 'updateDepartment' : 'createDepartment',
            { ...fields, ...(edit ? { departmentId: id } : { projectId }) },
            edit ? '部门已更新' : '部门已创建，负责人已添加',
          );
          break;
        case 'person':
          await write(edit ? 'updateMember' : 'createMember', { ...fields, ...(edit ? { memberId: id } : {}) });
          break;
        case 'pack': {
          const result = await write(
            edit ? 'updatePack' : 'createPack',
            { ...fields, ...(edit ? { packId: id } : { projectId }), dependsOn: f.getAll('dependsOn') },
            edit ? '任务已更新' : '任务已创建',
          );
          return open('view', result.id);
        }
        case 'report':
          await write(
            'report',
            fields,
            byId[from].kind === 'project' ? '汇报已发送到你的收件箱' : '汇报已发送给' + boss(byId[from]),
          );
          break;
        case 'archive':
          await write('updateProject', { projectId, archived: true }, '项目已归档');
          break;
        case 'stop':
          await window.office.call('stop', { packId: id });
          await load();
          return open('view', id);
        case 'progress':
          await write('progressPack', { packId: id, progress: +fields.progress, note: fields.note }, '进度已更新');
          return open('view', id);
        case 'block':
          await write('blockPack', { packId: id, ...fields }, '已标记为受阻，可在问题解决后继续');
          return open('view', id);
        case 'submit':
          await write('submitPack', { packId: id, ...fields }, '已提交验收');
          return open('view', id);
        case 'accept':
        case 'reject':
          await write(
            'reviewPack',
            { packId: id, accept: t === 'accept', expectedRevision: reviewRevision, ...fields },
            t === 'accept' ? '已通过验收' : '已退回给「' + byId[p.assigneeId].name + '」修改',
          );
          return open('view', id);
        default:
          return;
      }
      close();
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  const wide = t === 'view' || t === 'pack' || t === 'context';
  return (
    <motion.dialog
      ref={ref}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      aria-label={label}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onClick={(e) => {
        if (e.target === ref.current) back();
      }}
    >
      <form onSubmit={submit}>
        <div className="modal-title">
          <h2>{label}</h2>
          <IconButton icon={X} label="关闭对话框" onClick={back} />
        </div>
        <div className="modal-body">
          {t === 'view' && p && <Detail p={p} />}
          {t === 'context' && (
            <>
              <Field
                name="title"
                label="标题"
                required
                maxLength={100}
                value={modal.entry?.title}
                placeholder="例如，提交前的自检清单"
              />
              {!edit && (
                <Field
                  name="departmentId"
                  label="适用范围"
                  list={[['', '整个项目'], ...departments.map((d) => [d.id, d.name])]}
                />
              )}
              <Field
                name="content"
                label="正文"
                required
                area={9}
                maxLength={6000}
                value={modal.entry?.content}
                placeholder="写下适用条件、具体做法和验收方法。"
                hint="请勿填写密钥、凭据或私人信息。每条最多 6000 字。"
              />
              <Field
                name="source"
                label="来源（选填）"
                maxLength={400}
                value={modal.entry?.source}
                placeholder="例如，工程内的文档路径或决策日期"
                hint="仅记录出处，不会自动读取文件。"
              />
            </>
          )}
          {['project', 'department'].includes(t) && (
            <>
              <Field
                name="name"
                label={t === 'project' ? '项目名称' : '部门名称'}
                value={edit ? (d || project).name : ''}
                required
                placeholder={t === 'project' ? '例如，山谷探险' : '例如，美术部'}
              />
              {!edit && (
                <div className="pair">
                  <Field
                    name="leadName"
                    label="负责人姓名或昵称"
                    placeholder={t === 'project' ? '例如，青禾' : '例如，知夏'}
                  />
                  <Field name="sessionId" label="负责人的会话 ID" placeholder="选填，可稍后绑定" maxLength={256} />
                </div>
              )}
              <Field
                area={3}
                name="description"
                label={t === 'project' ? '项目目标' : '部门职责'}
                value={edit ? (d || project).description : ''}
                placeholder={
                  t === 'project' ? '项目要完成什么？最终要交付哪些成果？' : '这个部门负责哪些工作？需要交付什么？'
                }
              />
              {t === 'project' && (
                <Field
                  type="number"
                  min={1}
                  max={100}
                  name="maxActive"
                  label="最多同时工作的人数"
                  value={edit ? project.maxActive : 4}
                  required
                  hint="这项设置只影响当前项目。高负载任务还受整台电脑的资源限制。"
                />
              )}
            </>
          )}
          {t === 'person' && (
            <>
              <div className="pair">
                <Field name="name" label="成员姓名或昵称" required value={m?.name} placeholder="例如，阿澈" />
                <Field name="role" label="岗位" required value={m?.role} placeholder="例如，角色设计师" />
              </div>
              <div className="pair">
                {(!m || m.kind === 'worker') && (
                  <Field
                    name="departmentId"
                    label="所属部门"
                    list={departments.map((d) => [d.id, d.name])}
                    value={m?.departmentId || modal.departmentId || departments[0]?.id}
                  />
                )}
                <Field
                  name="effort"
                  label="推理强度"
                  hint="仅对「交给 Codex」启动的任务生效。"
                  value={m?.effort || 'xhigh'}
                  list={[
                    ['medium', '中等 · 整理信息'],
                    ['high', '高 · 规划与验收'],
                    ['xhigh', '极高 · 复杂任务'],
                  ]}
                />
              </div>
              <Field
                name="sessionId"
                maxLength={256}
                label="Codex 会话 ID"
                value={m?.sessionId}
                placeholder="选填，可粘贴已有的会话 ID"
                hint="每个会话只能绑定一名成员。首次使用「交给 Codex」请留空。清空 ID 可解除绑定，工作记录仍会保留。"
              />
              <Field
                area={3}
                label="岗位职责"
                name="description"
                value={m?.description}
                placeholder="这个岗位要交付什么？需要与谁配合？"
              />
            </>
          )}
          {t === 'pack' && (
            <>
              <Field
                name="title"
                label="任务名称"
                hint="一项任务交付一份能独立验收的成果，相关步骤不用拆开。"
                required
                maxLength={256}
                placeholder="例如，制作剑士全套动作素材"
                value={p?.title}
              />
              <div className="pair">
                <Field
                  name="assigneeId"
                  label="执行人"
                  list={p?.revision ? personOptions.filter(([key]) => key !== p.reviewerId) : personOptions}
                  hint={p?.revision ? '返工由原执行人负责。只有确需交接时才更换，验收人不能接手。' : undefined}
                  value={assignee}
                  onChange={(e) => pick(e.target.value)}
                />
                <Field
                  key={assignee}
                  name="reviewerId"
                  label="验收人"
                  list={[['', '默认 · ' + boss(assigned)], ...personOptions.filter((x) => x[0] !== assignee)]}
                  value={p?.assigneeId === assignee ? p?.reviewerId || '' : ''}
                />
              </div>
              <Field
                area={3}
                name="description"
                label="工作内容"
                value={p?.description}
                placeholder="写清要交付的成果和范围，具体步骤由执行人安排。"
              />
              <Field
                area={2}
                name="criteria"
                label="验收标准"
                value={p?.criteria}
                placeholder="例如，包含待机、奔跑、攻击和受击动作，能在引擎中正常播放。"
              />
              <Field
                name="workload"
                label="预计资源占用"
                value={p?.workload || 'normal'}
                list={[
                  ['normal', '常规 · 写代码、整理资料、分析问题'],
                  ['heavy', '高负载 · 渲染、完整编译、批量转码'],
                ]}
                hint="应用会根据电脑负载，限制所有项目同时运行的高负载任务数。"
              />
              {packs.some((x) => x.id !== id) && (
                <details open={!!p?.dependsOn.length}>
                  <summary>哪些任务要先通过验收？（可选）</summary>
                  {packs
                    .filter((x) => x.id !== id)
                    .map((x) => (
                      <label className="checkline py-1.5" key={x.id}>
                        <input
                          type="checkbox"
                          name="dependsOn"
                          value={x.id}
                          defaultChecked={p?.dependsOn.includes(x.id)}
                        />
                        {x.title}
                        <Status value={x.status} />
                      </label>
                    ))}
                </details>
              )}
            </>
          )}
          {t === 'report' && (
            <>
              <Field
                name="fromId"
                label="汇报人"
                value={from}
                list={personOptions}
                onChange={(e) => choose(e.target.value)}
              />
              <div className="note">
                {byId[from].kind === 'project' ? (
                  '项目负责人的汇报会直接发到你的收件箱。'
                ) : (
                  <>只发给直属负责人「{boss(byId[from])}」，由负责人汇总后再上报。</>
                )}
              </div>
              <Field
                name="level"
                label="汇报级别"
                value="normal"
                list={[
                  ['normal', '普通 · 同一天的汇报合并显示'],
                  ['important', '重要 · 单独列出'],
                  ['urgent', '紧急 · 优先显示'],
                ]}
              />
              <Field
                area={6}
                name="text"
                label="汇报摘要"
                required
                value={modal.digest}
                placeholder="完成了什么？遇到什么问题？需要收件人做什么？"
              />
            </>
          )}
          {p && !['view', 'pack'].includes(t) && (
            <div className="note">
              {p.title} · {byId[p.assigneeId]?.name}
            </div>
          )}
          {t === 'progress' && (
            <>
              <Field
                label="完成进度（0–99%）"
                hint="验收通过后，进度自动变为 100%。"
                type="number"
                name="progress"
                required
                min={0}
                max={99}
                value={p.progress}
              />
              <Field
                area={3}
                label="进度备注"
                name="note"
                placeholder="记录这次完成的内容。这里的更新不会自动发给上级。"
              />
            </>
          )}
          {t === 'submit' && (
            <Field
              area={6}
              name="output"
              label="交付说明"
              maxLength={60000}
              required
              placeholder="写明成果位置、验证结果和待确认事项。"
            />
          )}
          {t === 'block' && (
            <Field
              area={4}
              name="reason"
              label="遇到了什么问题？"
              placeholder="说明原因，以及恢复工作需要哪些条件。"
              required
            />
          )}
          {['accept', 'reject'].includes(t) && (
            <Field
              area={4}
              name="feedback"
              label={t === 'reject' ? '修改要求' : '验收意见'}
              hint={
                t === 'reject'
                  ? '原任务将退回给「' + byId[p.assigneeId].name + '」修改，进度重置为 0%。请等对方提交新版后复验。'
                  : '通过后，任务进度将变为 100%。'
              }
              required={t === 'reject'}
              placeholder={t === 'reject' ? '写明问题位置、实际表现和复验标准。' : '填写检查结果或给执行人的反馈。'}
            />
          )}
          {t === 'archive' && (
            <p>归档后只能查看「{project.name}」。如需继续编辑，请在「项目列表」的「已归档」中恢复项目。</p>
          )}
          {t === 'stop' && <p>停止后，任务会标记为受阻。Codex 已写入的文件会保留，请在继续前检查工作文件夹。</p>}
        </div>
        {(error || toast?.bad) && (
          <p role="alert" className="form-error">
            {error || toast?.text}
          </p>
        )}
        <div className="modal-footer">
          {t === 'view' && p ? (
            <PackageActions pack={p} />
          ) : (
            <>
              <button type="button" className="btn" onClick={back}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy
                  ? '正在保存…'
                  : {
                      project: '保存项目',
                      department: '保存部门',
                      person: '保存成员',
                      pack: '保存任务',
                      report: '提交汇报',
                      context: '保存条目',
                    }[t] || label}
              </button>
            </>
          )}
        </div>
      </form>
    </motion.dialog>
  );
}
