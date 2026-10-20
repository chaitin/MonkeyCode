---
name: short-drama-video-workflow
description: “生成视频”及“继续制作”入口；消费已采用的分镜，确认视频设置，逐段生成后停止，由片段卡片验收、启动下一段及预览整片。
---

# 生成视频 Workflow

本workflow用于首次整片规划；用户选择具体片段生成或重做时，直接按canvas_production的所选片段状态执行，不必加载或推进整片workflow。首次整片规划通过 Skill 加载本技能，再用 Workflow 选择 `film` route；已有同名活动 workflow 时先 `Workflow(action=status)` 恢复当前步骤，不重复加载或选择 route。流程定义在 workflow.json，步骤技能自动加载，不重复调用 Skill；每完成当前步骤立即 `Workflow(action=complete_step)`，不能先执行后续步骤再补报。

可信界面已通过“生成视频”按钮采用全部分镜并推进 film，或恢复已有 film 制作；不重复询问是否开始、是否采用分镜，不重写上游文稿。先 read 验证真实阶段，未进入 film 就报告具体阻塞，不自行补做剧本、分镜或冒充用户推进。与分镜 workflow 共用原制作记录。

流程控制属于片段卡片与Host状态机，不属于Agent：生成落盘后结束当前轮，用户点“确认此片段”保存验收与实际尾帧；用户可随时选择任意片段独立生成或重做，“生成下一段”只是便捷导航，不是生成门槛。末段点“预览整片”直接装配并打开工程。read.recovery.segment_card 存在就走 paused，不调用 prepare_confirmation(video_review)、不以 AskUserQuestion/对话代替卡片、不自动续作或 compose。

首次视频规划先按 [视频任务编组](references/video-task-grouping.md) 核算完整表演与素材余量、匹配真实合法档位，再尝试合并兼容的相邻短镜；不预设镜数配额或默认一镜一任务。已登记计划优先恢复，不为减少调用重排已授权/已接单任务。

任意片段（未生成、生成中、已采用、已合成）均可走 `revision` 步骤：默认仅目标片段、保留其他段，一次确认本段首帧和尾帧来源或不用、受支持配置；仅用户明确续作才扩大范围，再 `prepare_revision` 签发原生方案。确认只创建新版本，不授权生成；不改已采用分镜的正文、对白与镜长，保留旧素材、供应商任务与工程，新版单独生成验收并另存新工程，不要求前段采用、其他段完成或整片封口；衔接风险只提示，不阻止用户选择。旧版本仅 `resume_version` 查询原ID，不重新提交。

本 workflow 与公共协议优先于创作技能中的上游脚本、通用写回和批量生产流程。分镜媒体只用 canvas_production(run)，不走直接媒体工具；同画布明确独立的非制作素材不属于本 workflow，应按独立请求处理，不能把它作为绕过制作确认的入口。媒体结果必须先展示，再由用户决定采用、修改或重做。
