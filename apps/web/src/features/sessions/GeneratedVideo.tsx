/**
 * [INPUT]: 消息所属会话、成功的视频工具调用与工作区限时文件读取。
 * [OUTPUT]: 对话记录内独立的视频播放器、圆角操作菜单、下载及读取失败重试；回看历史重新签发地址。
 * [POS]: AssistantMessage 的可见产物，不放入可折叠的执行过程，不打开画布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { connect } from '@/services/acp'
import { downloadWorkspaceVideo } from '@/shared/workspace-video'
import { generatedVideo, videoGenerationPrompt } from './generated-video'
import { useGenerationCopy } from './generation-copy'
import { ImageGeneration } from '@monkeyai/ui/components/image-generation'
import { GeneratedVideoControls } from '@/shared/ui/GeneratedVideoControls'
import './session-results.css'

type Preview = { key: string; url?: string; failed?: boolean }

export function GeneratingVideo({ call }: { call: ToolCallView }) {
  const copy = useGenerationCopy()
  const prompt = videoGenerationPrompt(call.input)
  const pending = call.status === 'pending'
  return <section className="message-generated-image is-video" aria-label={copy('videoPreview', 'video.preview')}>
    <ImageGeneration status={pending ? 'queued' : 'generating'} prompt={prompt} resolution="" aspectRatio="16 / 9" size="fluid" statusText={copy(pending ? 'videoQueued' : 'videoGenerating', pending ? 'video.queued' : 'video.generating')} />
  </section>
}

export function GeneratedVideo({ sessionId, call }: { sessionId: string; call: ToolCallView }) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [full, setFull] = useState<{ key: string; output: string }>()
  const [preview, setPreview] = useState<Preview>({ key: '' })
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const key = JSON.stringify([sessionId, call.id, call.output, call.outputTruncated])
  const video = generatedVideo(full?.key === key ? full.output : call.output)
  const path = video?.path
  const current = preview.key === key ? preview : undefined
  const automaticRetry = useRef(false)
  const download = useRef<AbortController | null>(null)
  const media = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    if (visible || !element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true)
    }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, visible])

  useEffect(() => {
    automaticRetry.current = false
    setSaving(false)
    setSaveFailed(false)
    return () => { download.current?.abort() }
  }, [key])

  useEffect(() => {
    if (!visible) return
    let active = true
    setPreview({ key })
    void (async () => {
      let result = video
      if (!result) {
        const output = await fetchToolOutput(sessionId, call.id)
        if (!active) return
        setFull({ key, output })
        result = generatedVideo(output)
      }
      if (!result) return
      const agent = await connect()
      if (!active) return
      const link = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: result.path })
      if (active) setPreview({ key, url: link.url, failed: !link.url })
    })().catch(() => { if (active) setPreview({ key, failed: true }) })
    return () => { active = false }
    // 完整输出仅存在卡片本地；收到全文不应重新签发地址或重挂播放器。
  }, [key, visible, attempt])

  const retry = () => { automaticRetry.current = false; setAttempt(value => value + 1) }
  const save = async () => {
    if (!path || saving) return
    const abort = new AbortController()
    download.current = abort
    setSaving(true)
    setSaveFailed(false)
    try {
      await downloadWorkspaceVideo(sessionId, path, abort.signal)
    } catch {
      if (!abort.signal.aborted) setSaveFailed(true)
    } finally {
      if (download.current === abort && !abort.signal.aborted) { download.current = null; setSaving(false) }
    }
  }

  if (!video && full?.key === key) return null
  return <section ref={setElement} className="message-video" aria-label={t('video.preview')}>
    <div className="message-video-picture" style={{ aspectRatio: String(video?.width && video.height ? video.width / video.height : 16 / 9) }}>
      {current?.url && !current.failed ? <><video ref={media} key={current.url} src={current.url} playsInline preload="metadata" aria-label={t('video.preview')} onError={() => {
        if (!automaticRetry.current) { automaticRetry.current = true; setAttempt(value => value + 1) }
        else setPreview({ key, failed: true })
      }} /><GeneratedVideoControls video={media} source={current.url} durationMs={video?.durationMs} saving={saving} onDownload={() => void save()} /></> : <div className="message-video-status" role={current?.failed ? 'alert' : 'status'}>
        <span>{t(current?.failed ? 'video.unavailable' : 'video.loading')}</span>
        {current?.failed && <button type="button" onClick={retry}>{t('session.retry')}</button>}
      </div>}
    </div>
    <div className="message-video-actions">
      <span>{t('video.generated')}{video?.durationMs ? ` · ${Math.round(video.durationMs / 100) / 10} s` : ''}</span>
      <button type="button" className="message-video-download" aria-label={t(saving ? 'video.saving' : 'video.save')} title={t(saving ? 'video.saving' : 'video.save')} aria-busy={saving} disabled={!path || saving} onClick={() => void save()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5" /></svg></button>
    </div>
    {saveFailed && <p className="message-video-error" role="alert">{t('video.saveFailed')}</p>}
  </section>
}
