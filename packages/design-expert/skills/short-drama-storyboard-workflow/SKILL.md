---
name: short-drama-storyboard-workflow
description: “生成分镜”按钮入口；复用制作记录，完成必要剧本确认、视觉设定、分镜规划、逐镜保存与复核，在分镜完成时停止，不生成媒体。
---

# 生成分镜 Workflow

首次通过 Skill 加载本技能，再用 Workflow 选择 `storyboard` route；已有同名活动 workflow 时先 `Workflow(action=status)` 恢复当前步骤，不重复加载或选择 route。流程定义在 workflow.json，不在按钮消息里复制。每完成当前步骤立即 `Workflow(action=complete_step)`，按返回的下一步执行；步骤技能自动加载，不重复调用 Skill。

来源只使用启动消息中的 root_id。用户已点击开始，不再询问是否开始；必要剧情决策、剧本采用和目标片长仍由真实用户决定。优先遵守本 workflow 与公共协议，创作技能中的通用写回、额外停顿和旧生产指令不覆盖原生制作路径。

本次只生成到分镜为止。只有最新 read.recovery.storyboard_complete 存在且 recovery.storyboard_video_entry.ready=true 才表示全部分镜保存、逐镜复核及可用分组入口检查通过；ready=false 时按 blocked_reason 继续内部工序或说明实际阻塞，不声称按钮可点。结束 workflow，保留画布排布，提示“分镜已就绪，本轮执行结束后可在分镜分组点击生成视频”；回复文字出现不代表会话已空闲，不在仍有执行或待回答问题时声称按钮已经可点击。不签发分镜 advance 问答、不进入 film、不准备媒体、不自动启动视频 workflow。发生暂停或阻塞时不声称分镜已完成。
