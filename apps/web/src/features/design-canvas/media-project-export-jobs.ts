/**
 * [INPUT]: 依赖工程快照、离线编码器、本地保存与画布导入回调。
 * [OUTPUT]: 提供页面生命周期之外的导出任务、进度、显式取消、重试及完成状态。
 * [POS]: 工程页与画布外部状态标签共用的客户端任务所有者；离开路由不取消，关闭应用不保证续传。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { downloadMediaProject, exportMediaProjectVideo, exportMediaProjectWav, type MediaProjectExportProgress } from './media-project-export'
import type { MediaProjectExportChoice, MediaProjectExportDestination } from './MediaProjectExportDialog'

export type MediaProjectCanvasExport = (blob: Blob, format: MediaProjectExportChoice['format'], size: { width: number; height: number }, durationMs: number, signal: AbortSignal) => Promise<void | { nodeId?: string }>
interface ExportPlan {
  sessionId: string; designPath: string; node: MediaProjectCanvasNode
  destination: MediaProjectExportDestination; choice: MediaProjectExportChoice
  onExportToCanvas?: MediaProjectCanvasExport
}
export interface MediaProjectExportJob {
  id: string; sessionId: string; nodeId: string; title: string
  destination: MediaProjectExportDestination; format: MediaProjectExportChoice['format']; width: number; height: number
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  progress: MediaProjectExportProgress; writing?: MediaProjectExportDestination
  error?: string; completionLabel?: string; filePath?: string; resultNodeId?: string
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
export function mediaProjectExportLabel(job: MediaProjectExportJob, compact = false): string {
  if (job.status === 'failed') return '导出失败'
  if (job.status === 'cancelled') return '已取消导出'
  if (job.status === 'succeeded') return job.completionLabel ?? '导出完成'
  if (job.writing) return job.writing === 'local' ? '保存文件' : '写入画布'
  if (job.progress.phase === 'loading') return compact ? '准备导出' : '加载素材'
  if (job.progress.phase === 'mixing') return '混合音频'
  return compact ? '正在导出' : job.progress.phase === 'rendering' ? '渲染画面' : '编码文件'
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
  useMediaProjectExportJobs.setState(state => ({ jobs: { ...state.jobs, [key]: { id, sessionId, nodeId: node.id, title: node.title || (node.projectKind === 'video' ? '视频工程' : '音频工程'), destination, format, ...size, status: 'running', progress: { phase: 'loading', progress: 0 } } } }))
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
      if (!onExportToCanvas) throw new Error('当前页面无法导出到画布，请从工程页面打开')
      const result = await onExportToCanvas(blob, format, size, node.durationMs, controller.signal)
      check()
      updateJob(key, id, { status: 'succeeded', writing: undefined, progress: { phase: 'encoding', progress: 1 }, completionLabel: '已添加到画布', resultNodeId: result?.nodeId })
    } else {
      const result = await downloadMediaProject(blob, node.title || (node.projectKind === 'video' ? '视频工程' : '音频工程'), format)
      updateJob(key, id, result?.saved === false ? { status: 'cancelled', writing: undefined } : { status: 'succeeded', writing: undefined, progress: { phase: 'encoding', progress: 1 }, completionLabel: result?.saved ? '已保存到本地' : '已开始下载', filePath: result?.path })
    }
  } catch (error) {
    const cancelled = controller.signal.aborted || error instanceof Error && error.name === 'AbortError'
    updateJob(key, id, { status: cancelled ? 'cancelled' : 'failed', writing: undefined, ...(cancelled ? {} : { error: error instanceof Error ? error.message : '导出失败' }) })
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
