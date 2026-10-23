/**
 * [INPUT]: 视频文件的来源会话、路径与文件面板激活状态。
 * [OUTPUT]: 文件查看区的直接播放、圆角菜单、下载与失败重试；播放失败可下载原件，离开预览即暂停。
 * [POS]: 本机视频文件预览，不读取二进制源码，也不创建画布容器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { workspaceVideoUrl, downloadWorkspaceVideo } from '@/shared/workspace-video'
import { GeneratedVideoControls } from '@/shared/ui/GeneratedVideoControls'
import '@/shared/ui/message-video.css'

export function VideoFilePreview({ scope, path, active }: { scope: WorkspaceScope; path: string; active: boolean }) {
  const { t } = useTranslation()
  const key = JSON.stringify([scope.accountId, scope.sessionId, path])
  const media = useRef<HTMLVideoElement | null>(null)
  const automaticRetry = useRef(false)
  const download = useRef<AbortController | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<{ key: string; url?: string; failed?: boolean }>({ key: '' })
  const [ratio, setRatio] = useState(16 / 9)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const current = source.key === key ? source : undefined
  useEffect(() => {
    automaticRetry.current = false
    setRatio(16 / 9)
    setSaving(false)
    setSaveFailed(false)
    return () => { download.current?.abort() }
  }, [key, active])
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    setSource({ key })
    void workspaceVideoUrl(scope.sessionId, path, abort.signal)
      .then(url => { if (!abort.signal.aborted) setSource({ key, url }) })
      .catch(() => { if (!abort.signal.aborted) setSource({ key, failed: true }) })
    return () => abort.abort()
  }, [key, active, attempt])
  useEffect(() => {
    const element = media.current
    if (!active) element?.pause()
    return () => { element?.pause() }
  }, [active, current?.url, attempt])
  const save = async () => {
    if (saving) return
    const abort = new AbortController()
    download.current = abort
    setSaving(true)
    setSaveFailed(false)
    try { await downloadWorkspaceVideo(scope.sessionId, path, abort.signal) }
    catch { if (!abort.signal.aborted) setSaveFailed(true) }
    finally { if (download.current === abort && !abort.signal.aborted) { download.current = null; setSaving(false) } }
  }
  return <section className="message-video workspace-video-preview" aria-label={t('video.preview')}>
    <div className="message-video-picture" style={{ aspectRatio: String(ratio) }}>
      {active && current?.url && !current.failed ? <>
        <video key={`video-${attempt}`} ref={media} src={current.url} playsInline preload="metadata" aria-label={t('video.preview')} onLoadedMetadata={event => {
          const video = event.currentTarget
          if (video.videoWidth > 0 && video.videoHeight > 0) setRatio(video.videoWidth / video.videoHeight)
        }} onError={() => {
          if (!automaticRetry.current) { automaticRetry.current = true; setAttempt(value => value + 1) }
          else setSource({ key, failed: true })
        }} />
        <GeneratedVideoControls key={`controls-${attempt}`} video={media} source={current.url} saving={saving} onDownload={() => void save()} />
      </> : <div className="message-video-status" role={current?.failed ? 'alert' : 'status'}>
        <span>{t(current?.failed ? 'video.unavailable' : 'video.loading')}</span>
        {current?.failed && <>
          <button type="button" onClick={() => { automaticRetry.current = false; setAttempt(value => value + 1) }}>{t('session.retry')}</button>
          <button type="button" className="message-video-download" aria-label={t(saving ? 'video.saving' : 'video.save')} title={t(saving ? 'video.saving' : 'video.save')} disabled={saving} onClick={() => void save()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5" /></svg></button>
        </>}
      </div>}
    </div>
    {saveFailed && <p className="message-video-error" role="alert">{t('video.saveFailed')}</p>}
  </section>
}
