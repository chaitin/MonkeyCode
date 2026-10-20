import { productionStoryboardRoot, productionVideoOrder, productionVideoDecision, productionState, productionOutput, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
export { productionEstimate, productionStoryboardRoot, productionVideoBlockReason } from '@monkeyai/protocol'

export function productionSource(document: CanvasDocument, sourceId: string): TextCanvasNode {
  const find = (id: string) => document.nodes.find((node): node is TextCanvasNode => node.id === id && node.type === 'text')
  const groupRoot = productionStoryboardRoot(document, sourceId)
  if (groupRoot) return groupRoot
  let source = find(sourceId)
  if (!source) throw new Error('制作来源不存在')
  const related = document.nodes.find((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production) && (node.id === sourceId || node.production!.jobs.some(job => job.nodeId === sourceId)))
  if (related) return related
  const visited = new Set<string>()
  while (source.textRole === 'assets' || source.textRole === 'storyboard') {
    if (visited.has(source.id) || !source.sourceNodeId) throw new Error('请先恢复这份文稿的来源剧本')
    visited.add(source.id)
    source = find(source.sourceNodeId)!
    if (!source) throw new Error('来源剧本不存在')
    const root = document.nodes.find((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production?.jobs.some(job => job.nodeId === source!.id)))
    if (root) return root
  }
  return source
}

/** 空片段组通过Host绑定识别；旧分组仅按实际视频成员匹配，不按标题猜测。 */
export function productionSegment(document: CanvasDocument, nodeId: string): { root: TextCanvasNode; jobId: string } | undefined {
  const node = document.nodes.find(node => node.id === nodeId)
  const matches: Array<{ root: TextCanvasNode; jobId: string }> = []
  for (const root of document.nodes) {
    if (root.type !== 'text' || root.locked || root.production?.stage !== 'film') continue
    const versions = [...root.production.jobs, ...(root.production.revisions ?? []).flatMap(revision => revision.baseJobs)]
    const ids = new Set(versions.filter(job => job.kind === 'video' && (job.segmentGroupId === nodeId || job.nodeId === nodeId || node?.type === 'group' && document.nodes.some(member => member.id === job.nodeId && member.groupId === node.id))).map(job => job.id))
    for (const jobId of ids) if (root.production.jobs.some(job => job.id === jobId && job.kind === 'video')) matches.push({ root, jobId })
  }
  return matches.length === 1 ? matches[0] : undefined
}

export function productionSegmentAction(document: CanvasDocument, nodeId: string): { root: TextCanvasNode; jobId: string; action?: 'review' | 'next' | 'preview' | 'continue' | 'locate'; status: string; blockedReason?: string } | undefined {
  const segment = productionSegment(document, nodeId)
  if (!segment) return undefined
  const { root, jobId } = segment, production = root.production!
  const job = production.jobs.find(job => job.id === jobId)!
  const node = document.nodes.find(node => node.id === nodeId)
  // 当前版本动作不挂到历史结果上。
  if (node?.type === 'video' && node.id !== job.nodeId || node?.type === 'group' && job.segmentGroupId !== node.id && !document.nodes.some(member => member.id === job.nodeId && member.groupId === node.id)) return undefined
  const output = productionOutput(job, document.nodes)
  if (node?.type === 'group' && output?.type === 'video' && output.groupId !== node.id) return { ...segment, action: 'locate', status: '视频在其他位置' }
  const decision = productionVideoDecision(production, job, document.nodes)
  const blockedReason = productionState({ ...root, production: { ...production, selectedVideoJobId: jobId } }, document).stale ? '本片段输入已变化，请先核对当前内容' : undefined
  if (job.status === 'completed' && productionOutput(job, document.nodes) && decision === undefined) return { ...segment, action: 'review', status: '待验收', blockedReason }
  if (decision === 'accepted') {
    const videos = productionVideoOrder(production), next = videos[videos.findIndex(job => job.id === jobId) + 1]
    const complete = videos.every(job => productionVideoDecision(production, job, document.nodes) === 'accepted')
    return { ...segment, action: next ? 'next' : complete ? 'preview' : undefined, status: '已确认', blockedReason }
  }
  if (decision === 'rejected') return { ...segment, status: '待修改', blockedReason }
  {
    const unknown = job.status === 'running' || /generation_unknown|generation_timeout|submission_interrupted/.test(job.error ?? '')
    return { ...segment, action: 'continue', status: job.status === 'failed' || unknown ? unknown ? '待查询原任务' : '生成失败' : '待制作', blockedReason }
  }
}

export function productionSegmentPrompt(root: TextCanvasNode, jobId: string): string {
  return `可信卡片已请求制作当前片段，root_id=${JSON.stringify(root.id)}，job_id=${JSON.stringify(jobId)}。先canvas_production read，以持久状态和next_action为准，只完成当前段的内容准备、原生生成内容确认和生成。视频落盘后结束本轮，等待片段分组卡片上的“确认此片段”；验收由独立卡片动作控制，用户也可随时选其他片段生成，不用AskUserQuestion代替，不自动进入下段或装配整片。已有任务只恢复原请求，失败不自动重提。本段独立执行，不必启动或推进整片workflow，不因前段未验收或整片未封板停下。首次准备或用户要求更换参考时，一次询问首帧、尾帧来源（已有图/重新生图/实际视频取帧/不用），用prepare_revision(job_id,revision_plan)确认；默认只生成本段，不追问整片重做范围。先按真实模型能力选兼容模式，不向用户询问内部字段。衔接风险只提示，不能代替用户选择或强制采用前段尾帧。`
}

export function productionRevisionPrompt(root: TextCanvasNode, jobId: string, selectedNodeId?: string): string {
  return `用户点击“修改片段”，目标root_id=${JSON.stringify(root.id)}，job_id=${JSON.stringify(jobId)}，入口selected_node_id=${JSON.stringify(selectedNodeId)}（只作入口上下文，不是工具参数；如为历史版本先确认改动依据，不自动回滚）。这是提出修订，不是同意重做、取消原任务或付费生成。
先用canvas_production read读取真实版本与模型能力，只询问本段修改要求及首帧、尾帧怎么来（沿用/指定图/重新生图/实际视频取帧/不用）。默认只重做目标片段并保留其他片段，只有用户明确要求才扩大范围；不要求先验收前段、完成当前段或整片封板。用prepare_revision签发完整方案，再原样展示Host原生AskUserQuestion；不可把普通文字答复冒充版本或生成授权。
只修改视频制作，不改已采用分镜正文、剧情、对白、镜长或顺序。保留所有旧素材、已接单原请求和旧工程；未知旧版本只按node_id执行resume_version查询。确认后重写本次执行正文，分段重新确认生成与验收，最后另存新工程。本段独立执行，不必加载或推进整片workflow；前后衔接变化只提示，不阻止生成。`
}

/** 制作任务不经过自由生成输入框，容器直接读取随画布推送的持久状态。 */
export function productionMediaFeedback(document: CanvasDocument, nodeId: string): { rootId: string; status: 'failed' | 'unconfirmed'; error: string; versionNodeId?: string } | undefined {
  for (const root of document.nodes) {
    if (root.type !== 'text' || !root.production) continue
    const current = root.production.jobs.find(job => job.nodeId === nodeId && job.kind === 'video')
    const job = current ?? root.production.revisions?.flatMap(revision => revision.baseJobs).find(job => job.nodeId === nodeId && job.kind === 'video')
    if (!job || job.status !== 'failed' && job.status !== 'running') continue
    const unconfirmed = job.status === 'running' || /^media_(?:video_)?generation_(?:timeout|unknown)(?::|$)|^media_task_submission_interrupted(?::|$)/.test(job.error ?? '')
    return { rootId: root.id, ...(current ? {} : { versionNodeId: job.nodeId }), status: unconfirmed ? 'unconfirmed' : 'failed', error: job.error || (unconfirmed ? '任务结果尚未确认，请继续制作以核对原任务。' : '生成未完成，请继续制作查看原因。') }
  }
}

export function productionPrompt(root: TextCanvasNode, target: 'storyboard' | 'film' = 'storyboard'): string {
  const skill = target === 'storyboard' ? 'short-drama-storyboard-workflow' : 'short-drama-video-workflow'
  return `用户已点击“${target === 'storyboard' ? '生成分镜' : '生成视频'}”，现在开始执行，不再询问是否开始。
来源root_id=${JSON.stringify(root.id)}。使用 ${skill} 的 ${target} route：已有同名活动 workflow 时先 Workflow(status) 核对并恢复当前步骤，否则通过 Skill 加载并用 Workflow 选择 route。复用原制作记录，以 read 为事实。
${target === 'storyboard' ? '本次只生成到分镜为止，不进入视频制作。' : '可信界面已采用分镜并进入 film；不再重复确认采用分镜，不重写文稿，只生成当前片段；视频落盘后停止，等待分组卡片验收和另点生成下一段，不自动续作或装配整片。'}`
}
