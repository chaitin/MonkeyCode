/**
 * [INPUT]: 依赖路由中的会话与工程 ID、会话/画布状态和媒体工程编辑器。
 * [OUTPUT]: 提供独立 MediaProjectPage，加载工程、保存草稿并确认未保存的离开操作。
 * [POS]: 登录层下、AppShell 外的媒体编辑页面，不受画布变换、侧栏和聊天布局影响。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useBlocker, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { MediaProjectEditor } from '@/features/design-canvas/MediaProjectTools'
import { onDesignNotification } from '@/services/design'
import { errorMessage } from '@/shared/errors'
import '@/features/design-canvas/design-canvas.css'

export function MediaProjectPage() {
  const { id = '', nodeId = '' } = useParams()
  const navigate = useNavigate()
  const ready = useSessions(state => state.ready)
  const view = useSessions(state => state.views[id])
  const open = useSessions(state => state.open)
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
    void open(id).then(async () => {
      if (!active) return
      await load(id)
      if (active) setLoadedSession(id)
    }).catch(error => { if (active) setLoadError(errorMessage(error)) })
    return () => { active = false }
  }, [id, ready, open, load])
  useEffect(() => onDesignNotification({
    canvasChanged: value => useDesignCanvas.getState().changed(value),
    canvasActivity: value => useDesignCanvas.getState().activityChanged(value),
    juryChanged: value => useDesignCanvas.getState().juryChanged(value),
    stateChanged: ({ sessionId, design }) => useSessions.getState().applyDesign(sessionId, design),
    resync: () => {
      void useDesignCanvas.getState().resync(id).catch(() => {})
      useSessions.getState().reloadDesign(id)
    },
  }), [id])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const node = loadedSession === id ? document?.nodes.find(candidate => candidate.id === nodeId && candidate.type === 'media-project') : undefined
  const error = loadError || canvasError || (loadedSession === id && document && !node ? '这个媒体工程已被删除或不存在。' : view && !view.design ? '当前会话没有可编辑的设计工程。' : '')
  return <div className="media-project-page">
    {error || !node || node.type !== 'media-project' || !view?.design ? <main className="media-project-page-state" role={error ? 'alert' : 'status'}>
      <h1>{error ? '无法打开媒体工程' : '正在打开媒体工程'}</h1>
      <p>{error || '正在加载工程和素材，请稍候…'}</p>
      <button type="button" onClick={returnToCanvas}>返回画布</button>
    </main> : <MediaProjectEditor key={`${id}:${nodeId}`} sessionId={id} designPath={view.design.localDesignPath} node={node} nodes={document!.nodes} onDirtyChange={setDirty} onClose={returnToCanvas} onConfirm={async (tracks, durationMs) => {
      await apply(id, { type: 'node.update', nodeId, patch: { type: 'media-project', tracks, durationMs } })
      toast.success('媒体工程已保存')
    }} />}
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={value => { if (!value && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>离开前保存工程？</AlertDialogTitle><AlertDialogDescription>还有未保存的修改。返回编辑器保存，或放弃本次修改后离开。</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>放弃修改并离开</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
