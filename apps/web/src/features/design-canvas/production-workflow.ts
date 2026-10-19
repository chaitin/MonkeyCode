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
  return `用户已点击“${target === 'storyboard' ? '生成分镜' : '生成视频'}”，现在就开始执行，不是只展示计划或等待另一个开始按钮。
${target === 'storyboard' ? '本次只生成到分镜为止。全部分镜保存和逐镜复核完成后，在 storyboard 阶段停止；保留当前画布排布，不签发分镜推进问答、不进入 film、不准备图片或视频。read.recovery.storyboard_complete 表示本次已完成，提示用户可在分镜分组点击“生成视频”，然后结束本轮。' : '用户已通过分镜分组的“生成视频”按钮采用当前全部分镜，可信界面已推进到 film；不再重复确认采用分镜、不重写已有文稿。继续原有成片流程，按镜序生成全部片段；片段组在分镜组下方另起一行排布，由Host管理位置，不挪动原文稿或分镜组。原有参数、生成授权和逐段验收仍须完成。'}
制作来源 root_id=${JSON.stringify(root.id)}。先 canvas_production(action=initialize,root_id)，不传目标时长；已有记录会原样复用。随后 read 读取真实文稿、production、execution、next_action 和 generation_tasks，不能从聊天猜进度，不修改其他来源。
立即创建/更新原生 Task Plan：TaskList 按 read.agent_plan.entries.content 精确匹配 subject，再 TaskGet 检查 metadata.production_root_id/stage；TaskList 没有 metadata。缺失才 TaskCreate，subject/description/metadata 原样使用 entries，按阶段添加依赖；随后 TaskUpdate 同步真实 status。每次 write/run/compose 或用户问答后 read 并更新 Plan。不能勾选 Plan 冒充生成完成，不创建自定义制作面板或另一套重复计划。
同一轮按read.next_action自动继续。每段准备图片或视频前，先按next_action签发prepare_confirmation(segment_start)让用户选择本段起始方式：推荐、新首帧、已验收前段实际尾帧或模型和剧情允许的无首帧视频；仅对本段有效，不代替生成授权和产物验收。暂不决定就暂停；用户明确恢复或改选时重新签发。缺首帧请求按返回plan动作补齐，图片需要修改就保留旧图、新建修订图并改绑未提交视频，重新授权及验收，可重复修改，不能因sealed或已绑定而拒绝。review_timing等内部复核能执行就继续做完，不以“继续执行吗”“如果继续我会……”结束回合；真正有待用户决定的事项必须同一轮调用原生AskUserQuestion并等待，不用正文问题代替工具。next_action含required_arguments时先完成内容分析，补齐列出的参数再调用，只发送arguments及补齐字段，不把note/required_arguments/source_node_id等提示元数据传进工具；source_node_id只用于从document.nodes读取真实正文，填入expected_source_content。next_action 是 prepare_confirmation 时调用该动作并带返回的最新 expected_revision；得到 tool=AskUserQuestion 时原样传 questions 调用并等待，不改题干、标题或选项。用户实际回答先由系统绑定来源/版本/内容落库，再返回给你；回答后 read 自动继续，不让用户再发送“继续”或去点按钮。取消、拒绝、暂缓或需要修改时暂停依赖动作，必要时只问具体修改要求，不循环重问。Agent不能自调 answer_confirmation/advance/approve/set_duration 冒充确认，也不能把口头同意说成已保存。
估时是内部工序，推荐不是已授权的片长，不逐项向用户汇报计算过程。按read.recovery.duration_recommendation/next_action调用recommend_duration，带expected_revision、expected_source_content、timing.events、recommended_duration_ms、notes。先完整阅读来源；尚无完整剧本时初估只用于内部规划，不调用片长确认、不把暂估目标写进剧本，继续写出完整剧本。完整剧本保存后按真实正文估时，仅在尚无用户目标时prepare_confirmation(duration)＋AskUserQuestion确认一次；已有可容纳完整内容的用户目标就沿用，不因推荐数字变化重问。独立核算完整对白、动作、必要停顿、反应、入出镜交接：顺序事件累加，真实并行才重叠；推荐不小于内容时间线，留白有依据，不按字数除语速、不倒填固定片长、不用分镜合计代替内容估时。正文剧情、对白、动作实质变化才重估；目标以production.targetDurationMs为唯一事实来源，Host在用户确认时同步剧本中唯一、独立的目标时长/目标片长元数据行，这种数字更正不是剧情改稿，不因旧标题数字要求重估或再次确认。不要为同步标题调用正文编辑工具。真实内容估时超过已确认目标时，只说明当前目标、预计所需时长和延长/调整内容的选择；不展示长篇推导，不能自动删剧情、加速或用更多碎镜硬塞。用户刚自定义短片长/暂缓后不循环重问。确认问题保持一句结论加必要选择，依据放折叠详情；调用问答前不在聊天再复述题干或计算明细。targetDurationMs 属于用户，不从分镜合计反推或改目标凑数。原任务查询和旧分镜元数据补录不被缺时长阻断。成片新提交前必须 prepare_confirmation(confirmation_kind=video_settings)，按当前模型真实能力让用户选择画面比例、分辨率、声音等基本参数，保存到 production.videoSettings；video_mode 依据实际参考素材选择，能力不明就停止并说明，不猜型号能力。每个视频请求沿用已确认 modelId/aspectRatio/resolution/generateAudio，不能静默改比例、分辨率或换模型；不支持的组合要说明冲突再确认。
所有文稿用 canvas_production(write,root_id,job_id,content,expected_revision,expected_source_content) 原子保存正文与进度；script 来源是 root，其余文稿来源是 script。修改已完成文稿时同时传 expected_content=刚读到的该文稿完整正文，否则只视为幂等重试而不会覆写；来源被手动修改则重读，不覆盖并发改稿。recommend_duration/plan/write/repair_timing/review_timing/fail 带最新 expected_revision。清单 sealed 只表示完整，不表示完成。每项成功立即保存，已完成且产物存在直接复用。常规读取、估时、同步和复核静默执行，不逐步播报“读取下一步”“已无冲突”等内部状态；仅在实质阻塞或需要决定时简短说明。
按真实阶段执行以下工序；剧本完成、全部分镜完成是两个独立的强制用户确认点：剧本采用原生AskUserQuestion等待真实回答，分镜采用分镜分组上的“生成视频”按钮，不能用问答替代该按钮。未确认剧本，不写视觉设定、整片计划或分镜；未确认分镜，不准备成片任务或生成媒体。确认片长、点击“生成分镜”、Task Plan完成、内部复核通过都不等于采用稿件，不能合并、代答或跳过这两次确认：
1. 剧本：使用 short-drama-develop / short-drama-write，独立保存完整可拍剧本 job_id=script，保留来源想法。保留人物、剧情、完整对白、动作、停顿与反应，不删词、加速凑时长。仅补问会实质改变剧情的问题。保存后 read，完成必要估时与片长确认后，必须 prepare_confirmation(confirmation_kind=advance) 并原样调用 AskUserQuestion 确认采用剧本；等待真实用户选择“确认采用并继续”且 read 显示进入 storyboard 后才继续。
2. 分镜：依次用 short-drama-assets 写 assets，short-drama-storyboard 写 plan 和每镜 storyboard。先按内容推荐片长与自然动作单元规划全片节奏、人物道具状态、轴线和镜头交接。同机位、同一主要变化的连续动作优先保留为完整镜头，不把每个动作或每句对白各拆一镜；不能为了短目标增加切镜数。每镜按完整可演事件推荐预算后再分配时长；过长只在语义/可见状态闭合点拆段，不暗示模型支持无限长镜。state.timing.pacingWarnings会提示连续3镜短于3秒，需要说明是否刻意快剪/蒙太奇；3秒不是硬下限，不机械拉长所有镜头。逐边界写明前镜交出、后镜接入与具体切点：身份、食物/道具种类颜色、门窗布局、人物位置、入场方向、视线和动作进度沿用固定实体ID；同场正常换机位不能改变这些事实。镜尾安排在完整动作/对白后的可剪切点，不把下一动作刚起头当本镜结束；时间不足先解决预算，不默认叠化或用“自然过渡”代替交接。plan 保留 assets/plan，声明全部镜头的稳定ID、durationMs、从1连续的order与dependsOn，完整才 sealed=true。逐镜 write：唯一“时长：N 秒”行（最多三位小数）与 durationMs 一致，并附 timing.events 的 kind/startMs/endMs/description/basis，单位毫秒，覆盖完整对白、动作、停顿、反应，明确文本估计而非实测；顺序事件依次排，确可并行才重叠，不能按总字数除固定语速。每镜保存后 read 第二遍逐句核算，再 review_timing(job_id,expected_revision,expected_content,passed,notes,timing) 记录依据，任何改稿使旧复核失效。全镜合计满足目标，不固定镜数、不漏镜。写不下就向用户说明延长/重分配/改剧本冲突，不偷改目标。全部保存并完成逐镜复核后 read，本次生成分镜到此结束，保留分镜组并停止；不能 prepare_confirmation(advance) 或用 AskUserQuestion 推进成片，等待用户点击分镜分组上的“生成视频”。该按钮由可信界面采用分镜并推进到 film 后，新的生成视频请求才继续成片。
3. 成片：先确认基本参数，再用 short-drama-image-prompts / short-drama-video-prompts 登记完整生产清单。图片声明 imageRole=character/scene/keyframe/other，不能把角色图错标来跳过检查；默认按真实结果逐段续拍：先生成并确认第一段首帧→以首帧和本段脚本生成视频→验收并截取实际剪辑尾帧→作为第二段首帧继续本段后续脚本，依此循环，不预先为每段生图制作尾帧。逐段选择实际支持的图生策略：优先image_to_video，仅传first_frame；不支持时用reference_image_to_video，把首帧作为role=reference_image且primary=true的唯一主图，其余角色图/场景图等作辅助，在实际prompt中明确首帧主导且不是严格首尾控制。仅明确要求精确结束画面，或当前模型只有首尾帧能力且已说明并确认时才选first_last_to_video，登记计划尾帧生图任务，生成后仍截取真实尾帧。不得假设所有模型支持多图或伪造首尾帧能力。首帧是当前机位下的冻结起点，不是角色板或空场景图。优先复用状态匹配的真实素材；缺失首帧登记imageRole=keyframe任务，列入生成清单。同场后镜优先继承已确认的实际剪辑尾帧：reference使用{tailOfJobId:前一视频ID}提前声明符号依赖，只有前段验收后Host才解析真实图片，不修改已批准的未来请求。同场连续动作默认直接作为first_frame或primary参考，不额外调用生图复刻尾帧；boundary=action必须引用前段实际尾帧或由真实尾帧派生，不能只继承前段首帧冒充真实进度；换机位则新keyframe图用image.reference={tailOfJobId:前一视频ID}图生图调整，验收后再用于视频。换场景不机械接旧尾帧，按新场景准备。不能逐镜独立文生图重造场景，也不把计划尾帧冒充实际输出。单图编辑能力不足时报告缺口，不降级无参考。media 是结构化请求；model及可补齐的运行参数默认省略，由Host绑定已选图片模型和已确认视频设置，参考只能用真实nodeId、依赖jobId或前段已确认尾帧tailOfJobId，不伪造路径。视频 members=[{shotId,sourceStartMs,sourceEndMs}] 恰好覆盖每镜一次，区间长度等于 durationMs，不超请求时长；先按成员完整表演预算推荐任务时长，再取任务4–15秒整数与当前型号、模式、分辨率合法档位的交集，不能一律用默认5秒或最低档。无合法时长须说明冲突；多镜联合必须确实支持，同机位完整动作能留一镜就不为减少调用伪造多机位容器。每个video登记continuity={sceneId,previousVideoJobId?,boundary,startState,endState,transitionIn,transitionOut}。片头boundary=opening；其余previousVideoJobId指镜序前一视频，boundary按接动作action/接视线eyeline/正常切镜cut/时间省略ellipsis/换场scene_change选择。startState/endState用相同实体ID映射到简短可见事实；同场连续边界后镜startState必须逐项等于前镜endState，机位变化另写prompt。transitionIn写如何接前镜、transitionOut写交给后镜的姿态/方向/可剪切点；省略和换场写因果依据，不一律首尾帧硬续接。transitionOut还要说明前段已完成动作/对白、仍在进行动作的阶段和方向，transitionIn说明从此状态接着做什么，media.prompt只写本段后续脚本。Host把前段交接上下文、这些字段及members的实际剪辑出点编入视频请求，明确不重新进场、不重演前段、不倒退动作、不抢演后段；把startState单独编入首帧图片请求；含约束后的完整视频prompt不得超2000字符，留足预算，不截断。project 依赖全部视频。清单完整 sealed=true 后 read，通过原生生成内容问答说明将生成哪些图片或视频及其参数，只确认尚未确认的具体任务；不展示积分估算、不询问费用、不让用户接受未知报价，稿件确认不等于确认生成。
videoSettings.mode是用户已确认的策略，当前段可信问答保存的startChoice.mode优先；除此之外不可在清单里换成其他模式；Agent传video_mode不是用户同意首尾帧例外。旧未接单视频的默认首尾帧策略由Host重新签发当前策略确认；若read.recovery.video_strategy_repair或next_action指向repair_video_strategy，先调用Host原子恢复，不让Agent自行重抄、猜补整片清单，也不重复给用户旧生成问题。Host保留project装配任务和全部镜头/剪辑区间，缺装配元数据自动补齐；连续动作必须接前段实际剪辑尾帧tailOfJobId，不得改成继承前镜首帧的同源引用。恢复后read，只依据recovery.plan_repair.issues的field/jobId/missing_ids定向修订真正缺少的视频正文/分镜映射/导演状态，不根据“计划不完整”反复试封口。Host可清理退役任务确定绑定、未锁定/未忙碌/无其他制作引用的空占位；真实素材、无可靠归属的空容器和资源文件保留，plan.remove_job_ids本身也保留原节点/文件与已接单记录。失败任务修订时若目标仍为空，复用原nodeId并归档旧终态请求后原位写回，不留下旧空壳另建新图片；原目标已有真实内容则保留旧素材再建版本，不覆盖用户补入内容。生成问题题干只说明图片/视频数量与续拍方式，模型UUID、原始模式、参考和完整参数保留折叠详情，不主动在聊天复述。
角色图、场景图和首帧完成后，先读取并实际观察图片：检查多余/缺失肢体、关节连接、左右对应、比例、身份和服装；不符合生物学规律就说明问题，不声称通过。首帧还须与前镜/共同底图核对豆种、猫的身份、碗的位置、入口、运动方向与起点状态；不合格不能进入视频。随后 prepare_confirmation(image_review)＋AskUserQuestion 展示实际图供用户确认。未确认、拒绝、取消、图片被替换后均不得生成依赖视频。需要修图保留原图，用新任务登记修订并确认要重新生成的内容，不自动重试扣费；不要修改原任务假装从未生成。无法可靠观察就明确请用户验收，不能凭提示词宣称正确。
制作已进入production后，付费媒体只通过canvas_production(run)执行，不绕开状态机直接media_generate_image/media_edit_image/media_generate_video批量生成再写回。execution.active_media_job_ids是当前段唯一可准备范围；后续镜头不能塞进本段dependsOn，也不提前为全部镜头建图片/视频占位。按 execution.active_video_job_id 逐个视频：当前视频必要依赖→实际首帧与必要角色/场景验收（仅精确终点控制例外才另生计划尾帧）→该视频→prepare_confirmation(video_review)原生问答播放实片并自动截取实际剪辑尾帧→真实用户确认，再准备下一镜；不先批量生成全部关键帧。approved_job_ids只表示已有许可，不是本轮可执行列表；只执行当前段run_job_ids及原任务resume_job_ids，无需再次授权，未来段即使已批准也等前段验收；payment_required=false 是无需新授权，不是未授权。每次 next_action 成功后 read 自动继续。有依赖待完成先做已授权上游，不误报费用不足；blocked_tasks 的缺参/能力/余额/权限问题修正实际原因，没有任务ID不能说正在生成。
unknown 不是失败或一分钟冷却证据：本次用户点击继续时，execution.reconcile_job_ids 只查询原任务一次；仍未知就保留ID和原错误并暂停，不 sleep、不试其他镜头、不换模型重登记或重复授权。旧版 unassigned_generation_tasks 保留核对，不能丢弃。已接单恢复只查询，不新POST。
旧film分镜仅镜长元数据缺失或等价格式问题，按 read.recovery.timing_repair 使用 repair_timing(expected_revision,expected_content,timing)，不传 content；随后 read 和 review_timing，保留原叙事、授权、submitted、供应商任务ID及成功素材，不 advance 回退清空。实际剧情、数值镜长、来源或素材变化不能借补录放行。
逐段实际检查剪辑出点前是否完成动作和完整发声、相邻入出状态是否匹配；不能拿请求中的计划状态冒充实际视频观察结果，无法观察就明确待人工验收。execution.continuity_issues有问题时按read.recovery.continuity_repair修订未提交计划，保留原接单和成功素材，不绕过校验、不自动重复付费。每段视频生成后必须read并按video_review让用户验收，不以completed状态或计划尾帧冒充已确认；尾帧按最终镜序中最后使用区间的出点截取，不按文件自然结尾或最大素材时间猜。原生界面复用现有截帧能力，确认后把真实尾帧与验收原子保存；未确认不能生成下一段或compose。拒绝/暂缓就停，需重拍时plan该job并retry_rejected=true，Host保留原节点/原请求/原供应商任务并分配新节点，新生成确认要重新生成的内容，禁止自动重复扣费。全部真实视频逐段验收通过后 compose，按镜序和真实区间装配工程；不黑帧、静帧、循环、删失败镜头冒充完整成片，不自动配乐/转场掩盖问题，工程保存不等于MP4已导出，画面与表演仍待验收。
model及可补齐的运行参数默认省略，由Host绑定已选图片模型/默认参数及已确认视频设置，已登记请求优先；不查找或抄写已选模型ID。只在用户显式换型号或创作规划确需核对能力时读取media_models，必要时用media_get_video_model核对video_config，不把能力查询作为沿用已选模型的前置步骤，不扫描本地配置或重复选型号。显式参数仍须符合用户确认和实际能力，不猜测未声明能力，不向用户展示原始目录JSON。`
}
