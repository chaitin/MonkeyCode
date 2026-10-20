import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { productionVideoInput, productionVideoCapturable, productionTailCaptureMs, type CanvasDocument, type TextCanvasNode, type ProductionJob, type ProductionVideoInput } from '@monkeyai/protocol'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { captureProductionVideoTail } from './production-video-tail'

export function ProductionVideoReview({ sessionId, designPath, document, root, job, onFrame }: { sessionId: string; designPath: string; document: CanvasDocument; root: TextCanvasNode; job: ProductionJob; onFrame(frame: { input: ProductionVideoInput; data_url: string } | undefined): void }) {
  const input = productionVideoInput(root.production!, job, document.nodes)
  const key = JSON.stringify(input)
  const url = useWorkspaceMediaUrl(sessionId, input ? `${designPath}/${input.source}` : '')
  const [frame, setFrame] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [videoReady, setVideoReady] = useState(false), [imageReady, setImageReady] = useState(false)
  const [trimPreview, setTrimPreview] = useState(false)
  const player = useRef<HTMLVideoElement>(null), rangeIndex = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    setFrame(''); setError(''); setVideoReady(false); setImageReady(false); rangeIndex.current = 0
    if (url && input && productionVideoCapturable(input)) void captureProductionVideoTail(url, input, controller.signal).then(dataUrl => {
      if (controller.signal.aborted) return
      setFrame(dataUrl)
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)) })
    return () => { controller.abort() }
  }, [url, key, retry])
  useLayoutEffect(() => {
    const ready = Boolean(input && productionVideoCapturable(input) && frame && videoReady && imageReady && !error)
    onFrame?.(ready && input ? { input, data_url: frame } : undefined)
  }, [key, frame, videoReady, imageReady, error, onFrame])
  if (!input || !productionVideoCapturable(input)) return <p role="alert">视频实际时长或剪辑区间不可用，请修正后再验收，不会用其他帧替代。</p>
  const advance = () => {
    const video = player.current, range = input.members[rangeIndex.current]
    if (!trimPreview || !video || !range || video.currentTime * 1000 < range.sourceEndMs - 1) return
    const next = input.members[rangeIndex.current + 1]
    if (next) { rangeIndex.current++; video.currentTime = next.sourceStartMs / 1000; if (video.paused) void video.play().catch(() => setError('无法播放下一剪辑区间，请重试')) }
    else { video.pause(); const seconds = productionTailCaptureMs(input) / 1000; if (Math.abs(video.currentTime - seconds) > .0001) video.currentTime = seconds }
  }
  const ending = job.media?.kind === 'video' ? job.media.references.find(ref => ref.role === 'last_frame') : undefined
  const targetId = ending?.nodeId ?? root.production!.jobs.find(item => item.id === ending?.jobId)?.nodeId
  const target = document.nodes.find(node => node.id === targetId)
  return <section className="grid gap-3" data-production-video-review>
    <p className="text-sm font-medium">{job.title} · 实际视频逐段验收</p>
    <p className="text-xs">实际剪辑区间：{input.members.map(member => `${member.sourceStartMs / 1000}–${member.sourceEndMs / 1000}秒`).join(' → ')}。尾帧来自最后使用区间的出点前，不取文件多余尾段。</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={trimPreview} onChange={event => {
      const trimmed = event.currentTarget.checked
      setTrimPreview(trimmed); rangeIndex.current = 0
      const video = player.current
      if (video) { video.pause(); video.currentTime = trimmed ? input.members[0]!.sourceStartMs / 1000 : 0 }
    }} />仅播放剪辑区间</label>
    <p className="text-xs">{trimPreview ? '仅预览上述剪辑区间，结束时停在实际剪辑尾帧。' : '完整播放原视频，不在剪辑出点暂停；成片仍使用上述剪辑区间。'}</p>
    {url ? <video key={`${key}:${retry}`} ref={player} src={url} controls preload="auto" className="max-h-80 w-full rounded-md" onLoadedMetadata={event => { event.currentTarget.currentTime = trimPreview ? input.members[0]!.sourceStartMs / 1000 : 0 }} onLoadedData={() => setVideoReady(true)} onError={() => { setVideoReady(false); setError('实际视频读取失败，请检查素材后重试') }} onTimeUpdate={advance} onEnded={advance} onPlay={event => { if (trimPreview && event.currentTarget.currentTime * 1000 >= input.members.at(-1)!.sourceEndMs - 1 && rangeIndex.current === input.members.length - 1) { rangeIndex.current = 0; event.currentTarget.currentTime = input.members[0]!.sourceStartMs / 1000 } }} /> : <p role="status">正在读取实际视频…</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {target?.type === 'image' && !target.empty && <PlannedEnd sessionId={sessionId} path={`${designPath}/${target.source}`} />}
      <figure className="m-0"><figcaption className="text-sm font-medium">实际剪辑尾帧 · 出点 {input.cutMs / 1000} 秒</figcaption>{frame ? <img src={frame} alt={`${job.title} 实际剪辑尾帧`} className="mt-2 max-h-80 w-full rounded-md object-contain" onLoad={() => setImageReady(true)} onError={() => { setImageReady(false); setError('尾帧预览读取失败') }} /> : <p role="status">复用截帧工具自动解码中；不生成或猜测尾帧…</p>}</figure>
    </div>
    <p className="text-xs">请播放核对完整动作、对白、角色与道具；确认只保存当前片段和这张实际尾帧，不会自动生成下一段。{job.media?.kind === 'video' && job.media.mode === 'reference_image_to_video' ? '本段采用多图参考、首帧主导，不是严格首尾帧控制。' : ''}</p>
    {error && <div role="alert"><p>{error}</p><button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>重新读取并截帧</button></div>}
  </section>
}
function PlannedEnd({ sessionId, path }: { sessionId: string; path: string }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  return <figure className="m-0"><figcaption className="text-sm font-medium">生成前的目标尾帧（不是实际结果）</figcaption>{url && <img src={url} alt="目标尾帧" className="mt-2 max-h-80 w-full rounded-md object-contain" />}</figure>
}
