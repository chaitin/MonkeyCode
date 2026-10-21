import { useLayoutEffect, useState } from 'react'
import { productionExecution, productionDurationRecommendationState, productionMediaPrompt, productionQuestionMatches, productionVideoTail, productionPreviousVideo, type CanvasProduction, type ProductionJob, type ProductionQuestion } from '@monkeyai/protocol'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'

function ReviewImage({ sessionId, path, title, onLoaded }: { sessionId: string; path: string; title: string; onLoaded(ready: boolean): void }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  return <figure className="m-0"><figcaption className="text-sm font-medium">{title}</figcaption>{url ? <img src={url} alt={title} onLoad={() => { setStatus('ready'); onLoaded(true) }} onError={() => { setStatus('error'); onLoaded(false) }} className="mt-2 max-h-96 w-full rounded-md object-contain" /> : <p role="status">正在读取实际图片，请等待图片显示后再确认。</p>}{url && status !== 'ready' && <p role={status === 'error' ? 'alert' : 'status'}>{status === 'error' ? '实际图片读取失败，请取消确认并检查素材。' : '图片加载中，完成后才能确认。'}</p>}</figure>
}

function PreviousVideo({ sessionId, path, cutSeconds }: { sessionId: string; path: string; cutSeconds: number }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  return <figure className="m-0"><figcaption className="text-sm font-medium">前镜实际视频 · 剪辑出点 {cutSeconds} 秒（不是文件自然结尾）</figcaption>{url ? <video src={url} controls preload="metadata" className="mt-2 max-h-80 w-full rounded-md" onLoadedMetadata={event => { event.currentTarget.currentTime = Math.max(0, cutSeconds - 0.1) }} /> : <p role="status">正在读取前镜，请对照实际剪辑出点检查衔接。</p>}</figure>
}

