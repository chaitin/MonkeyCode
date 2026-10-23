/**
 * [INPUT]: 依赖会话任务、调用方动作、翻译与共享按钮组件。
 * [OUTPUT]: 提供 TaskList、可复制的任务输出与任务时长格式化。
 * [POS]: 子任务弹层的列表；按类型分组并轮询展开的后台命令输出。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Robot01Icon, StopIcon, TerminalIcon } from '@hugeicons/core-free-icons'
import type { SessionTask } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { notifyError } from '@/shared/notify-error'
import './task-list.css'

// 会话发起的子代理和后台命令的列表，按类型分节、节内运行中的在前：会话页头的“子任务”入口用它。
// 纯展示，数据和动作由上层传进来；子代理行打开子会话记录，后台命令能看实时输出、能停止。

/** 运行中的命令输出每隔这么久刷一次 */
const OUTPUT_REFRESH_MS = 2000

export interface TaskListProps {
  tasks: SessionTask[]
  active: boolean
  onOpenAgent(sessionId: string): void
  onStop(task: SessionTask): Promise<void>
  /** 读后台命令的输出；返回 undefined 表示引擎里已经没有它 */
  loadOutput(taskId: string): Promise<string | undefined>
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const byRunningThenRecent = (a: SessionTask, b: SessionTask) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt

export function TaskList({ tasks, active, onOpenAgent, onStop, loadOutput }: TaskListProps) {
  const { t } = useTranslation()
  const running = tasks.filter((task) => task.status === 'running')
  const groups = (['agent', 'process'] as const).map((type) => ({ type, items: tasks.filter((task) => task.type === type).sort(byRunningThenRecent) }))
  // 运行中的任务每秒重算耗时
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active || !running.length) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [active, running.length])
  if (!tasks.length) return <div className="task-list-empty">{t('tasks.empty')}</div>
  return (
    <div className="task-list">
      {groups.map(({ type, items }) =>
        items.length ? (
          <section key={type} className="task-list-group" aria-label={t('tasks.groups.' + type)}>
            <h3 className="task-list-heading">{t('tasks.groups.' + type)}</h3>
            <ul className="task-list-items">
              {items.map((task) => (
                <TaskRow key={task.type + ':' + task.id} task={task} active={active} onOpenAgent={onOpenAgent} onStop={onStop} loadOutput={loadOutput} />
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  )
}

function TaskRow({ task, active, onOpenAgent, onStop, loadOutput }: { task: SessionTask; active: boolean } & Pick<TaskListProps, 'onOpenAgent' | 'onStop' | 'loadOutput'>) {
  const { t } = useTranslation()
  const [showOutput, setShowOutput] = useState(false)
  const [output, setOutput] = useState<{ text?: string; failed?: boolean } | null>(null)
  const [stopping, setStopping] = useState(false)
  const running = task.status === 'running'
  const process = task.type === 'process'
  // 上层是内联箭头函数，每次渲染都换身份，而读一次输出又会更新 store 把上层重渲染一遍。把它挂在 ref 上：
  // 轮询的生命周期只由面板开合、任务身份和运行状态决定，不能因为回调换了身份就重启——否则 cleanup 会把
  // current 置 false 吃掉还在路上的那次结果，输出永远停在“正在读取输出…”，而重启又立刻再读一次，空转不停。
  const latest = useRef(loadOutput)
  useEffect(() => { latest.current = loadOutput })
  // 输出面板打开时读一次；命令还在跑就定时刷新
  useEffect(() => {
    if (!showOutput || !process || !active) return
    let current = true
    // 一次读取可能比刷新间隔还慢（输出大或引擎忙），迟到的旧快照不能盖掉新的
    let seq = 0
    const read = () => {
      const mine = ++seq
      return latest.current(task.id).then(
        (text) => { if (current && mine === seq) setOutput({ text }) },
        () => { if (current && mine === seq) setOutput({ failed: true }) },
      )
    }
    void read()
    const timer = running ? setInterval(() => void read(), OUTPUT_REFRESH_MS) : undefined
    return () => {
      current = false
      if (timer) clearInterval(timer)
    }
  }, [showOutput, process, active, running, task.id])
  const duration = formatDuration((task.finishedAt ?? Date.now()) - task.startedAt)
  const stop = () => {
    setStopping(true)
    onStop(task)
      .catch((error: unknown) => notifyError(error, t('tasks.stopFailed')))
      .finally(() => setStopping(false))
  }
  return (
    <li className="task-list-item" data-type={task.type} data-status={task.status}>
      <div className="task-list-row">
        <span className="task-list-icon" aria-hidden="true">
          {running ? <Spinner /> : <HugeiconsIcon icon={task.type === 'agent' ? Robot01Icon : TerminalIcon} size={14} strokeWidth={1.6} />}
        </span>
        <div className="task-list-main">
          <div className="task-list-subject" title={task.command ?? task.subject}>{task.subject}</div>
          <div className="task-list-meta">
            {task.background && task.type === 'agent' && <span>{t('tasks.background')}</span>}
            <span className="task-list-status" data-status={task.status}>{t('tasks.status.' + task.status)}{task.ready && running ? ` · ${t('tasks.status.ready')}` : ''}</span>
            <span>{duration}</span>
            {task.exitCode !== undefined && <span>{t('tasks.exitCode', { code: task.exitCode })}</span>}
          </div>
        </div>
        <div className="task-list-actions">
          {task.type === 'agent' && task.sessionId && (
            <Button type="button" variant="ghost" size="xs" onClick={() => onOpenAgent(task.sessionId!)}>
              {t('tasks.open')}
              <HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" />
            </Button>
          )}
          {process && (
            <Button type="button" variant="ghost" size="xs" aria-expanded={showOutput} onClick={() => setShowOutput((value) => !value)}>
              {t(showOutput ? 'tasks.hideOutput' : 'tasks.output')}
            </Button>
          )}
          {running && (process || (task.type === 'agent' && task.background && task.sessionId)) && (
            <Button type="button" variant="ghost" size="xs" disabled={stopping} aria-label={t('tasks.stop')} title={t('tasks.stop')} onClick={stop}>
              <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />
              {t('tasks.stop')}
            </Button>
          )}
        </div>
      </div>
      {showOutput && process && (
        <pre className="task-list-output select-text" data-failed={output?.failed || undefined}>
          {output === null ? t('tasks.loadingOutput') : output.failed ? t('tasks.outputFailed') : output.text || t('tasks.noOutput')}
        </pre>
      )}
    </li>
  )
}
