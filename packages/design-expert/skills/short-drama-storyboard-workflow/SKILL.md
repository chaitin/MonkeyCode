---
name: short-drama-storyboard-workflow
description: 完整文稿创作及流程文稿专用入口；按需自动写剧本、真实采用、视觉设定、可编辑分镜组与逐镜保存复核，保留已有成果，不生成媒体。
---

# 生成分镜 Workflow

首次通过 Skill 加载本技能，再用 Workflow 选择 `storyboard` route；已有同名活动 workflow 时先 `Workflow(action=status)` 恢复当前步骤，不重复加载或选择 route。流程定义在 workflow.json，不在按钮消息里复制。每完成当前步骤立即 `Workflow(action=complete_step)`，按返回的下一步执行；步骤技能自动加载，不重复调用 Skill。

以启动消息的独立操作root_id为准，read读取source及输入。想法／方案先自动创作独立script，script_review真实采用后继续视觉设定和可编辑逐镜分镜组；不预建“视频制作方案”，用户可按目标时长删改合并并重新复核；已有完整script可直接复用，不强制重写。来源快照只防止改写输入，不是删除剧本创作。用户已点击开始，不再询问是否开始；必要剧情决策、剧本采用和目标片长仍由真实用户决定。优先遵守本 workflow 与公共协议，创作技能中的通用写回、额外停顿和旧生产指令不覆盖原生制作路径。

普通“生成分镜”请求只生成到分镜为止。用户另行点击分镜组“生成视频制作方案”时，同一route从inspect恢复，先按本次root_id/job_id读取，recovery.video_plan存在才进入video_plan步骤；仅为其指定组保存完整方案文稿，完成后即结束，不加载视频workflow、不生成媒体或问答授权。最新 read.recovery.storyboard_complete 存在才表示真实正文保存与逐镜复核完成；缺失时按 next_action 继续内部工序或说明实际阻塞。完成后结束 workflow 并保留画布排布，不检查视频入口，不提示制作视频按钮、不创建视频任务或工程、不启动视频 workflow。发生暂停或阻塞时不声称分镜已完成。
