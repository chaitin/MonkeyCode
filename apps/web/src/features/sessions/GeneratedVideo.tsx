/**
 * [INPUT]: 消息所属会话与成功视频工具的输出；截断结果按需读取全文。
 * [OUTPUT]: 对话视频卡片或无重复生成提示的点阵占位，以及按需取首帧后释放解码器的缩略图；同一文件结果补全保留播放实例。
 * [POS]: AssistantMessage 的可见产物，不放入执行过程，不打开画布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { generatedVideo, videoGenerationPrompt } from './generated-video'
import { useGenerationCopy } from './generation-copy'
import { ImageGeneration } from '@monkeyai/ui/components/image-generation'
import { WorkspaceVideoPlayer } from '@/shared/ui/WorkspaceVideoPlayer'
import { GeneratedVideoThumbnail } from './GeneratedVideoThumbnail'
import './session-results.css'

export interface GeneratedVideoProps {
  sessionId: string
  call: ToolCallView
  variant?: 'card' | 'gallery' | 'thumbnail'
  selected?: boolean
  thumbnailLabel?: string
  onSelect?: () => void
}

export function GeneratingVideo({ call, variant, selected, thumbnailLabel, onSelect }: Omit<GeneratedVideoProps, 'sessionId'>) {
  const copy = useGenerationCopy()
  const prompt = videoGenerationPrompt(call.input)
  const pending = call.status === 'pending'
  if (variant === 'thumbnail') return <button type="button" className="message-generated-image-thumbnail is-video" aria-label={thumbnailLabel} aria-pressed={selected} aria-busy="true" title={prompt} onClick={onSelect}><span className="message-generated-image-thumbnail-placeholder" aria-hidden="true">…</span></button>
  return <section className="message-generated-image is-video" aria-label={copy('videoPreview', 'video.preview')}>
    <ImageGeneration status={pending ? 'queued' : 'generating'} prompt={prompt} resolution="" aspectRatio="16 / 9" size="fluid" showStatus={pending} statusText={copy(pending ? 'videoQueued' : 'videoGenerating', pending ? 'video.queued' : 'video.generating')} />
  </section>
}

export function GeneratedVideo(props: GeneratedVideoProps) {
  const key = JSON.stringify([props.sessionId, props.call.id])
  return <GeneratedVideoResult key={key} {...props} />
}
function GeneratedVideoResult({ sessionId, call, variant = 'card', selected, thumbnailLabel, onSelect }: GeneratedVideoProps) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [fetched, setFetched] = useState<{ input: string | undefined; output: string }>()
  const full = fetched?.input === call.output ? fetched?.output : undefined
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = call.status === 'pending' || call.status === 'in_progress'
  const video = generatedVideo(full ?? call.output)
  useEffect(() => {
    if (visible || !element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(true) }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, visible, video])
  useEffect(() => {
    if (call.status !== 'completed' || video || !visible || full !== undefined) return
    let active = true
    const timer = setTimeout(() => { if (active) setFailed(true) }, 30_000)
    setFailed(false)
    void fetchToolOutput(sessionId, call.id).then(output => { if (active) setFetched({ input: call.output, output }) }).catch(() => { if (active) setFailed(true) }).finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer) }
  }, [visible, sessionId, call.id, call.status, call.output, attempt, Boolean(video)])
  if (variant === 'thumbnail') return <button ref={setElement} type="button" className="message-generated-image-thumbnail is-video" aria-label={thumbnailLabel} aria-pressed={selected} aria-busy={pending || undefined} title={videoGenerationPrompt(call.input)} onClick={onSelect}>
    {video && visible ? <GeneratedVideoThumbnail key={video.path} sessionId={sessionId} path={video.path} /> : <span className="message-generated-image-thumbnail-placeholder" aria-hidden="true">{pending ? '…' : failed || full !== undefined && !video ? '!' : '…'}</span>}
  </button>
  if (pending) return <GeneratingVideo call={call} />
  if (video) return <WorkspaceVideoPlayer key={video.path} sessionId={sessionId} path={video.path} width={video.width} height={video.height} durationMs={video.durationMs} lazy={!visible} generated />
  if (full !== undefined) return null
  return <section ref={setElement} className="message-video" aria-label={t('video.preview')}>
    <div className="message-video-picture" style={{ aspectRatio: '16 / 9' }}><div className="message-video-status" role={failed ? 'alert' : 'status'}>
      <span>{t(failed ? 'video.unavailable' : 'video.loading')}</span>
      {failed && <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('session.retry')}</button>}
    </div></div>
  </section>
}
