/**
 * [INPUT]: 消息所属会话与成功视频工具的输出；截断结果按需读取全文。
 * [OUTPUT]: 对话中的独立视频卡片，同一文件的结果补全保留播放实例，仅换会话、调用或文件时重建。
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
import './session-results.css'

export function GeneratingVideo({ call }: { call: ToolCallView }) {
  const copy = useGenerationCopy()
  const prompt = videoGenerationPrompt(call.input)
  const pending = call.status === 'pending'
  return <section className="message-generated-image is-video" aria-label={copy('videoPreview', 'video.preview')}>
    <ImageGeneration status={pending ? 'queued' : 'generating'} prompt={prompt} resolution="" aspectRatio="16 / 9" size="fluid" statusText={copy(pending ? 'videoQueued' : 'videoGenerating', pending ? 'video.queued' : 'video.generating')} />
  </section>
}

export function GeneratedVideo({ sessionId, call }: { sessionId: string; call: ToolCallView }) {
  const key = JSON.stringify([sessionId, call.id])
  return <GeneratedVideoResult key={key} sessionId={sessionId} call={call} />
}
function GeneratedVideoResult({ sessionId, call }: { sessionId: string; call: ToolCallView }) {
  const { t } = useTranslation()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [fetched, setFetched] = useState<{ input: string | undefined; output: string }>()
  const full = fetched?.input === call.output ? fetched?.output : undefined
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const video = generatedVideo(full ?? call.output)
  useEffect(() => {
    if (video || visible || !element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(true) }, { rootMargin: '200px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, visible, video])
  useEffect(() => {
    if (video || !visible || full !== undefined) return
    let active = true
    const timer = setTimeout(() => { if (active) setFailed(true) }, 30_000)
    setFailed(false)
    void fetchToolOutput(sessionId, call.id).then(output => { if (active) setFetched({ input: call.output, output }) }).catch(() => { if (active) setFailed(true) }).finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer) }
  }, [visible, sessionId, call.id, call.output, attempt, Boolean(video)])
  if (video) return <WorkspaceVideoPlayer key={video.path} sessionId={sessionId} path={video.path} width={video.width} height={video.height} durationMs={video.durationMs} lazy={!visible} generated />
  if (full !== undefined) return null
  return <section ref={setElement} className="message-video" aria-label={t('video.preview')}>
    <div className="message-video-picture" style={{ aspectRatio: '16 / 9' }}><div className="message-video-status" role={failed ? 'alert' : 'status'}>
      <span>{t(failed ? 'video.unavailable' : 'video.loading')}</span>
      {failed && <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('session.retry')}</button>}
    </div></div>
  </section>
}
