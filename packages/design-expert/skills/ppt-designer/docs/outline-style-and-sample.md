# 大纲、风格和 HTML 样张

1. 阅读 `content-research-and-evidence.md` 和 `audience-and-story.md`。先完成并行检索并写下 `research.md`。场合、详略或目标说不清时，先问再停，不要进入风格卡。然后按金字塔原理写出核心结论、章节子结论和页序。大纲逐页记录所属章节、页面类型、版式骨架、标题/可验证结论、叙事作用、关键文字、来源与证据状态、严格素材映射及视觉表达理由。这些先写入 `STORY.md`，不预先排死具体模板文件。写 HTML 时再运行 `pick_layout.mjs --style <同一风格>`，只填文字，不改颜色 class；不要复制外部 `.tpl`。未知数字不得虚构。
2. 视觉风格由会话里的设计风格推荐卡片决定，不使用 `AskUserQuestion` 列出方向。场合和详略已经明确、且还没有风格选择记录时，回复必须原样包含「请先选择一个设计风格」并停止本轮。用户提供参考文件时，选择或跳过后再查看渲染页，提取颜色、字体、留白和素材语言。可参考本 skill 的 `references/*.md`，不机械复刻版式。
3. 用户从卡片选择或跳过之后，选择一个能代表整套文稿的内容页，在对应最终 `slide_index` 用 `canvas_create_html` 建真实页面。写返回的 `artifact_path/index.html`，需要素材时通过 `canvas_add_artifact_asset` 导入；调用 `canvas_commit_html` 并以 `canvas_capture_preview(node_id=...)` 检查真实渲染。完整流程见 `html-slide-and-export.md`。
4. 样张检查通过后直接继续后续页面，不要再询问是否沿用当前视觉方向。样张保持为该页最终 HTML 页面。其余页面沿用已选风格的颜色、字体和装饰语言，但必须按该页大纲里的骨架重做构图，不得复制样张的分栏和卡片结构。
5. 不生成整页 PNG 充当样张，不用图片节点或空白 HTML 占位；不在用户确认之前生成整套页面，也不静默将 HTML 转为截图式 PPTX。
