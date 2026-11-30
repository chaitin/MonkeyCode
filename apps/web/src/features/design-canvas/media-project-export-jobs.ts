/**
 * [INPUT]: 依赖工程快照、编码器、调色和字体失败原因、本地保存与画布导入回调。
 * [OUTPUT]: 提供页面生命周期之外的导出任务、进度、显式取消、重试及完成状态；任务保存结果标识，窗口在渲染时翻译。
 * [POS]: 工程页与画布外部状态标签共用的客户端任务所有者；离开路由不取消，关闭应用不保证续传。
 * 失败任务保留词条与原始插值，界面换语时不重跑任务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MediaExportError } from '@/shared/media-export-error'
import { ColorGradingError } from './color-grading'
import { MediaProjectFontError } from './media-project-fonts'
import { create } from 'zustand'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { downloadMediaProject, exportMediaProjectVideo, exportMediaProjectWav, type MediaProjectExportProgress } from './media-project-export'
import type { MediaProjectExportChoice, MediaProjectExportDestination } from './MediaProjectExportDialog'

export type MediaProjectCanvasExport = (blob: Blob, format: MediaProjectExportChoice['format'], size: { width: number; height: number }, durationMs: number, signal: AbortSignal) => Promise<void | { nodeId?: string }>
interface ExportPlan {
  sessionId: string; designPath: string; node: MediaProjectCanvasNode
  untitledName: string; destination: MediaProjectExportDestination; choice: MediaProjectExportChoice
  onExportToCanvas?: MediaProjectCanvasExport
}
export interface MediaProjectExportJob {
  id: string; sessionId: string; nodeId: string; title: string; projectKind: MediaProjectCanvasNode['projectKind']
  destination: MediaProjectExportDestination; format: MediaProjectExportChoice['format']; width: number; height: number
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  progress: MediaProjectExportProgress; writing?: MediaProjectExportDestination
  errorValues?: MediaExportError['values']
  error?: string; errorKey?: MediaExportError['key'] | 'mediaExport.needProjectPage' | 'mediaExport.failed' | `mediaInspector.textStyle.${MediaProjectFontError['reason']}` | `grading.errors.${ColorGradingError['reason']}`; completion?: 'added' | 'saved' | 'downloading'; filePath?: string; resultNodeId?: string
}
export const mediaProjectExportKey = (sessionId: string, nodeId: string) => JSON.stringify([sessionId, nodeId])
export const useMediaProjectExportJobs = create<{ jobs: Record<string, MediaProjectExportJob> }>(() => ({ jobs: {} }))
const controllers = new Map<string, AbortController>()
const plans = new Map<string, ExportPlan>()
const dismissTimers = new Map<string, { view: Window; timer: number }>()
let warningWindow: Window | undefined
const warnBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }

function syncUnloadWarning() {
  const active = Object.values(useMediaProjectExportJobs.getState().jobs).some(job => job.status === 'running')
  if (active && !warningWindow && typeof window !== 'undefined') {
    warningWindow = window
    warningWindow.addEventListener('beforeunload', warnBeforeUnload)
  } else if (!active && warningWindow) {
    warningWindow.removeEventListener('beforeunload', warnBeforeUnload)
    warningWindow = undefined
  }
}
function clearDismissTimer(key: string) {
  const entry = dismissTimers.get(key)
  if (entry) entry.view.clearTimeout(entry.timer)
  dismissTimers.delete(key)
}
function updateJob(key: string, id: string, patch: Partial<MediaProjectExportJob>) {
  useMediaProjectExportJobs.setState(state => {
    const current = state.jobs[key]
    return current?.id === id ? { jobs: { ...state.jobs, [key]: { ...current, ...patch } } } : state
  })
  syncUnloadWarning()
}
export function dismissMediaProjectExport(sessionId: string, nodeId: string) {
  const key = mediaProjectExportKey(sessionId, nodeId)
  if (useMediaProjectExportJobs.getState().jobs[key]?.status === 'running') return
  clearDismissTimer(key)
  plans.delete(key)
  useMediaProjectExportJobs.setState(state => { const jobs = { ...state.jobs }; delete jobs[key]; return { jobs } })
}
export function retainMediaProjectExportStatus(sessionId: string, nodeId: string) {
  const key = mediaProjectExportKey(sessionId, nodeId)
  if (useMediaProjectExportJobs.getState().jobs[key]?.status !== 'running') clearDismissTimer(key)
}
export function cancelMediaProjectExport(sessionId: string, nodeId: string): boolean {
  const key = mediaProjectExportKey(sessionId, nodeId), job = useMediaProjectExportJobs.getState().jobs[key]
  if (job?.status !== 'running' || job.writing) return false
  controllers.get(key)?.abort()
  return true
}
export function retryMediaProjectExport(sessionId: string, nodeId: string): Promise<void> {
  const plan = plans.get(mediaProjectExportKey(sessionId, nodeId))
  return plan ? startMediaProjectExport(plan) : Promise.resolve()
}
export function mediaProjectExportLabelKey(job: MediaProjectExportJob, compact = false): string {
  if (job.status === 'failed') return 'mediaExport.failed'
  if (job.status === 'cancelled') return 'mediaExport.cancelled'
  if (job.status === 'succeeded') return 'mediaExport.' + (job.completion ?? 'complete')
  if (job.writing) return job.writing === 'local' ? 'mediaExport.saving' : 'mediaExport.writing'
  if (job.progress.phase === 'loading') return compact ? 'mediaExport.preparing' : 'mediaExport.loading'
  if (job.progress.phase === 'mixing') return 'mediaExport.mixing'
  if (compact) return 'mediaExport.exporting'
  return job.progress.phase === 'rendering' ? 'mediaExport.rendering' : 'mediaExport.encoding'
}

export async function startMediaProjectExport(input: ExportPlan): Promise<void> {
  const key = mediaProjectExportKey(input.sessionId, input.node.id)
  if (useMediaProjectExportJobs.getState().jobs[key]?.status === 'running') return
  const plan = { ...input, node: structuredClone(input.node), choice: structuredClone(input.choice) }
  const { sessionId, designPath, node, destination, choice, onExportToCanvas } = plan
  const format = node.projectKind === 'audio' ? 'wav' : choice.format
  const size = choice.settings ? { width: Math.max(2, Math.round(choice.settings.width / 2) * 2), height: Math.max(2, Math.round(choice.settings.height / 2) * 2) } : { width: node.width, height: node.height }
  const id = crypto.randomUUID(), controller = new AbortController()
  clearDismissTimer(key)
  plans.set(key, plan)
  controllers.set(key, controller)
  useMediaProjectExportJobs.setState(state => ({ jobs: { ...state.jobs, [key]: { id, sessionId, nodeId: node.id, title: node.title || '', projectKind: node.projectKind, destination, format, ...size, status: 'running', progress: { phase: 'loading', progress: 0 } } } }))
  syncUnloadWarning()
  const check = () => { if (controller.signal.aborted) throw new DOMException('导出已取消', 'AbortError') }
  try {
    const onProgress = (value: MediaProjectExportProgress) => {
      const current = useMediaProjectExportJobs.getState().jobs[key]
      if (current?.id !== id || current.status !== 'running' || controller.signal.aborted || current.writing) return
      const progress = Math.max(current.progress.progress, Math.min(.98, value.progress * .98))
      // 只在可见百分比或阶段变化时发布，避免画布订阅者跟着每一帧重渲染。
      if (current.progress.phase !== value.phase || Math.round(current.progress.progress * 100) !== Math.round(progress * 100)) updateJob(key, id, { progress: { ...value, progress } })
    }
    const blob = format === 'wav'
      ? await exportMediaProjectWav(sessionId, designPath, node, { signal: controller.signal, onProgress })
      : await exportMediaProjectVideo(sessionId, designPath, node, format, { signal: controller.signal, onProgress, settings: choice.settings })
    check()
    updateJob(key, id, { writing: destination, progress: { phase: 'encoding', progress: .98 } })
    if (destination === 'canvas') {
      if (!onExportToCanvas) {
        updateJob(key, id, { status: 'failed', writing: undefined, errorKey: 'mediaExport.needProjectPage' })
        return
      }
      const result = await onExportToCanvas(blob, format, size, node.durationMs, controller.signal)
      check()
      updateJob(key, id, { status: 'succeeded', writing: undefined, progress: { phase: 'encoding', progress: 1 }, completion: 'added', resultNodeId: result?.nodeId })
    } else {
      const result = await downloadMediaProject(blob, node.title || plan.untitledName, format)
      updateJob(key, id, result?.saved === false ? { status: 'cancelled', writing: undefined } : { status: 'succeeded', writing: undefined, progress: { phase: 'encoding', progress: 1 }, completion: result?.saved ? 'saved' : 'downloading', filePath: result?.path })
    }
  } catch (error) {
    const cancelled = controller.signal.aborted || error instanceof Error && error.name === 'AbortError'
    if (cancelled) updateJob(key, id, { status: 'cancelled', writing: undefined })
    else if (error instanceof MediaExportError) updateJob(key, id, { status: 'failed', writing: undefined, errorKey: error.key, errorValues: error.values })
    else if (error instanceof ColorGradingError) updateJob(key, id, { status: 'failed', writing: undefined, errorKey: `grading.errors.${error.reason}` })
    else if (error instanceof MediaProjectFontError) updateJob(key, id, { status: 'failed', writing: undefined, errorKey: `mediaInspector.textStyle.${error.reason}` })
    else updateJob(key, id, { status: 'failed', writing: undefined, ...(error instanceof Error && error.message ? { error: error.message } : { errorKey: 'mediaExport.failed' as const }) })
  } finally {
    if (controllers.get(key) === controller) controllers.delete(key)
    const job = useMediaProjectExportJobs.getState().jobs[key]
    if (job?.id === id && job.status !== 'failed' && job.status !== 'running' && typeof window !== 'undefined') {
      const view = window
      const timer = view.setTimeout(() => { if (useMediaProjectExportJobs.getState().jobs[key]?.id === id) dismissMediaProjectExport(sessionId, node.id) }, job.status === 'cancelled' ? 3000 : 8000)
      dismissTimers.set(key, { view, timer })
    }
  }
}
