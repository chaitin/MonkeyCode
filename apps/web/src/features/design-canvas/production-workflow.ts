import { productionState, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
export { productionEstimate } from '@monkeyai/protocol'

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

/** 只匹配分镜组的实际制作归属，不回退到画布上唯一但无关的制作。 */
export function productionStoryboardRoot(document: CanvasDocument, groupId: string): TextCanvasNode | undefined {
  if (!document.nodes.some(node => node.id === groupId && node.type === 'group')) return undefined
  const members = document.nodes.filter(node => node.groupId === groupId)
  if (!members.length || members.some(node => node.type !== 'text' || node.textRole !== 'storyboard')) return undefined
  const roots = document.nodes.filter((node): node is TextCanvasNode => node.type === 'text' && Boolean(node.production) && members.every(member => node.production!.jobs.some(job => job.kind === 'storyboard' && job.nodeId === member.id)))
  return roots.length === 1 ? roots[0] : undefined
}

export function productionVideoReady(root: TextCanvasNode, document: CanvasDocument): boolean {
  if (root.locked || !root.production) return false
  if (root.production.stage === 'film') return true
  const state = productionState(root, document)
  return root.production.stage === 'storyboard' && state.ready && !state.stale
}

/** 制作任务不经过自由生成输入框，容器直接读取随画布推送的持久状态。 */
export function productionMediaFeedback(document: CanvasDocument, nodeId: string): { rootId: string; status: 'failed' | 'unconfirmed'; error: string } | undefined {
  for (const root of document.nodes) {
    if (root.type !== 'text' || !root.production) continue
    const job = root.production.jobs.find(job => job.nodeId === nodeId && job.kind === 'video')
    if (!job || job.status !== 'failed' && job.status !== 'running') continue
    const unconfirmed = job.status === 'running' || /^media_(?:video_)?generation_(?:timeout|unknown)(?::|$)|^media_task_submission_interrupted(?::|$)/.test(job.error ?? '')
    return { rootId: root.id, status: unconfirmed ? 'unconfirmed' : 'failed', error: job.error || (unconfirmed ? '任务结果尚未确认，请继续制作以核对原任务。' : '生成未完成，请继续制作查看原因。') }
  }
}

export function productionPrompt(root: TextCanvasNode, target: 'storyboard' | 'film' = 'storyboard'): string {
  return `用户已点击“${target === 'storyboard' ? '生成分镜' : '生成视频'}”，现在开始执行，不再询问是否开始。
${target === 'storyboard' ? '本次只生成到分镜为止。全部分镜保存及逐镜复核完成后，在storyboard停止；read.recovery.storyboard_complete表示完成，结束本轮。保留画布排布，提示用户可在分镜分组点击“生成视频”，不签发advance问答、不进入film或准备媒体。' : '用户已通过分镜分组的“生成视频”按钮采用全部分镜，可信界面已推进到film；不再重复确认采用分镜或重写文稿。继续原制作记录，按镜序生成全部片段，片段组在分镜组下方另起一行；完成参数、逐段生成确认和验收，不挪动文稿。'}
来源root_id=${JSON.stringify(root.id)}。initialize不传目标时长并复用已有记录，随后read，以document/production/execution/next_action为事实，不猜聊天进度。按next_action在同一轮继续：所需required_arguments结合真实正文补齐，只传arguments与补齐字段；prepare_confirmation带最新expected_revision，AskUserQuestion原样传questions。界面先保存真实回答再返回；回答后read继续，不要求用户再发“继续”。取消、拒绝、暂缓或修改要求就暂停依赖动作，不循环重问。Agent不能调用answer_confirmation/advance/approve/set_duration冒充用户确认。
原生Task Plan按read.agent_plan.entries同步：TaskList精确匹配subject，再TaskGet核对metadata.production_root_id/stage，缺失才TaskCreate并按真实阶段TaskUpdate。计划完成不等于媒体完成；不另建自定义面板。常规读取、估时和内部复核静默执行，只有实质阻塞或用户决策才简短说明。
剧本采用与分镜采用是两个独立的强制用户确认点：未确认剧本，不写视觉设定、整片计划或分镜；未确认分镜，不准备成片任务或生成媒体。
剧本使用short-drama-develop / short-drama-write，独立保存job_id=script并保留原始想法；只补问会改变剧情的缺口，不删对白、动作或反应凑时长。初估只用于内部规划，不调用片长确认，先写完整剧本。之后按read.recovery.duration_recommendation调用recommend_duration：带expected_revision、expected_source_content、timing.events、recommended_duration_ms、notes；顺序事件累加、真实并行才重叠，推荐不小于内容时间线，不按字数除固定语速或倒填目标。缺用户目标时duration确认一次；已有可容纳完整内容的用户目标就沿用，不因推荐变化重问。targetDurationMs只由用户决定。内容超预算时讨论延长或取舍，不自动加速、删词或拆更多碎镜硬塞。确认题干只给结论和选择，依据放折叠详情；Host同步独立目标时长元数据，不要为同步标题调用正文编辑工具。完整剧本保存、必要估时完成后，advance问答确认采用，read进入storyboard才写下游。
分镜使用short-drama-assets保存assets，short-drama-storyboard保存plan及逐镜storyboard。规划自然动作单元与可剪切点，不逐动作/逐句机械拆镜；state.timing.pacingWarnings是快剪风险，不是3秒硬下限。同场延续身份、道具、位置、视线与动作进度，换机位不改变事实；镜尾在完整动作/对白之后，不默认叠化掩盖衔接。清单保留assets/plan，分镜声明稳定id、durationMs、连续order和dependsOn。每镜正文唯一“时长：N 秒”与durationMs一致，write附timing.events(kind/startMs/endMs/description/basis)，覆盖完整表演并说明文本估计而非实测；保存后第二遍核算并review_timing(expected_content,passed,notes)。合计符合目标，缺口讨论解决，不漏镜。全部分镜保存及复核后停止，等待分镜组“生成视频”按钮采用并推进film，不能用问答替代按钮。
成片先video_settings确认基本参数；用short-drama-image-prompts / short-drama-video-prompts登记完整生产清单并sealed。model及可补齐的运行参数默认省略，由Host绑定已选图片模型/默认参数及已确认视频设置，已登记请求优先；不查找或抄写已选模型ID。只在用户显式换型号或创作规划确需核对能力时读取media_models，必要时用media_get_video_model核对video_config，不把能力查询作为沿用已选模型的前置步骤，不扫描本地配置或重复选型号。视频沿用确认的modelId/aspectRatio/resolution/generateAudio，当前段startChoice.mode优先，不静默换配置。视频时长按完整表演预算与当前模型/模式/分辨率公布的合法档位选择，不猜默认或额外施加统一时长上限。
每段按以下顺序执行：Host先建独立片段组→segment_start选择上一段已验收尾帧、新首帧或模型支持的无首帧直接视频（推荐置首）→需要时确认生图并image_review验收首帧→单独payment确认本段视频→run→视频在本段组播放并video_review→下一段。直接视频跳过生图和首帧验收；已有已验收尾帧直接复用。首帧确认、整片请求或上一段授权不包含本段视频。分镜媒体只用canvas_production(run)，不走直接媒体工具；同画布上明确独立的非制作素材仍可正常编辑。只执行execution.run_job_ids/resume_job_ids，不预建未来素材或重复确认已有许可；payment_required=false表示无需新授权。生成确认只讲内容和参数，不询问积分或未知费用。
图片声明imageRole。首帧是当前机位冻结起点，不是角色板或空场景；优先复用状态匹配素材。image_to_video只用first_frame；reference_image_to_video唯一主图primary=true，其余为辅助，不伪称严格首尾控制。first_last_to_video仅用于确认的精确结束画面或模型必要能力，计划尾帧仍不能冒充实片尾帧。参考只用真实nodeId/jobId/tailOfJobId。同场图生连续动作接前段实际剪辑尾帧，换机位可用image.reference.tailOfJobId派生新keyframe，换场不机械继承；用户选无首帧时说明一致性风险，不擅自改回图生。
视频members以shotId/sourceStartMs/sourceEndMs按镜序恰好覆盖每镜一次，区间长度等于镜长且不超生成时长。continuity写sceneId、previousVideoJobId、boundary、startState/endState、transitionIn/transitionOut；片头opening，其余引用前一视频。同场连续状态逐项一致，省略/换场说明原因。交接写清前段完成到哪一步、进行中的动作方向，本段只演后续剧情，不重演前段或抢演后段。Host编译交接和实际剪辑出点，完整视频prompt≤2000字符，首帧图片只注入起点，不截断。project依赖全部视频。
每次图片/视频结果先进入本段组向用户展示，再由用户决定采用、修改或重做。自检仅对实际观察给建议，不能凭计划断言合格；抽帧不等于完整播放验收，不能替用户判废、改拍或自动重生成。未验收或素材被替换时不执行下游；修图保留原图、新建修订任务并重新确认。video_review由界面在用户采用时保存最终使用区间出点的真实尾帧，不用计划图、文件自然结尾或最大时间替代；未采用不准备下一段或compose。重拍用plan(retry_rejected=true)保留原片/请求/任务，重新确认生成。全部视频验收后compose真实区间，不用静帧、循环或删镜冒充成片；工程保存不等于MP4导出。
所有文稿用write原子保存，变更带最新expected_revision，expected_source_content绑定来源（script来源root，其余来源script）；修改已完成正文还需expected_content，冲突先重读。sealed只表示清单完整。按read.recovery定向恢复：repair_video_strategy保留project、members及已接单请求，不重抄整片；repair_timing只修等价镜长元数据，再review_timing，保留剧情、授权和任务ID，不回退重建。真实剧情/镜长/素材变化不能借补录放行。失败任务原目标为空时复用nodeId并归档旧请求，已有真实内容则保留旧版；remove_job_ids不删除真实素材。
unknown不是失败：每次用户继续仅查询原任务一次，仍未知就保留ID和错误暂停，不sleep、换模型或新POST。旧unassigned_generation_tasks保留核对。blocked_tasks按实际缺参/能力/余额/权限处理，无真实任务ID不声称正在生成。`
}
