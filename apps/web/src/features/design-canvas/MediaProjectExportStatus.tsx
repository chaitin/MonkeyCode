/**
 * [INPUT]: 依赖共享导出任务、画布标题行尺寸及结果定位回调。
 * [OUTPUT]: 在容器外展示真实导出进度、保存状态、完成结果与失败重试菜单；仅本机窗口提供文件位置入口。
 * [POS]: 未选中工程的标题旁、单选工程的工具栏内的独立订阅者，不进入播放器或拦截悬浮预览。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { cancelMediaProjectExport, dismissMediaProjectExport, mediaProjectExportKey, mediaProjectExportLabel, retainMediaProjectExportStatus, retryMediaProjectExport, useMediaProjectExportJobs } from './media-project-export-jobs'
import './media-project-export-status.css'

export function MediaProjectExportStatus({ sessionId, nodeId, availableWidth, onLocateResult }: { sessionId: string; nodeId: string; availableWidth: number; onLocateResult(nodeId: string): void }) {
  const job = useMediaProjectExportJobs(state => state.jobs[mediaProjectExportKey(sessionId, nodeId)])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!job) setOpen(false)
    else if (open && job.status !== 'running') retainMediaProjectExportStatus(sessionId, nodeId)
  }, [job?.id, job?.status, open, sessionId, nodeId])
  if (!job) return null
  const running = job.status === 'running', percent = Math.round(job.progress.progress * 100)
  const compact = availableWidth < 260, tiny = availableWidth < 110
  const label = mediaProjectExportLabel(job, true)
  const visibleLabel = compact && running ? job.writing ? '写入中' : '导出中' : label
  return <div className={`media-project-export-status is-${job.status}${compact ? ' is-compact' : ''}${tiny ? ' is-tiny' : ''}`} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger className="media-project-export-status-trigger" aria-label={`${label}${running ? ` ${percent}%` : ''}，查看导出任务`} title={job.error || `${label}${running ? ` · ${percent}%` : ''}`}>
        <span className={`media-project-export-status-icon${running ? ' is-spinning' : ''}`} aria-hidden="true">{job.status === 'succeeded' ? <svg viewBox="0 0 12 12"><path d="m2 6 2.5 2.5L10 3" /></svg> : job.status === 'failed' ? '!' : null}</span>
        <span className="media-project-export-status-label">{visibleLabel}</span>
        {running && <strong>{percent}%</strong>}
        <svg className="media-project-export-status-more" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="13" cy="8" r="1" /></svg>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="media-project-export-status-menu" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <div className="media-project-export-status-details"><strong>{job.title}</strong><span>{job.format.toUpperCase()}{job.format === 'wav' ? '' : ` · ${job.width} × ${job.height}`} · {job.destination === 'local' ? '导出到本地' : '导出到画布'}</span><span>{label}{running ? ` · ${percent}%` : ''}</span></div>
        {job.error && <p className="media-project-export-status-error" role="alert">{job.error}</p>}
        <DropdownMenuSeparator />
        {running ? <DropdownMenuItem disabled={Boolean(job.writing)} variant="destructive" onClick={() => cancelMediaProjectExport(sessionId, nodeId)}>{job.writing ? '正在写入，请稍候' : '取消导出'}</DropdownMenuItem> : <>
          {job.status === 'failed' && <DropdownMenuItem onClick={() => void retryMediaProjectExport(sessionId, nodeId)}>重试导出</DropdownMenuItem>}
          {job.filePath && host.kind === 'electron' && windowTarget()?.transport !== 'relay' && <DropdownMenuItem onClick={() => void host.revealInFolder(job.filePath!).catch(error => notifyError(error, '打开文件位置失败'))}>打开文件位置</DropdownMenuItem>}
          {job.resultNodeId && <DropdownMenuItem onClick={() => onLocateResult(job.resultNodeId!)}>定位导出结果</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => dismissMediaProjectExport(sessionId, nodeId)}>关闭提示</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    {running && <span className="media-project-export-status-progress" role="progressbar" aria-label="媒体工程后台导出进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${label} ${percent}%`}><i style={{ transform: `scaleX(${job.progress.progress})` }} /></span>}
  </div>
}
