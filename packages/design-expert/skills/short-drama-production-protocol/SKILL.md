---
name: short-drama-production-protocol
description: 分镜创作、视频制作方案文稿及历史原任务恢复的共享协议，不编排新媒体生成。
---

# 独立创作操作公共协议

本协议用于分镜 workflow 和方案文稿保存。新图片、视频请求按用户明确范围直接使用通用媒体工具，不启动短剧或视频 workflow，不要求旧视频制作记录，不新增费用确认、逐段参数确认、首尾帧编排或强制逐段验收阶段。选中方案要求修改、生成图片或视频时，先读取最新正文；缺少关键输入或与模型能力冲突才询问。

## 分镜与文稿

- `create_storyboards(root_id来源,operation_id,expected_source_content)` 新建分镜方案，返回新的 root_id；同稿可有多个方案，同次重试复用 operation_id。界面已经创建时直接 read，不再创建。此工具不负责新媒体生成；生成图片或视频使用通用媒体工具。
- `source`、`inputContent` 是本次操作的不可变来源；来源更新只列 `state.sourceUpdates` 差异，不覆盖下游、不级联重生成、不撤销已提交请求。读取创作输入以快照为准；旧方案、媒体、原请求、历史及工程保留。
- 以 `canvas_production(read)` 的 document/production/recovery/next_action 为事实，不猜聊天进度。required_arguments 是待补字段，不是工具参数；用 arguments 加真实所需字段。变更带最新 expected_revision；写正文带 expected_source_content，修改已保存正文带 expected_content，并发冲突重读，不覆盖人工改稿。
- 分镜操作保留完整内部创作：想法或方案先自动生成独立 script，再以 script_review 经真实用户采用，自动继续视觉设定与可编辑分镜组；已有完整剧本直接复用，不强制重写。真实采用保存 adoptedContent；下游使用采用快照，手工改稿不自动覆盖已有成果。流程文稿使用专用工具，write 原子保存正文和状态；inputContent 是外部只读输入，不可写。
- 每次 plan 必须同时传 jobs 数组与 sealed 布尔值：登记中 false，清单完整 true；仅更新封口或 remove_job_ids 也传 jobs: []。只登记分镜，不登记媒体任务。sealed 不是永久锁定、内容采用或生成授权；报错按具体缺失字段修正，不靠改镜长或来源正文试错。
- 分镜方案 targetDurationMs 由用户确认，不从分镜合计反推。recommend_duration 按完整来源或完整剧本的对白、动作、停顿、反应和交接时间线估时，顺序累加、真实并行才重叠，不按固定字速。来源暂估后先写完整剧本，不询问片长；已有可行目标沿用。
- prepare_confirmation 只支持 duration 和 script_review。带最新 expected_revision，原样 AskUserQuestion 并在同轮等待；Host 先可信保存真实回答再返回，回答后 read 继续。Agent 不调用 answer_confirmation/set_duration 冒充用户。取消、拒绝、暂缓或自定义修改不是采用，不循环重问。
- 时长延长与内容取舍只用 `prepare_confirmation(confirmation_kind=duration)` 的同一道题，由 Host 一次保存；不另拟“延长到N秒”普通问题后再问一次目标片长。目标已保存且可容纳内容就继续，不再确认相同目标。自定义反馈须理解全部附加条件，不截取数字、猜目标或丢弃剧情要求，不自动删改。
- 每镜唯一规范时长行及完整 timing.events，保存后独立 review_timing。正文、镜长或预算变化使复核失效，不批量默认通过，不删词、加速或拆碎镜硬塞。用户明确缩短时可按其取舍删、改、合并、重排；remove_job_ids 原子移除分镜及文本，清理依赖并重排 order，不删除实际媒体或历史快照。重新核对的短版不受原剧本推荐锁死。
- 分镜组必须先于视频制作方案完成。用户点击分镜组“生成视频制作方案”后，可信界面 prepare_video_plan 仅在原 storyboard 操作登记绑定该组的 plan 文稿任务；所有 read 保留本次 job_id，按 recovery.video_plan/next_action 用当前已复核分镜 write，保存即停止。方案包括分段、逐镜秒段、核心镜长、生成时长建议、逐端余量、首尾画面与参考要求、衔接、声音及完整执行提示词。未知模型参数标待确认，不伪造已选参数。方案放该组右侧，不建媒体占位、视频操作或工程。保存方案不是媒体生成授权，也不限制后续用户自由使用方案。

## 历史原任务

已有 video 记录只保留读取和原请求恢复，详见 [原任务恢复契约](references/production-contract.md)。read 不推荐新生成、修订、参数确认、图片采用或下一段操作。

- 按 `recovery.submitted_tasks` 的 job_id/node_id 定位用户明确选择的原请求，包括 revisions.baseJobs 的归档版本；只用 `resume_task(node_id)` 查询原任务，完整请求必须与持久记录一致。
- unknown 不是失败；每次用户继续最多查询原任务一次，仍未知保留 ID 和诊断并暂停。不 sleep、不新 POST、不换模型重试、不重新授权或重复计费。没有实际供应商任务 ID 不能声称正在生成。
- 恢复结果只归原节点及原版本，不修改当前其他版本、分镜、引用或参数。旧确认仅作为历史数据，不能继续回答或触发新生成；缺失产物不是新提交授权。
- 工程是独立产物；用户明确要求时，使用通用画布装配能力处理选定的实际媒体，保留源素材及已有人工剪辑。工程保存不等于 MP4 导出。
- 不投影固定三阶段 Task Plan，不把未委托的视频或装配当待办。暂停用 Workflow paused→ended 结束本次执行，不删除记录；本次明确请求恢复时重新 read。
