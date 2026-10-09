# PPT Designer 审批与进度

1. 阅读材料；公开主题先用已加载的 `mcp__monkeyai_browser__browser_research` 获取候选结果，自主选择多个可信 URL，再用 `mcp__monkeyai_browser__browser_builtin_open` 逐个读取正文；只有内置流程不可用时才回退 `WebSearch` 和 `WebFetch`，再写下带来源的 `research.md`。搜索摘要不是证据，ToolSearch 也不是检索。然后用金字塔原理确认受众、章节、证据和严格素材。
2. 按 `audience-and-story.md` 对齐场合和详略。缺了才用 `AskUserQuestion` 一轮问完，最多 3 个，选项按本次主题现写，然后停止。这一轮不要写风格口令。
3. 场合和详略已经明确后，若还没有风格选择记录，调用 `design_await_style_choice` 并在同一轮等待返回；挂起的工具调用会弹出设计风格推荐卡片，不得结束或取消当前轮次。不要用 `AskUserQuestion` 确认视觉方向。已有风格选择记录时不重复询问。
4. 用户选择或跳过后，先写 `STORY.md` 和 `DESIGN.md`，分别得到 `story_ok` 和 `design_ok`；再按 `visual-assets.md` 写覆盖全部页的 `visual-plan.json` 并得到 `visual_plan_ok`，之后才能用 `canvas_create_html` 制作真实 HTML 样张。顺序见 `construction-flow.md`。样张是最终页的一部分，不是图片占位。
5. 逐页制作 HTML：先读取 `visual-plan.json` 当前页的 visual_type、role、source、description，严格准备图片/图表/图示/表格/数字视觉；再按当前内容运行 `pick_layout.mjs --style <同一风格> --intent <结构> --density <密度> --items <数量> --image <位置>`，从正确页面角色中确定性选择匹配排版。保留构图，把模板视觉统一映射到 `DESIGN.md` 的全局主题令牌，删除无内容区块；章节过渡页固定复用同一模板。连同本地资源复制到 Artifact，再提交并截图 QA，立即出现在画布。页序由 `slide_index` 决定。不能等导出 PPTX 才展示进度，导出也不再改排版。
6. 调用 `canvas_prepare_pptx` 生成当前画布页序与 Artifact 清单；使用 `scripts/export_editable_pptx.mjs` 导出，不回退整页图片。`data-ppt-chart` 页面必须产出对应图表 XML 和嵌入式工作簿。
7. 检查导出的页数、原生文本/形状、素材、中文字体和与画布预览的差异；包含图表时检查 Office/WPS 中的类型、数据、系列、颜色和可编辑性；重做不合格页面再导出，最后报告准确路径与限制。

一个阶段的完成证据应是已确认选择、已提交的画布节点及截图、Host 生成的导出清单或可检查的 PPTX 文件，而不是聊天里的口头完成声明。若导出器或浏览器不可用，报告 blocker，不冒充交付。
