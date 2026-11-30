/**
 * [INPUT]: 依赖路由中的会话与工程 ID、会话/画布状态和媒体工程编辑器。
 * [OUTPUT]: 提供独立媒体编辑页，保存草稿、保护未保存修改，并将合成后的文件分块落盘后导入画布；导出交给共享后台任务，完成后不抢画布选区；不复用外部上传体积限制，操作级错误不拦页面。
 * [POS]: 登录层下、AppShell 外的媒体编辑页面，不受画布变换、侧栏和聊天布局影响。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import type { DesignTaskState } from '@monkeyai/protocol'
import { useBlocker, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { MediaProjectEditor } from '@/features/design-canvas/MediaProjectTools'
import { withMediaProjectExportUpload } from '@/features/design-canvas/media-project-canvas-export'
import { designCall, onDesignNotification } from '@/services/design'
import { errorMessage } from '@/shared/errors'
import '@/features/design-canvas/design-canvas.css'

export function MediaProjectPage() {
  const { t, i18n } = useTranslation()
  const { id = '', nodeId = '' } = useParams()
  const navigate = useNavigate()
  const ready = useSessions(state => state.ready)
  const cachedDesign = useSessions(state => state.views[id]?.design ?? state.sessions.find(session => session.id === id)?.design)
  const [loadedDesign, setLoadedDesign] = useState<{ sessionId: string; design: DesignTaskState }>()
  const design = loadedDesign?.sessionId === id ? loadedDesign.design : cachedDesign
  const document = useDesignCanvas(state => state.documents[id])
  const canvasError = useDesignCanvas(state => state.errors[id])
  const load = useDesignCanvas(state => state.load)
  const apply = useDesignCanvas(state => state.apply)
  const [loadError, setLoadError] = useState('')
  const [loadedSession, setLoadedSession] = useState('')
  const [dirty, setDirty] = useState(false)
  const blocker = useBlocker(dirty)
  const returnToCanvas = () => { void navigate(`/sessions/${encodeURIComponent(id)}`) }

  useEffect(() => {
    if (!ready || !id) return
    let active = true
    setLoadError('')
    // 工程只需要设计状态和画布，不应等聊天历史，也不应挡住已缓存的编辑器。
    void load(id).then(() => { if (active) setLoadedSession(id) })
      .catch(error => { if (active) setLoadError(errorMessage(error)) })
    void designCall<DesignTaskState>('design_state', { sessionId: id }).then(design => {
      if (active) setLoadedDesign({ sessionId: id, design })
    }).catch(error => { if (active) setLoadError(errorMessage(error)) })
    return () => { active = false }
  }, [id, ready, load])
  useEffect(() => {
    let active = true
    const unsubscribe = onDesignNotification({
      canvasChanged: value => useDesignCanvas.getState().changed(value),
      canvasActivity: value => useDesignCanvas.getState().activityChanged(value),
      juryChanged: value => useDesignCanvas.getState().juryChanged(value),
      stateChanged: ({ sessionId, design }) => {
        useSessions.getState().applyDesign(sessionId, design)
        if (sessionId === id) setLoadedDesign({ sessionId, design })
      },
      resync: () => {
        void useDesignCanvas.getState().resync(id).catch(() => {})
        void designCall<DesignTaskState>('design_state', { sessionId: id }).then(design => {
          if (active) setLoadedDesign({ sessionId: id, design })
        }).catch(() => {})
      },
    })
    return () => { active = false; unsubscribe() }
  }, [id])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const node = document?.nodes.find(candidate => candidate.id === nodeId && candidate.type === 'media-project')
  // 画布错误位同时装着生成、拆分、擦除这类操作级失败；有画布就说明工程能打开，别拿它们当「打不开工程」。
  const error = ((!document || !design) && loadError) || (!document && canvasError) || (loadedSession === id && document && !node ? t('desktopWorkbench.missing') : '')
  return <div className="media-project-page">
    {error || !node || node.type !== 'media-project' || !design ? <main className="media-project-page-state" role={error ? 'alert' : 'status'}>
      <h1>{error ? t('desktopWorkbench.openFailed') : t('desktopWorkbench.opening')}</h1>
      <p>{error || t('desktopWorkbench.loadingProject')}</p>
      <button type="button" onClick={returnToCanvas}>{t('desktopWorkbench.back')}</button>
    </main> : <MediaProjectEditor key={`${id}:${nodeId}`} sessionId={id} designPath={design.localDesignPath} node={node} nodes={document!.nodes} onDirtyChange={setDirty} onClose={returnToCanvas} onConfirm={async (tracks, durationMs, size) => {
      // 分辨率就是容器尺寸：存回节点后画布上的容器与导出分辨率一起跟着变。
      await apply(id, { type: 'node.update', nodeId, patch: { type: 'media-project', tracks, durationMs, width: size.width, height: size.height } })
      toast.success(i18n.t('desktopWorkbench.saved'))
    }} onExportToCanvas={async (blob, format, size, durationMs, signal) => {
      const name = `${node.title || t(node.projectKind === 'video' ? 'mediaExport.videoProject' : 'mediaExport.audioProject')}.${format}`
      let resultNodeId: string | undefined
      await withMediaProjectExportUpload(id, blob, format, signal, async uploadId => {
        const input = { name, uploadId, groupId: node.groupId, x: node.x + node.width + 96, y: node.y, durationMs }
        if (format === 'wav') resultNodeId = await useDesignCanvas.getState().importAudio(id, input, { select: false })
        else resultNodeId = await useDesignCanvas.getState().importVideo(id, { ...input, ...size }, { select: false })
      })
      toast.success(i18n.t('desktopWorkbench.exported'))
      return { nodeId: resultNodeId }
    }} />}
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={value => { if (!value && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{t('desktopWorkbench.discardTitle')}</AlertDialogTitle><AlertDialogDescription>{t('desktopWorkbench.discardBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('desktopWorkbench.keepEditing')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>{t('desktopWorkbench.discard')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
