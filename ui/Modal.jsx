import React, { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { TaskWaits } from './WaitMap';
import { X, ArrowRight } from '@phosphor-icons/react';
import { useDesk, Status, Progress, CopyBtn, Person, BoxLink, time, IconButton, phaseNames } from './shared';

function Detail({ p }) {
  const { data } = useDesk();
  return (
    <>
      <div className="flex items-center gap-3 mb-2">
        <Status value={p.status} task={p} />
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
          {p.workload === 'heavy' ? '高负载 · ' : p.phase ? '普通负载 · ' : ''}
          {p.revision ? '已提交第 ' + p.revision + ' 版' : '尚未提交'}
        </span>
      </div>
      <TaskWaits task={p} />
      {p.phase && (
        <div className="mb-5" data-testid="task-phases">
          <div className="flex items-center gap-2 flex-wrap text-[13px]">
            <b>任务阶段</b>
            <span className="text-muted">{p.phases.indexOf(p.phase) + 1} / {p.phases.length}</span>
          </div>
          <ol className="flex gap-2 flex-wrap mt-2 items-center text-xs text-muted">
            {p.phases.map((stage, i) => (
              <li key={stage} className="inline-flex items-center gap-2">
                {i > 0 && <ArrowRight size={12} aria-hidden />}
                <span aria-current={p.phase === stage ? 'step' : undefined} className={p.phase === stage ? 'sample' : ''}>
                  {phaseNames[stage]}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {p.feedback && (
        <div className={'note ' + (p.status !== 'done' ? 'warn' : '')}>
          <b>{p.scopeRequestId ? '待主管确认范围' : p.status === 'blocked' ? '受阻原因' : '验收意见'}</b>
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
        <div className="note warn">这项任务已多次退回，正在等待修改。</div>
      )}
      <h3>工作内容</h3>
      <p className="longtext">{p.description || '未填写工作说明'}</p>
      {p.writeScope && (
        <>
          <h3>可修改范围</h3>
          <p className="longtext">{p.writeScope}</p>
          <h3>只读范围</h3>
          <p className="longtext">{p.readOnlyScope}</p>
        </>
      )}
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
  const { taskId, data, close } = useDesk();
  const p = data.packs.find((pack) => pack.id === taskId);
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, []);
  if (!p) return null;
  return (
    <motion.dialog
      ref={ref}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      aria-label={p.title}
      className="wide"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="task-detail">
        <div className="modal-title">
          <h2>{p.title}</h2>
          <IconButton icon={X} label="关闭对话框" onClick={close} />
        </div>
        <div className="modal-body">
          <Detail p={p} />
        </div>
      </div>
    </motion.dialog>
  );
}
