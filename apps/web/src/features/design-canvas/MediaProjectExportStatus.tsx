/**
 * [INPUT]: 依赖共享导出任务的状态键、窗口语言、画布标题行尺寸及结果定位回调。
 * [OUTPUT]: 在容器外展示真实导出进度、保存状态、完成结果与失败重试菜单；仅本机窗口提供文件位置入口。
 * [POS]: 未选中工程的标题旁、单选工程的工具栏内的独立订阅者，不进入播放器或拦截悬浮预览。
 * 使用当前语言显示片段名与失败原因，重试须显式触发。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { cancelMediaProjectExport, dismissMediaProjectExport, mediaProjectExportKey, mediaProjectExportLabelKey, retainMediaProjectExportStatus, retryMediaProjectExport, useMediaProjectExportJobs } from './media-project-export-jobs'
import './media-project-export-status.css'

export function MediaProjectExportStatus({ sessionId, nodeId, availableWidth, onLocateResult }: { sessionId: string; nodeId: string; availableWidth: number; onLocateResult(nodeId: string): void }) {
  const { t, i18n } = useTranslation()
  const job = useMediaProjectExportJobs(state => state.jobs[mediaProjectExportKey(sessionId, nodeId)])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!job) setOpen(false)
    else if (open && job.status !== 'running') retainMediaProjectExportStatus(sessionId, nodeId)
  }, [job?.id, job?.status, open, sessionId, nodeId])
  if (!job) return null
  const running = job.status === 'running', percent = Math.round(job.progress.progress * 100)
  const compact = availableWidth < 260, tiny = availableWidth < 110
  const label = t(mediaProjectExportLabelKey(job, true))
  const percentText = job.progress.progress.toLocaleString(i18n.language, { style: 'percent' })
  const detail = running ? label + ' · ' + percentText : label
  const error = job.errorKey ? t(job.errorKey, job.errorValues) : job.error
  const visibleLabel = compact && running ? t(job.writing ? 'mediaExport.compactWrite' : 'mediaExport.compactExport') : label
  return <div className={`media-project-export-status is-${job.status}${compact ? ' is-compact' : ''}${tiny ? ' is-tiny' : ''}`} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger className="media-project-export-status-trigger" aria-label={running ? t('mediaExport.viewProgress', { state: label, percent: percentText }) : t('mediaExport.viewJob', { state: label })} title={error || detail}>
        <span className={`media-project-export-status-icon${running ? ' is-spinning' : ''}`} aria-hidden="true">{job.status === 'succeeded' ? <svg viewBox="0 0 12 12"><path d="m2 6 2.5 2.5L10 3" /></svg> : job.status === 'failed' ? '!' : null}</span>
        <span className="media-project-export-status-label">{visibleLabel}</span>
        {running && <strong>{percentText}</strong>}
        <svg className="media-project-export-status-more" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="13" cy="8" r="1" /></svg>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="media-project-export-status-menu" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <div className="media-project-export-status-details"><strong>{job.title || t(job.projectKind === 'audio' ? 'mediaExport.audioProject' : 'mediaExport.videoProject')}</strong><span>{job.format.toUpperCase()}{job.format === 'wav' ? '' : ` · ${job.width.toLocaleString(i18n.language, { useGrouping: false })} × ${job.height.toLocaleString(i18n.language, { useGrouping: false })}`} · {job.destination === 'local' ? t('mediaExport.toFile') : t('mediaExport.toCanvas')}</span><span>{detail}</span></div>
        {error && <p className="media-project-export-status-error" role="alert" dir="auto">{error}</p>}
        <DropdownMenuSeparator />
        {running ? <DropdownMenuItem disabled={Boolean(job.writing)} variant="destructive" onClick={() => cancelMediaProjectExport(sessionId, nodeId)}>{job.writing ? t('mediaExport.waitForWrite') : t('mediaExport.cancel')}</DropdownMenuItem> : <>
          {job.status === 'failed' && <DropdownMenuItem onClick={() => void retryMediaProjectExport(sessionId, nodeId)}>{t('mediaExport.retry')}</DropdownMenuItem>}
          {job.filePath && host.kind === 'electron' && windowTarget()?.transport !== 'relay' && <DropdownMenuItem onClick={() => void host.revealInFolder(job.filePath!).catch(error => notifyError(error, t('mediaExport.revealFailed')))}>{t('mediaExport.showFile')}</DropdownMenuItem>}
          {job.resultNodeId && <DropdownMenuItem onClick={() => onLocateResult(job.resultNodeId!)}>{t('mediaExport.findResult')}</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => dismissMediaProjectExport(sessionId, nodeId)}>{t('mediaExport.dismiss')}</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    {running && <span className="media-project-export-status-progress" role="progressbar" aria-label={t('mediaExport.progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={label + ' ' + percentText}><i style={{ transform: `scaleX(${job.progress.progress})` }} /></span>}
  </div>
}
