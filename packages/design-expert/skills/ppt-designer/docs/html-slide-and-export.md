# HTML 页面与可编辑 PPTX 导出

## 单页规范

- 每个画布 HTML 节点是一个完整的、已提交的 1920×1080 页面，`slide_index` 必须唯一、连续，从封面 1 开始。每页根节点必须有相同的 `data-deck-theme`，并在 CSS 中声明相同的 `--deck-background`、`--deck-text`、`--deck-primary`、`--deck-accent`、`--deck-radius`、`--deck-shadow`、`--deck-font-title`、`--deck-font-body`；导出检查会拒绝缺失或不一致的页面。
- `index.html` 使用真实标题、段落、表格单元格和简单 CSS 图形。Office 原生图表按 `native-charts.md` 使用 `data-ppt-chart`、惰性 JSON 数据块和确定性 SVG 预览。整页截图、整页背景图（承载文字）、Canvas 绘制文字、将正文转为 SVG path、伪元素承载核心文本都不符合可编辑交付。
- 可用 `media_generate_image` 制作照片、插画或纹理；通过 `canvas_add_artifact_asset` 导入到 HTML，保持为独立 `<img>`，不要让生图工具绘制标题、数字和图表标签。
- 为可编辑性采用静态布局和清晰字体，不依赖 JS 运行后才出现的文字、动画揭示、远程字体/CDN、CSS 滤镜及复杂混合模式。页面真实截图通过后再继续。
- `canvas_capture_preview` 只传单个 `node_id`；它用于 QA，不用于 PPTX 组装。不要传 `include_node_ids`。

## 版式必须换，视觉规范不换

样张批准的是整套唯一的颜色、字体、页面背景、圆角、阴影、页眉页脚、线条和装饰语言，不是 DOM 结构。后续每页必须先套用这些全局令牌，再使用不同构图。禁止把样张的 `grid`、列数和卡片数量复制到后续页。默认失败形态是：每页标题在上，下面三张等宽圆角卡片。看到这个骨架连续出现，先改构图再提交。

每一页的区域位置来自 `scripts/pick_layout.mjs --style --intent --density --items --image`。`--style` 和视觉令牌由 `design-branches.md` 与 `DESIGN.md` 决定，全套不变；其余参数来自当前页内容。不是从下表现编，也不是把样张结构复制过去。下表只用来核对抽中的排版有没有选错角色：

| 角色 | 骨架 | 不要做成 |
| --- | --- | --- |
| 封面 | 大标题加一句副题，大留白 | 内容卡片墙 |
| 过渡 | 章号加一句子结论 | 正文列表 |
| 论点 | 一侧结论，另一侧一条证据 | 三等分卡片 |
| 数据 | 一个主数字，少量辅助指标 | 等权指标卡 |
| 流程 | 步骤用线或箭头连起来 | 每步一张相同卡片 |
| 比较 | 两栏或真实表格 | 三张相同卡 |
| 案例 | 情境 / 动作 / 结果，图只占一侧 | 图文都塞进卡片 |
| 时间线 | 一条轴，事件挂在轴上 | 纵向卡片列表 |
| 总结 | 比内容页更疏，少数结论加行动 | 再复制内容页 |

硬规则：

- 相邻内容页不能共用同一骨架：列数、主区域位置和区块数量都相同，即视为同一骨架；但所有章节过渡页必须复用同一骨架。
- 同一骨架在整套文稿里最多用两次，且不能相邻。封面、过渡、结束页不得套内容页骨架。
- 只改字号、改文案或改强调色，不算换版式。
- 不为了多样而加空装饰、假图表或无意义分栏。内容只有一件事时，用大留白，不要凑满三列。

## 导出前清单

调用 `canvas_prepare_pptx`，由 Host 按当前画布已提交节点的 `slide_index` 生成 `slide-manifest.json` 并返回 `manifest_path`。不要手写清单。导出器拒绝不连续页码和工作区外路径。所有图片必须已导入对应 Artifact；禁止远程图片资源。

画布工具栏的「导出 PPTX」优先调用 `monkeyai-design/canvas_prepare_pptx` 生成清单，再由主进程离屏 `BrowserWindow`（Electron 自带 Chromium）完成 HTML 读取、DOM 样式计算和 PPTX 组装；主进程或 preload 尚未更新、以及 Web 版运行时，页面会用同一套 `dom-to-pptx` 引擎直接生成下载文件。两条路径都不要求用户安装 `playwright`、Chromium 或 Chrome。`export_editable_pptx.mjs` 仅作为开发/CI 导出器；开发环境可设置 `MONKEYAI_PPT_CHROMIUM`，缺少依赖时报 blocker，不能转化为让用户手动执行 `playwright install`。

导出器先逐页在隔离的浏览器里读取 HTML 和计算样式，阻止外部网络请求，然后将页面合成临时 deck，通过 MIT 授权 `dom-to-pptx` 导出 PowerPoint 原生文本和图形。临时文件不作为创作来源。输出文件必须位于工作区。

## 验收

- 文件存在、页数和 `slide_index` 一致；打开 PPTX 可编辑标题、正文及基本图形，不是每页只有一张整页图片。有 `data-ppt-chart` 时必须存在对应的 `ppt/charts/chartN.xml` 和 `ppt/embeddings/*.xlsx`，且 Office/WPS 可编辑图表数据。
- 对照画布截图和 Office/LibreOffice 实际渲染检查文字、字号、字体、位置、素材、换行和越界；样式无法忠实转换时调整 HTML，不静默输出截图版。
- `native-charts.md` 已列出的图表类型按原生图表验证；协议未覆盖的复杂图表、原生表格数据或演讲备注要单独验证，没有实现就明确报告限制，不声称完成。