/** 原生问答中的附件与授权详情，不接管 Plan，也不提供另一套启动按钮。 */
export function ProductionQuestionDetails({ sessionId, designPath, questions, onReviewReady }: { sessionId: string; designPath: string; onReviewReady?(ready: boolean): void; questions: Array<{ header: string; question: string; multiSelect?: boolean; options: Array<{ label: string; description?: string }> }> }) {
  const document = useDesignCanvas(state => state.documents[sessionId])
  const roots = document?.nodes.filter(node => node.type === 'text' && node.production?.confirmation?.questions.every((expected: ProductionQuestion) => questions.some(actual => productionQuestionMatches(expected, actual)))) ?? []
  const root = roots.length === 1 ? roots[0] : undefined
  const [loaded, setLoaded] = useState<Record<string, boolean>>({})
  const pending = root?.type === 'text' ? root.production!.confirmation : undefined
  const jobs = root?.type === 'text' ? root.production!.jobs.filter(job => pending?.jobIds?.includes(job.id)) : []
  const reviewKeys = jobs.map(job => { const node = document?.nodes.find(node => node.id === job.nodeId); return node?.type === 'image' && !node.empty ? `${node.id}:${node.source}` : '' })
  const reviewSignature = reviewKeys.join('|')
  useLayoutEffect(() => {
    if (!pending && questions.some(question => ['剧本采用', '角色图确认', '画面确认', '片段修订'].includes(question.header))) { onReviewReady?.(false); return }
    if (pending?.kind === 'segment_revision') { onReviewReady?.(false); return }
    if (pending?.kind === 'script_review') { onReviewReady?.(jobs.length === 1 && document?.nodes.some(node => node.id === jobs[0]!.nodeId && node.type === 'text' && Boolean(node.content.trim())) === true); return }
    const reviewing = pending?.kind === 'image_review'
    onReviewReady?.(!reviewing || pending?.kind === 'image_review' && reviewKeys.length > 0 && reviewKeys.every(key => key !== '' && loaded[key] === true))
  }, [pending?.id, pending?.kind, reviewSignature, loaded, questions, onReviewReady])
  if (!document || !pending || root?.type !== 'text') return questions.some(question => ['剧本采用', '角色图确认', '画面确认', '片段修订'].includes(question.header)) ? <p role="alert">当前验收确认已失效或尚未同步，请取消后重新读取制作记录；不会采用或重新生成素材。</p> : null
  if (pending.kind === 'script_review') {
    const script = document.nodes.find(node => node.id === jobs[0]?.nodeId)
    return script?.type === 'text' ? <details open><summary>{script.title || '待采用剧本'}</summary><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm">{script.content}</pre></details> : <p role="alert">剧本尚未同步，不能采用。</p>
  }
  if (pending.kind === 'segment_revision') return null
  if (pending.kind === 'segment_start') {
    const job = jobs[0], previousId = job && productionPreviousVideo(root.production!, job)?.id
    const tail = previousId ? productionVideoTail(root.production!, previousId, document.nodes) : undefined
    return <section className="grid gap-3 text-sm" data-production-segment-start>
      <p className="text-xs text-muted-foreground">选择方案同时确认选项中列出的生成内容；没有列出的任务不会生成。</p>
      {job?.continuity && <div><p className="font-medium">本段计划起点</p><ul>{Object.entries(job.continuity.startState).map(([key, fact]) => <li key={key}>{key}：{fact}</li>)}</ul><p>{job.continuity.transitionIn}</p></div>}
      {tail && pending.video?.choices.previous_tail && <ReviewImage key={`${tail.id}:${tail.source}`} sessionId={sessionId} path={`${designPath}/${tail.source}`} title="可采用的上一段实际剪辑尾帧" onLoaded={ready => setLoaded(previous => ({ ...previous, [`${tail.id}:${tail.source}`]: ready }))} />}
      <GenerationDetails production={root.production!} jobs={root.production!.jobs.filter(job => productionExecution(root, document).active_media_job_ids.includes(job.id))} />
    </section>
  }
  if (pending.kind === 'duration') {
    const estimate = productionDurationRecommendationState(root.production!, document.nodes, root)
    const recommendation = estimate.recommendation
    if (!recommendation) return root.production!.kind === 'video' ? null : <p role="alert">当前文稿尚无有效的内容估时，请重新评估后再确认片长。</p>
    return <section className="grid gap-2 text-sm" data-production-duration-recommendation>
      <p className="text-xs">按文稿估计，非实际视频时长。</p>
      <details><summary className="cursor-pointer">查看估时依据</summary>{estimate.targetTooShort && <p role="alert">当前目标不足以容纳完整内容，需延长片长或调整内容。</p>}<p>{estimate.provisional ? '来源暂估 · ' : ''}推荐整片 {recommendation.recommendedDurationMs / 1000} 秒 · 内容估时 {estimate.contentDurationMs! / 1000} 秒</p><p>{recommendation.notes}</p><p className="text-xs">估时来自当前文稿，不是实测；真实并行动作可重叠，不把字数或分镜合计当作表演时长。</p><ol className="grid gap-2">{recommendation.timing.events.map((event, index) => <li key={index}>{event.startMs / 1000}–{event.endMs / 1000} 秒：{event.description}<p className="text-xs">依据：{event.basis}</p></li>)}</ol></details>
    </section>
  }
  if (pending.kind === 'image_review') return <div className="grid gap-4" data-production-review><details className="text-sm"><summary className="cursor-pointer">查看图片检查要点</summary><ul className="mt-2 grid list-disc gap-1 pl-5"><li>人物身份、服装，以及肢体数量、关节、左右和身体比例。</li><li>首帧中的道具种类和颜色、门窗布局、入场位置与前镜一致。</li><li>视线与动作进度衔接正确，不能提前出现镜尾状态；换机位不改变这些事实。</li></ul></details>{jobs.map(job => {
    const node = document.nodes.find(node => node.id === job.nodeId)
    const production = root.type === 'text' ? root.production! : undefined
    const video = production?.jobs.find(video => video.media?.kind === 'video' && video.media.references.some(ref => ref.role === 'first_frame' && (ref.jobId === job.id || ref.nodeId === job.nodeId)))
    const previous = production?.jobs.find(previous => previous.id === video?.continuity?.previousVideoJobId)
    const previousNode = document.nodes.find(node => node.id === previous?.nodeId)
    const cutMs = previous?.members?.length ? Math.max(...previous.members.map(member => member.sourceEndMs)) : previousNode?.type === 'video' ? previousNode.durationMs : undefined
    return node?.type === 'image' && !node.empty ? <section key={`${node.id}:${node.source}`} className="grid gap-3">
      {previousNode?.type === 'video' && previousNode.source && typeof cutMs === 'number' && Number.isFinite(cutMs) && cutMs > 0 && <PreviousVideo sessionId={sessionId} path={`${designPath}/${previousNode.source}`} cutSeconds={cutMs / 1000} />}
      <ReviewImage sessionId={sessionId} path={`${designPath}/${node.source}`} title={job.title} onLoaded={ready => setLoaded(previous => ({ ...previous, [`${node.id}:${node.source}`]: ready }))} />
      {video?.continuity && <div className="text-xs"><p className="font-medium">计划起点（请核对实际画面，不代表已经通过）</p><ul>{Object.entries(video.continuity.startState).map(([key, fact]) => <li key={key}>{key}：{fact}</li>)}</ul><p>入镜衔接：{video.continuity.transitionIn}</p></div>}
    </section> : <p key={job.id} role="alert">{job.title} 的实际图片不可用，请勿确认。</p>
  })}{pending.generationJobIds && <GenerationDetails production={root.production!} jobs={root.production!.jobs.filter(job => pending.generationJobIds!.includes(job.id))} />}</div>
  if (pending.kind !== 'payment') return null
  return <GenerationDetails production={root.production!} jobs={jobs} />
}

function GenerationDetails({ production, jobs }: { production: CanvasProduction; jobs: ProductionJob[] }) {
  return <div className="max-h-80 overflow-auto" data-production-generation-details>{jobs.map(job => <details key={job.id} className="border-b py-2"><summary className="cursor-pointer text-sm">{job.title} · {job.media?.kind === 'video' ? `${job.media.parameters.duration_seconds}秒视频` : '图片'}</summary><pre className="whitespace-pre-wrap break-words text-xs">{JSON.stringify({ model: job.media?.model, mode: job.media?.kind === 'video' ? job.media.mode : undefined, parameters: job.media?.parameters, references: job.media?.kind === 'video' ? job.media.references : job.media?.reference, members: job.members, continuity: job.continuity }, null, 2)}</pre><p className="whitespace-pre-wrap break-words text-xs">{productionMediaPrompt(production, job)}</p></details>)}</div>
}
