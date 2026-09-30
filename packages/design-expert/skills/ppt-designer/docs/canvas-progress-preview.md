# PPTX 逐页画布创作

一页就是一个 `canvas_create_html` 创建的 HTML 节点，`slide_index` 对应 PPTX 页码（封面是 1）。这是**页面权威来源**，不是图片组装 PPTX 的辅助预览。

- 先 `canvas_get_document` 检查已有页码和节点；每页写返回的 `artifact_path/index.html`，素材通过 `canvas_add_artifact_asset` 导入。
- 每页写好马上 `canvas_commit_html`，调用 `canvas_capture_preview`（只传当前 `node_id`）检查真实排版。通过后再做下一页，不等整个 deck 完成。按完成顺序发布即可，页序以 `slide_index` 为准。
- 样张同样是已提交的真实 HTML 页面。视觉风格由设计风格推荐卡片决定，样张检查通过后不要再用 `AskUserQuestion` 确认视觉方向。不要用单独的图片节点或空白 HTML 充当样张。
- 修改页面时直接改原 Artifact 并提交，不得重复创建同一个 `slide_index`。
- 导出时调用 `canvas_prepare_pptx` 读取这批已提交 Artifact 并按 `slide_index` 建清单；既不读取 Canvas 截图，也不使用图片型组装器。详见 `html-slide-and-export.md`。
