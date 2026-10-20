---
name: short-drama-production-protocol
description: 分镜与视频 workflow 自动加载的共享步骤协议；定义持久状态、用户确认、原子保存和恢复，不单独启动制作。
---

# 原生制作公共协议

- 两个 workflow 共用同一 root_id 的制作记录，不复制制作状态。Workflow 只编排当前步骤，document/production/execution/recovery/next_action 才是制作事实，不猜聊天进度。恢复时先 read，再选择符合真实阶段的步骤，不重做已完成内容。
- 按 next_action 在同一轮继续：required_arguments 结合 document 中真实正文补齐，只传 arguments 与补齐字段，不把 source_node_id、note 等提示元数据当参数。每次写入或确认后重新 read，以最新 revision 决定下一步。普通读取、估时、内部复核静默执行，仅实质阻塞或用户决策才简短说明。
- prepare_confirmation 带最新 expected_revision，AskUserQuestion 原样传 questions 并在同一轮等待。界面先保存真实回答再返回，回答后 read 继续，不要求用户再发“继续”。取消、拒绝、暂缓或修改要求就暂停依赖动作，不循环重问。Agent 不能调用 answer_confirmation/advance/approve/set_duration 冒充用户确认。用户暂停时用 Workflow 的 paused outcome 进入 pause 步骤，再 ended 结束本次执行，不改变或删除制作记录，也不把阶段计划标为完成；后续启动重新 read 恢复。Workflow 执行结束不是制作完成，不使用会永久锁住同名 workflow 的 cancelled 终态。
- 剧本采用与分镜采用是两个独立的强制用户确认点：未确认剧本，不写视觉设定、整片计划或分镜；未确认分镜，不准备成片任务或生成媒体。剧本采用用签发问答；分镜采用只由分镜组“生成视频”按钮记录并推进 film，不能用 advance 问答替代按钮。点击按钮不代替后续逐段生成确认和媒体验收。
- 视频生成后由片段分组卡片“确认此片段”验收，保存实际剪辑尾帧；验收本身不继续。用户可随时选择任意片段独立生成或重做，“生成下一段”只是导航，不要求前段验收、其他段完成或整片封口；末段确认后由“预览整片”直接装配并打开工程。read.recovery.segment_card 存在时结束当前轮/进入 paused，等待卡片操作，不签发 video_review 问答、不用聊天代替卡片、不自动续作或 compose。accept_segment/continue_segment/preview_film 仅可信UI调用；拒绝用同一卡片的reject_segment可信保存，Agent不得冒充。
- 原生 Task Plan 按 read.agent_plan.entries 同步：TaskList 精确匹配 subject=entry.content，再 TaskGet 核对 metadata.production_root_id/stage，缺失才 TaskCreate（description、metadata 原样保留），并按真实 entry.status TaskUpdate。计划完成不等于媒体完成，不另建自定义面板。
- 所有制作文稿用 canvas_production(write) 原子保存，不用通用正文编辑工具绕过制作记录。变更带最新 expected_revision，expected_source_content 绑定来源（script 来源 root，其余来源 script）；修改已完成正文还需 expected_content。冲突先重读，保留并发修改，不盲目重放。sealed 只表示清单完整，不表示用户采用或媒体完成。Bash 仅用于无副作用的正文字符计数等内部核算，不写临时文稿、不改 Host 文件、不扫描本地配置，不用 shell 网络请求绕过媒体工具或授权。
- 时长以 production.targetDurationMs 为唯一用户目标，不能自行修改或由分镜合计反推。时长修复严格执行 read.next_action / recovery.timing_repair.action：分镜阶段用 write（携带当前 expected_content、script 的 expected_source_content 和真实 timing），不调用仅限 film 的 repair_timing；film 阶段用 repair_timing 只修等价镜长元数据，再 review_timing，保留剧情、授权和任务ID，不回退重建；真实剧情、镜长或素材变化不能借补录放行。按 read.recovery 定向恢复，不重建整份制作。
- 任意片段修订无需加载或推进整片workflow，直接prepare_revision 明确目标、保留/续作范围、首尾实际来源与受支持配置，再原样原生问答；确认只新建版本，不授权生成，不改已采用分镜正文、对白、镜长和顺序。旧版本/原请求与旧工程保留，archived_tasks 只用 resume_version(node_id) 查询原ID，未封口的新计划不能阻塞所选片段生成或原任务查询；前后衔接风险只提示，不阻止用户选择。新素材另行逐段授权验收，另存新工程，不自动级联重做后段。
- 保留画布排布、已保存文稿、真实素材、供应商请求和任务 ID。remove_job_ids 不删除真实素材。失败任务原目标为空时复用 nodeId 并归档旧请求，已有真实内容则保留旧版。旧 unassigned_generation_tasks 保留核对。
