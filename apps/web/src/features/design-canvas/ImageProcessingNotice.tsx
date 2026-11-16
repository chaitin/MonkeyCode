/**
 * [INPUT]: 依赖设计图片状态、画布恢复任务和文件协调器的鉴权资源地址。
 * [OUTPUT]: 展示一处功能提示、技术详情和已保存原图入口。
 * [POS]: 画布降级提示；继续按钮只恢复原任务，不发起新生成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CanvasGenerationTask } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import type { ImageFeaturesView } from '@/services/design/image-features'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { notifyError } from '@/shared/notify-error'

function SavedImage({ sessionId, task }: { sessionId: string; task: CanvasGenerationTask }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true, resourceUrl: string | undefined
    setUrl(undefined)
    if (task.sourcePath) void connect().then(agent => clientFiles.resourceUrl(agent, { sessionId, path: task.sourcePath! })).then(value => { if (active) { resourceUrl = value; setUrl(value) } else clientFiles.releaseResource(value) }, () => {})
    return () => { active = false; if (resourceUrl) clientFiles.releaseResource(resourceUrl) }
  }, [sessionId, task.sourcePath])
  return <div>
    <span>{t('imageProcessing.saved')}</span>{' '}
    {url && <a href={url} target="_blank" rel="noreferrer">{t('imageProcessing.source')}</a>}{' '}
    <button type="button" disabled={busy} title={t('imageProcessing.resumeHint')} onClick={() => {
      setBusy(true)
      void useDesignCanvas.getState().generate(sessionId, task.request, 'resume').catch(error => notifyError(error)).finally(() => setBusy(false))
    }}>{t('imageProcessing.resume')}</button>
  </div>
}

export function ImageProcessingNotice({ sessionId, view }: { sessionId: string; view: ImageFeaturesView }) {
  const { t } = useTranslation()
  const tasks = useDesignCanvas(state => state.imageGenerationTasks?.[sessionId])
  const { status, checking } = view
  if (status?.state === 'available' && !tasks?.length) return null
  const key = checking ? 'checking' : status?.state === 'unavailable' ? status.reason : status?.state === 'available' ? undefined : 'unknown'
  return <aside className="design-image-capability-notice" aria-live="polite">
    {key && <span>{t(`imageProcessing.${key}`)}</span>}
    {status?.state === 'unavailable' && <details><summary>{t('imageProcessing.details')}</summary><code>{status.executor}: {status.reason}</code></details>}
    {tasks?.map(task => <SavedImage key={task.request.nodeId} sessionId={sessionId} task={task} />)}
  </aside>
}
