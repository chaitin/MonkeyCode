import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { productionVideoInput, productionTailCaptureMs, type CanvasDocument, type TextCanvasNode, type ProductionJob } from '@monkeyai/protocol'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { captureProductionVideoTail } from './production-video-tail'

export function ProductionVideoReview({ sessionId, designPath, document, root, job, confirmationId, onReady }: { sessionId: string; designPath: string; document: CanvasDocument; root: TextCanvasNode; job: ProductionJob; confirmationId: string; onReady?(ready: boolean): void }) {
  const input = productionVideoInput(root.production!, job, document.nodes)
  const key = JSON.stringify(input)
  const url = useWorkspaceMediaUrl(sessionId, input ? `${designPath}/${input.source}` : '')
  const [frame, setFrame] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [videoReady, setVideoReady] = useState(false), [imageReady, setImageReady] = useState(false)
  const player = useRef<HTMLVideoElement>(null), rangeIndex = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    setFrame(''); setError(''); setVideoReady(false); setImageReady(false); rangeIndex.current = 0
    if (url && input) void captureProductionVideoTail(url, input, controller.signal).then(dataUrl => {
      if (controller.signal.aborted) return
      useDesignCanvas.getState().cacheProductionVideoFrame(sessionId, { rootId: root.id, confirmationId, jobId: job.id, input, dataUrl })
      setFrame(dataUrl)
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)) })
    return () => { controller.abort(); useDesignCanvas.getState().releaseProductionVideoFrame(sessionId, confirmationId) }
  }, [url, key, sessionId, root.id, job.id, confirmationId, retry])
  useLayoutEffect(() => { onReady?.(Boolean(input && frame && videoReady && imageReady && !error)) }, [key, frame, videoReady, imageReady, error, onReady])
  if (!input) return <p role="alert">视频实际时长或剪辑区间不可用，请修正后再验收，不会用其他帧替代。</p>
  const advance = () => {
    const video = player.current, range = input.members[rangeIndex.current]
    if (!video || !range || video.currentTime * 1000 < range.sourceEndMs - 1) return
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
    {url ? <video key={`${key}:${retry}`} ref={player} src={url} controls preload="auto" className="max-h-80 w-full rounded-md" onLoadedMetadata={event => { event.currentTarget.currentTime = input.members[0]!.sourceStartMs / 1000 }} onLoadedData={() => setVideoReady(true)} onError={() => { setVideoReady(false); setError('实际视频读取失败，请检查素材后重试') }} onTimeUpdate={advance} onEnded={advance} onPlay={event => { if (event.currentTarget.currentTime * 1000 >= input.members.at(-1)!.sourceEndMs - 1 && rangeIndex.current === input.members.length - 1) { rangeIndex.current = 0; event.currentTarget.currentTime = input.members[0]!.sourceStartMs / 1000 } }} /> : <p role="status">正在读取实际视频…</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {target?.type === 'image' && !target.empty && <PlannedEnd sessionId={sessionId} path={`${designPath}/${target.source}`} />}
      <figure className="m-0"><figcaption className="text-sm font-medium">实际剪辑尾帧 · 出点 {input.cutMs / 1000} 秒</figcaption>{frame ? <img src={frame} alt={`${job.title} 实际剪辑尾帧`} className="mt-2 max-h-80 w-full rounded-md object-contain" onLoad={() => setImageReady(true)} onError={() => { setImageReady(false); setError('尾帧预览读取失败') }} /> : <p role="status">复用截帧工具自动解码中；不生成或猜测尾帧…</p>}</figure>
    </div>
    <p className="text-xs">请播放核对完整动作、对白、角色与道具；确认才保存这张实际尾帧并继续下一段。{job.media?.kind === 'video' && job.media.mode === 'reference_image_to_video' ? '本段采用多图参考、首帧主导，不是严格首尾帧控制。' : ''}</p>
    {error && <div role="alert"><p>{error}</p><button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>重新读取并截帧</button></div>}
  </section>
}
function PlannedEnd({ sessionId, path }: { sessionId: string; path: string }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  return <figure className="m-0"><figcaption className="text-sm font-medium">生成前的目标尾帧（不是实际结果）</figcaption>{url && <img src={url} alt="目标尾帧" className="mt-2 max-h-80 w-full rounded-md object-contain" />}</figure>
}
