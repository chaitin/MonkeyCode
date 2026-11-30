/**
 * [INPUT]: 读取来源文稿、分镜组、制作任务及当前画布。
 * [OUTPUT]: 提供文稿动作词条、片段归属和制作任务的原始错误。发送给执行端的请求沿用原任务标识。
 * [POS]: 文稿与制作流程的衔接层。按钮按界面语言显示，执行请求携带原任务标识。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { productionStoryboardPlanScope, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'

export { productionStoryboardPlanScope }

export function productionVideoPlanPrompt(root: TextCanvasNode, groupId: string): string {
  return `用户点击分镜组“生成视频制作方案”，只委托方案文稿，不是制作视频。root_id=${JSON.stringify(root.id)}，group_id=${JSON.stringify(groupId)}，job_id=${JSON.stringify(root.production!.jobs.find(job => job.kind === 'plan' && job.storyboardGroupId === groupId)!.id)}。可信界面已prepare_video_plan，使用 short-drama-storyboard-workflow 的 storyboard route，通过Skill/Workflow恢复inspect，先canvas_production(read,root_id,job_id)，每次read均保留本次job_id，不切换到其他待生成方案；按recovery.video_plan与next_action进入video_plan步骤。只采用该组当前分镜、镜序、镜长和已采用剧本/视觉设定，不扩大到其他组、不改写分镜。完整生成可执行的视频制作方案，包含分段与逐镜秒段、核心镜长和生成时长建议、逐端余量、首尾画面与参考要求、镜头衔接、声音和完整执行提示词；已知模型能力才用真实合法档位，未知参数标为待确认，不伪造已确认设置。用canvas_production(write)按最新expected_revision保存，expected_source_content用已采用script快照，已有正文必须带expected_content，不覆盖并发修改。方案放该分镜组右侧，保存并read核对真实文稿后结束Workflow及本轮执行。不恢复已删除的制作视频入口，不创建视频操作、图片/视频任务、空片段组或工程，不签发视频参数、首尾帧或生成授权问答。`
}

/** 空片段组通过Host绑定识别；旧分组仅按实际视频成员匹配，不按标题猜测。 */
export function productionSegment(document: CanvasDocument, nodeId: string): { root: TextCanvasNode; jobId: string } | undefined {
  const node = document.nodes.find(node => node.id === nodeId)
  const matches: Array<{ root: TextCanvasNode; jobId: string }> = []
  for (const root of document.nodes) {
    if (root.type !== 'text' || root.locked || root.production?.kind !== 'video') continue
    const versions = [...root.production.jobs, ...(root.production.revisions ?? []).flatMap(revision => revision.baseJobs)]
    const ids = new Set(versions.filter(job => job.kind === 'video' && (job.segmentGroupId === nodeId || job.nodeId === nodeId || node?.type === 'group' && document.nodes.some(member => member.id === job.nodeId && member.groupId === node.id))).map(job => job.id))
    for (const jobId of ids) if (root.production.jobs.some(job => job.id === jobId && job.kind === 'video')) matches.push({ root, jobId })
  }
  return matches.length === 1 ? matches[0] : undefined
}

export function productionSegmentPrompt(root: TextCanvasNode, jobId: string): string {
  return `用户要求查询已有视频任务，root_id=${JSON.stringify(root.id)}，job_id=${JSON.stringify(jobId)}。先canvas_production(read)核对recovery.submitted_tasks中的当前job_id与node_id，仅对该node_id调用resume_task查询原请求；unknown每次用户继续最多查询一次，仍未知保留原ID和诊断后停止。不新建视频操作，不准备或授权新生成，不POST新请求、不自动重试失败任务、不换模型或重复计费。原任务结果落盘后停止，不提示已移除的片段卡片按钮，不进入下一段或装配。`
}

/** 制作任务不经过自由生成输入框，容器直接读取随画布推送的持久状态。 */
export function productionMediaFeedback(document: CanvasDocument, nodeId: string): { rootId: string; status: 'failed' | 'unconfirmed'; error?: string; versionNodeId?: string } | undefined {
  for (const root of document.nodes) {
    if (root.type !== 'text' || !root.production) continue
    const current = root.production.jobs.find(job => job.nodeId === nodeId && job.kind === 'video')
    const job = current ?? root.production.revisions?.flatMap(revision => revision.baseJobs).find(job => job.nodeId === nodeId && job.kind === 'video')
    if (!job || job.status !== 'failed' && job.status !== 'running') continue
    const unconfirmed = job.status === 'running' || /^media_(?:video_)?generation_(?:timeout|unknown)(?::|$)|^media_task_submission_interrupted(?::|$)/.test(job.error ?? '')
    return { rootId: root.id, ...(current ? {} : { versionNodeId: job.nodeId }), status: unconfirmed ? 'unconfirmed' : 'failed', error: job.error }
  }
}

/**
 * 文稿上只提供新建操作；续跑已有操作靠选中容器后在对话里说明，
 * 不把来源文稿按钮变成历史任务入口。
 */
export function productionManuscriptAction(node: TextCanvasNode, document?: CanvasDocument) {
  if (node.textRole === 'storyboard') return undefined
  if (document?.nodes.some(root => root.type === 'text' && root.production?.jobs.some(job => job.kind === 'plan' && job.storyboardGroupId && job.nodeId === node.id))) return undefined
  if (node.textRole === 'script') return 'whiteboard.generateVisuals'
  if (node.textRole === 'assets') return 'whiteboard.generateStoryboard'
  return 'whiteboard.generateScript'
}

export function productionPrompt(node: TextCanvasNode): string {
  return `用户点击“生成分镜”。使用 short-drama-storyboard-workflow 的 storyboard route，通过 Skill/Workflow 管理本次执行，先用 Workflow(status) 核对；旧步骤已完成不代表新请求已完成，必要时从 inspect 重入。可信界面已创建独立操作 root_id=${JSON.stringify(node.id)}，先读取真实画布及制作记录，不再 initialize/advance 或另建重复操作。来源正文只在 source/inputContent 中读取；想法/方案先用 short-drama-write 创作独立完整剧本，经原生 script_review 采用后自动继续视觉设定和可编辑的逐镜分镜组；不创建视频制作方案。用户可按目标时长删、改、合并、重排分镜，必须同步账本与时长；已有来源剧本直接复用，不强制重写；来源后续变化只提示差异，不覆盖下游或自动生成视频。内部工序不逐项让用户批准；本次只生成到分镜为止，不进入视频制作。用户已明确的不重复问。真实用户选择经原生 AskUserQuestion 保存；授权绑定实际输入、参数和范围，已有请求只恢复原任务，unknown 不当失败重提。未经用户确认不删除或覆盖旧成果，不用推进面板。`
}
