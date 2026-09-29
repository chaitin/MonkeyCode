# PPT Designer 审批与进度

1. 阅读材料；公开主题先并行检索并写下 `research.md`，再用金字塔原理确认受众、章节、证据和严格素材。大纲选择需要确认时用 `AskUserQuestion`。
2. 确认视觉方向；已给定明确风格或用户免审批时不用重复询问。
3. 用 `canvas_create_html` 制作一张真实的 HTML 样张，写入、提交并截图检查后，再用 `AskUserQuestion` 请求确认。样张是最终页的一部分，不是图片占位。
4. 逐页制作 HTML：每页先运行 `pick_layout.mjs` 从 660 份本地 WorkBuddy 排版中抽取对应角色的一份，填字并删去无内容区块，连同本地资源复制到 Artifact，再提交并截图 QA，立即出现在画布。页序由 `slide_index` 决定。不能等导出 PPTX 才展示进度，导出也不再改排版。
5. 调用 `canvas_prepare_pptx` 生成当前画布页序与 Artifact 清单；使用 `scripts/export_editable_pptx.mjs` 导出，不回退整页图片。
6. 检查导出的页数、原生文本/形状、素材、中文字体和与画布预览的差异；重做不合格页面再导出，最后报告准确路径与限制。

一个阶段的完成证据应是已确认选择、已提交的画布节点及截图、Host 生成的导出清单或可检查的 PPTX 文件，而不是聊天里的口头完成声明。若导出器或浏览器不可用，报告 blocker，不冒充交付。
