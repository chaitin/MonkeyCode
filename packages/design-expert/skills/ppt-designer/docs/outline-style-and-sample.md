# 大纲、风格和 HTML 样张

1. 阅读 `content-research-and-evidence.md`。先完成并行检索并写下 `research.md`，再按金字塔原理写出核心结论、章节子结论和页序。大纲逐页记录所属章节、页面类型、版式骨架、标题/可验证结论、叙事作用、关键文字、来源与证据状态、严格素材映射及视觉表达理由。大纲记录页面角色，不预先排死版式。写 HTML 时再运行 `pick_layout.mjs` 从 `layouts/` 随机抽取；不要复制外部 `.tpl`。可将已确认大纲保存为 `outline.md`；未知数字不得虚构。
2. 如果用户提供明确风格，先实际查看参考（PDF/PPT/PPTX 需看渲染页面），提取颜色、字体、留白和素材语言；否则用 `AskUserQuestion` 给出 2–3 个具体方向，推荐项放在最前并标 `(Recommended)`。可参考本 skill 的 `references/*.md`，不机械复刻版式。
3. 在确认大纲与视觉方向后选择一个能代表整套文稿的内容页，在对应最终 `slide_index` 用 `canvas_create_html` 建真实页面。写返回的 `artifact_path/index.html`，需要素材时通过 `canvas_add_artifact_asset` 导入；调用 `canvas_commit_html` 并以 `canvas_capture_preview(node_id=...)` 检查真实渲染。完整流程见 `html-slide-and-export.md`。
4. 只在样张已实际出现在画布并通过视觉检查后，才用 `AskUserQuestion` 请求确认。修改原 HTML 节点直到批准；获批样张保持为该页最终 HTML 页面。其余页面沿用样张的颜色、字体和装饰语言，但必须按该页大纲里的骨架重做构图，不得复制样张的分栏和卡片结构。
5. 不生成整页 PNG 充当样张，不用图片节点或空白 HTML 占位；不在用户确认之前生成整套页面，也不静默将 HTML 转为截图式 PPTX。
