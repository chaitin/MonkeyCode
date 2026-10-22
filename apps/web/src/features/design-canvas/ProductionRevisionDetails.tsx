import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { productionOriginalFirstFrame, productionVideoTail, type CanvasDocument, type ProductionConfirmation, type ProductionRevisionFrameInput, type TextCanvasNode } from '@monkeyai/protocol'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { captureProductionFrameAt } from './production-frame-capture'

const frameNames = { original: '原首帧参考图', current_start: '原版实片的实际剪辑入点', previous_tail: '前段采用后的实际剪辑尾帧', next_start: '保留后段的实际剪辑入点', image: '指定真实图片', new_image: '新图片（尚未生成）', none: '不固定画面' }

export function ProductionRevisionDetails({ sessionId, designPath, document, root, confirmation, onReady }: { sessionId: string; designPath: string; document: CanvasDocument; root: TextCanvasNode; confirmation: ProductionConfirmation; onReady?(ready: boolean): void }) {
  const plan = confirmation.revisionPlan!, frames = confirmation.revisionFrames ?? []
  const [captured, setCaptured] = useState<Record<string, { frame: ProductionRevisionFrameInput; data_url: string }>>({})
  const [loaded, setLoaded] = useState<Record<string, boolean>>({})
  const key = JSON.stringify(frames)
  const onFrame = useCallback((frame: ProductionRevisionFrameInput, data_url: string) => setCaptured(value => ({ ...value, [frame.side]: { frame, data_url } })), [])
  const onLoaded = useCallback((id: string, ready: boolean) => setLoaded(value => value[id] === ready ? value : { ...value, [id]: ready }), [])
  const target = root.production!.jobs.find(job => job.id === plan.targetJobId)
  const pictures = (['first', 'last'] as const).flatMap(side => {
    const choice = plan[side]
    const original = choice.kind === 'original' && target ? productionOriginalFirstFrame(root.production!, target, document) : undefined
    const id = choice.kind === 'image' ? choice.nodeId : choice.kind === 'previous_tail' && target?.continuity?.previousVideoJobId ? productionVideoTail(root.production!, target.continuity.previousVideoJobId, document.nodes)?.id : original?.id
    const node = document.nodes.find(node => node.id === id)
    return node?.type === 'image' && !node.empty ? [{ side, node }] : []
  })
  const pictureKeys = pictures.map(({ side, node }) => `${side}:${node.id}:${node.source}`).join('|')
  useEffect(() => {
    if (frames.every(frame => captured[frame.side] && JSON.stringify(captured[frame.side]!.frame) === JSON.stringify(frame))) useDesignCanvas.getState().cacheProductionRevisionFrames(sessionId, confirmation.id, frames.map(frame => captured[frame.side]!))
    return () => useDesignCanvas.getState().releaseProductionRevisionFrames(sessionId, confirmation.id)
  }, [sessionId, confirmation.id, key, captured])
  useLayoutEffect(() => {
    onReady?.(frames.every(frame => Boolean(captured[frame.side] && loaded[`capture:${frame.side}:${JSON.stringify(frame)}`])) && (['first', 'last'] as const).every(side => !['image', 'original'].includes(plan[side].kind) || pictures.some(picture => picture.side === side)) && pictures.every(({ side, node }) => loaded[`${side}:${node.id}:${node.source}`] === true))
  }, [key, captured, loaded, pictureKeys, onReady])
  return <section className="grid min-w-0 gap-3 break-words" data-production-revision>
    <h4 className="text-sm font-medium">视频修订方案 · {target?.title}</h4>
    <p className="whitespace-pre-wrap text-sm">{plan.instructions}</p>
    <p className="text-sm">首帧：{frameNames[plan.first.kind]}；尾帧：{frameNames[plan.last.kind]}。</p>
    <p className="text-xs">生成 {plan.durationSeconds} 秒 · {plan.settings.aspectRatio} · {plan.settings.resolution} · {plan.settings.generateAudio === undefined ? '不传音频开关，不承诺有声或无声' : plan.settings.generateAudio ? '开启模型音频' : '关闭模型音频'}。</p>
    {plan.settings.mode === 'first_last_to_video' ? <p className="text-xs">双帧控制的是实际生成文件末尾。新版核心镜长不变，余量移至片头，出点随实际文件末尾对齐；必须验收与保留后段的接点。</p> : <p className="text-xs">{plan.last.kind !== 'none' ? '多图仅作软参考，不承诺精确尾帧；必须验收实际接点。' : '未固定尾帧，不保证自动接上保留后段；必须验收实际接点。'}</p>}
    {(['first', 'last'] as const).some(side => ['image', 'original'].includes(plan[side].kind) && !pictures.some(picture => picture.side === side)) && <p role="alert">已确认的参考图片不可用，请取消后重新读取方案；不会用其他图片替代。</p>}
    <p className="text-xs">{confirmation.jobIds?.length} 段建立新版本；不改分镜剧情、对白和镜长。旧视频、供应商任务与工程保留。新工程重新装配，不自动迁移旧工程的人工改动。新素材仍分别确认生成与验收。</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {pictures.map(({ side, node }) => <RevisionPicture key={`${side}:${node.id}:${node.source}`} sessionId={sessionId} path={`${designPath}/${node.source}`} label={`${side === 'first' ? '首帧' : '尾帧'} · ${node.title ?? '已选真实图片'}`} onReady={ready => onLoaded(`${side}:${node.id}:${node.source}`, ready)} />)}
      {frames.map(frame => <RevisionCapture key={JSON.stringify(frame)} sessionId={sessionId} designPath={designPath} frame={frame} title={root.production!.jobs.find(job => job.id === frame.jobId)?.title ?? '所选片段'} onFrame={onFrame} onReady={ready => onLoaded(`capture:${frame.side}:${JSON.stringify(frame)}`, ready)} />)}
    </div>
    {(['first', 'last'] as const).filter(side => plan[side].kind === 'new_image').map(side => <p key={side} className="whitespace-pre-wrap text-sm">{side === 'first' ? '新首帧' : '新尾帧'}（尚未生成，之后单独授权）：{plan[side].prompt}</p>)}
    {plan.first.kind === 'previous_tail' && !pictures.some(picture => picture.side === 'first') && <p className="text-xs">首帧等待前段新版本完成并采用后取实际剪辑尾帧；不会复用旧版本冒充新尾帧。</p>}
    <details><summary className="text-xs">查看范围、配置与精确帧来源</summary><pre className="whitespace-pre-wrap break-words text-xs">{JSON.stringify({ plan, frames }, null, 2)}</pre></details>
  </section>
}
function RevisionPicture({ sessionId, path, label, onReady }: { sessionId: string; path: string; label: string; onReady(ready: boolean): void }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  useLayoutEffect(() => { onReady(false) }, [url])
  return <figure><figcaption>{label}</figcaption>{url ? <img src={url} alt={label} className="max-h-64 w-full object-contain" onLoad={() => onReady(true)} onError={() => onReady(false)} /> : <p role="status">正在读取真实图片…</p>}</figure>
}
function RevisionCapture({ sessionId, designPath, frame, title, onFrame, onReady }: { sessionId: string; designPath: string; frame: ProductionRevisionFrameInput; title: string; onFrame(frame: ProductionRevisionFrameInput, url: string): void; onReady(ready: boolean): void }) {
  const url = useWorkspaceMediaUrl(sessionId, `${designPath}/${frame.input.source}`), [data, setData] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const key = JSON.stringify(frame)
  useEffect(() => {
    const abort = new AbortController()
    setData(''); setError(''); onReady(false)
    if (url) void captureProductionFrameAt(url, frame.captureMs, abort.signal).then(data => { if (!abort.signal.aborted) { setData(data); onFrame(frame, data) } }).catch(error => { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error)) })
    return () => abort.abort()
  }, [url, key, retry, onFrame])
  return <figure><figcaption>{frame.side === 'first' ? '首帧' : '尾帧'} · {title} 实片入点 {frame.captureMs / 1000} 秒</figcaption>{data ? <img src={data} alt={`${frame.side} 实际入点帧`} className="max-h-64 w-full object-contain" onLoad={() => onReady(true)} onError={() => { onReady(false); setError('实际入点图片读取失败') }} /> : <p role="status">正在解码实际剪辑入点，不生成图片…</p>}{error && <div role="alert">{error}<button type="button" onClick={() => setRetry(value => value + 1)}>重新读取帧</button></div>}</figure>
}
