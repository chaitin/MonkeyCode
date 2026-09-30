# PPT Designer 审批与进度

1. 阅读材料；公开主题先用已加载的 `mcp__monkeyai_browser__browser_research` 或 `WebSearch` 并行检索，再写下带来源的 `research.md`。ToolSearch 不是检索。然后用金字塔原理确认受众、章节、证据和严格素材。
2. 按 `audience-and-story.md` 对齐场合和详略。缺了才用 `AskUserQuestion` 一轮问完，最多 3 个，选项按本次主题现写，然后停止。这一轮不要写风格口令。
3. 场合和详略已经明确后，弹出设计风格推荐卡片：回复原样包含「请先选择一个设计风格」后停止。不要用 `AskUserQuestion` 确认视觉方向。已有风格选择记录时不重复询问。
4. 用户选择或跳过后，先写 `STORY.md` 和 `DESIGN.md`，分别得到 `story_ok` 和 `design_ok`，再用 `canvas_create_html` 制作真实 HTML 样张。顺序见 `construction-flow.md`。样张是最终页的一部分，不是图片占位。
5. 逐页制作 HTML：每页先运行 `pick_layout.mjs --style <同一风格>`，从该风格的本地排版中抽取对应角色的一份。只填字并删去无内容区块，不改颜色 class。连同本地资源复制到 Artifact，再提交并截图 QA，立即出现在画布。页序由 `slide_index` 决定。不能等导出 PPTX 才展示进度，导出也不再改排版。
6. 调用 `canvas_prepare_pptx` 生成当前画布页序与 Artifact 清单；使用 `scripts/export_editable_pptx.mjs` 导出，不回退整页图片。
7. 检查导出的页数、原生文本/形状、素材、中文字体和与画布预览的差异；重做不合格页面再导出，最后报告准确路径与限制。

一个阶段的完成证据应是已确认选择、已提交的画布节点及截图、Host 生成的导出清单或可检查的 PPTX 文件，而不是聊天里的口头完成声明。若导出器或浏览器不可用，报告 blocker，不冒充交付。
