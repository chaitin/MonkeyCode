---
name: ppt-designer
description: 在 MonkeyAI 画布逐页创建 HTML 幻灯片，并导出可在 Office 编辑文字和形状的 PPTX。
metadata:
  monkeyai:
    design_type: slide_deck
    assembly: scripts/export_editable_pptx.mjs
---
# MonkeyAI PPT Designer

## 交付契约

`designType=slide_deck` 使用本 skill。**每页已提交的画布 HTML Artifact 是唯一页面来源**；画布立即预览这份 HTML，最终可编辑 PPTX 也从这些 Artifact 导出。不得把 Media MCP 生成的整页图片、画布截图或 HTML 的图片化渲染作为可编辑 PPTX 页面。不使用旧 `assemble_ppt.py` 主流程。

PPTX 中的标题、正文和基础形状应是 Office 原生对象，可直接修改；照片、插画等仍是单独的图片对象，不能承诺照片内部元素可编辑。复杂滤镜、动画、交互和浏览器专属效果可能无法忠实转换，必须在创作/QA 时改为可导出的设计，不得静默截图降级。

## Skill 加载契约

本技能必须通过 `Skill` 以精确名称 `ppt-designer` 加载。加载成功后，`{skill_root}` 只使用当前 `DESIGN_TASK.md` 中 Host 写入的 `Host-provided PPT designer skill root`；禁止用 `Bash`、`find`、`grep`、`Glob`、`ToolSearch` 或其他本地目录扫描寻找、猜测或重建路径。Skill 加载成功前，不得读取或执行本技能的脚本、布局文件或文档；加载失败时停止并报告失败，不要回退到路径搜索。

## 审批和研究

PPTX 必须先调用 OMA Workflow 选择本 skill 的 `create-deck` route，并按 `workflow.json` 逐步推进；不能只靠提示词自行循环。构建顺序以 `docs/construction-flow.md` 为准，设计分支以 `docs/design-branches.md` 为准，页面零件以 `docs/page-parts.md` 为准。内容优先：核心结论、章节判断、逐页证据和“所以呢”没有写清之前，不得挑模板、做样张、生成图片或写 `DESIGN.md`。画某一页之前，先读该页用到的零件节。

- 阅读 `docs/content-research-and-evidence.md`。草拟大纲和写 `research.md` 之前，对公开主题必须先检索。`mcp__monkeyai_browser__browser_research` 已在工具列表里时，同一轮直接调用它获取候选结果；检查候选后由你选择多个可信且相关的 URL，再逐个调用 `mcp__monkeyai_browser__browser_builtin_open` 进入具体网站并读取正文。你可以直接打开任意有依据的 HTTP(S) URL，不局限于搜索页链接。搜索摘要不是证据。只有内置工具未加载、被禁用或调用失败时才回退到已可调用的 `WebSearch` 和 `WebFetch`。不要先用 ToolSearch 找“研究工具”，那不是联网检索。两套流程都不可用时才列出证据缺口。私人公司或未公开客户不免除公开行业、政策、案例和趋势检索。结果必须把来源写进工作区 `research.md`。用户明确要求只用提供的材料，或整套内容都是未公开内部事实时才跳过；搜不到时列出证据缺口，不造数据、不假装搜过。
- 用金字塔原理排章节：先写一句核心结论，再用互不重叠的子结论支撑它，最后才落到页。阅读 `docs/audience-and-story.md` 和 `docs/outline-style-and-sample.md`。场合、详略或目标无法从原话推断时，先用 `AskUserQuestion` 一轮问完缺失项（最多 3 个，选项按本次主题现写）并停止。这时不要写风格口令，也不要创建页面。能推断的不问。
- 上述问题已经明确或用户答完之后，若还没有风格选择记录，调用 `design_await_style_choice` 并在同一轮等待返回；挂起的工具调用会弹出设计风格推荐卡片，不能结束或取消当前轮次，也不要输出风格口令。不要用 `AskUserQuestion` 询问视觉方向或「沿用当前视觉方向」。工具返回后继续当前轮，后续每一页的色彩、字体、留白和装饰必须沿用用户选择消息里的风格名称和描述，以及任务文件中的 Visual style reference，不要另起视觉方向。跳过时才按用户文字或自行决定。
- 风格选定或跳过之后、创建任何幻灯片之前，先按 `docs/story-routes.md` 选择报告/总结、产品/销售、培训/教育、路演/融资或活动/宣传及对应章节流程，再按叙事原则完成工作区 `STORY.md`：核心结论、章节判断、逐页 claim/evidence/implication/transition/visual/visual_role/anti_pattern、数据后的判断和内容边界必须齐全；再写 `DESIGN.md`，其中必须锁定整套唯一的色板（含背景和文本色）、标题/正文字体、圆角与阴影。分别运行 `node {skill_root}/scripts/check_story.mjs {workspace}/STORY.md` 和 `node {skill_root}/scripts/check_design.mjs {workspace}/DESIGN.md`。两者通过后读取 `docs/visual-assets.md`，创建覆盖全部页的 `{workspace}/visual-plan.json`，再运行 `node {skill_root}/scripts/check_visual_plan.mjs {workspace}/STORY.md {workspace}/DESIGN.md {workspace}/visual-plan.json`。没有 `story_ok`、`design_ok` 和 `visual_plan_ok` 就不能进入创建页面步骤。内容页标题必须是判断，不能是「介绍 / 分析 / 总结」。不准把页序改成资料清单。每页必须完成 `create-slide → build-slide → slide-check → commit-slide → review-slide`，并通过真实预览和五视角 Jury 后才允许 `next-slide`。导出前必须运行 `check_export_manifest.mjs`。对于单页的内容结构，可从 `narratives/index.json` 选择一个叙事模板；它只规定信息角色、分组和顺序，不提供视觉样式，也不能把其中的示例文案当成事实。先按叙事树填充真实内容，再从 `layouts/` 选择兼容的视觉排版；不能为了套布局改动叙事顺序。
- 保留已确认内容和样张；局部修改只更新受影响页面，并重新导出 PPTX。

## 逐页 HTML 创作

1. 阅读 `docs/html-slide-and-export.md`。用 `canvas_get_document` 确认当前画布与已有页码，再调用 `canvas_create_html` 创建样张；`slide_index` 是最终页码（封面为 1），宽高默认 1920×1080。
2. 先读取当前页在 `visual-plan.json` 中的 visual_type、role、source 和 description，再写 `artifact_path/index.html`，使用可导出的真实 HTML 文本、CSS 基础图形和独立图片。image/mixed 严格按计划准备素材；默认 balanced 策略每四个内容页至少一张实质图片、每个三页以上章节至少一张图片主导页，不能用图标或纹理冒充。数据页先读 `docs/native-charts.md`，用 `data-ppt-chart` 和 `scripts/native_chart.mjs` 从真实结构化数据生成 Canvas SVG 预览；导出器会写入 Office 原生图表，不得用图片模型生成带数字或标签的图表。必要时调用 `media_generate_image` 生成**不带整页文字的素材**，将返回的 `source_path` 交给 `canvas_add_artifact_asset` 导入该页，并使用返回的相对路径。工具生成失败时停止所需素材的页面，不伪造图片。
3. 调用 `canvas_commit_html`，随后用 `canvas_capture_preview`（仅传 `node_id`）检查实际渲染、文字清晰度、素材完整性、溢出和布局。不能用未提交的 HTML 或空白节点请求样张确认。
4. 样张确认后按 `STORY.md` 的页序继续。**每页完成就提交到画布并做 QA，立即让用户看到，不等待最后导出**。一页没提交，不准做下一页。配图只生当前页，看过再写字。页序由唯一且连续的 `slide_index` 决定。每一页先按 `docs/layout-catalog.md` 运行 `scripts/pick_layout.mjs`，全程传入同一个 `--style`，并根据当前页传入 `--intent`、`--density`、`--items`、`--image`；不得只按角色随机抽取。用返回的 HTML 作构图底稿，将模板的字体、背景、颜色、圆角和阴影视觉角色统一映射到 `DESIGN.md` 的全局令牌后再填内容。底稿和本页判断冲突时换一份，不要改成三张等宽卡；所有章节过渡页复用第一次选中的同一模板。用户模板若已有真实页面结构，则沿用该结构。不要手写新分栏，不要复制外部 `.tpl`，不要翻其他项目的页面来抄。
5. 修改时更新原 Artifact 并重新 `canvas_commit_html`，不要创建相同 `slide_index` 的新节点；按需重新截图检查。

## 可编辑 PPTX 导出

- 调用 `canvas_prepare_pptx`，由 Host 从当前画布读取按 `slide_index` 连续的 HTML 节点并生成清单；返回的 `manifest_path` 是唯一导出输入。不要手写/改写清单或 `canvas.json`。清单结构：

```json
{
  "workspace": "/absolute/current/workspace",
  "slides": [
    { "slide_index": 1, "artifact_path": "/absolute/current/workspace/.monkeyai/design/<canvas-id>/artifacts/<node-id>" }
  ]
}
```

- 按照 `docs/html-slide-and-export.md` 的运行环境说明执行：桌面版必须调用 Electron Host 的原生导出入口；只有开发/CI 环境才直接执行脚本。

```bash
node {skill_root}/scripts/export_editable_pptx.mjs {manifest_path} {workspace}/presentation.pptx
```

- 脚本按页序加载真实 Artifact，在浏览器内获得布局，再由随 skill 附带的 MIT 授权 `dom-to-pptx` 转为原生 PPTX 对象。它**不提供整页截图 fallback**；转换器或浏览器不可用时报告 blocker，不能调用旧图片组装器冒充完成。
- 验证 PPTX 页数、顺序和可编辑性：抽查 ZIP 中 `ppt/slides/slideN.xml` 的文字/形状对象；有图表时还要核对 `ppt/charts/chartN.xml` 和 `ppt/embeddings/*.xlsx`，并在 Office/WPS 中确认可编辑数据。检查图像不是占满整页的唯一对象，核对导出渲染结果与画布截图，发现字体、溢出、背景或图表差异就修正 HTML/图表 JSON 再导出。未实际验证不能声称完全可编辑。
- 输出 PPTX 路径、页数、浏览器/转换器限制、没有保持可编辑的个别元素，以及仍待核实的内容。

## 资料与遗留文件

- `docs/html-slide-and-export.md`：页面约束、版式硬规则、导出器输入与失败处理。`docs/visual-assets.md` 与 `scripts/check_visual_plan.mjs`：全套图片/视觉资产节奏、来源和逐页映射门禁。`docs/native-charts.md`：跨行业常用 Office 原生图表协议、SVG 预览和验收。
- `layouts/prepared/`：本地化的 660 份具体页面排版；`layouts/index.json` 是基础排版索引，`layouts/prepared/index.json` 是排版索引。
- `scripts/pick_layout.mjs` 按角色、风格、内容结构、密度、内容项数量和图片位置确定性选择，并固定章节过渡页；`scripts/compile_prepared_layouts.mjs` 用 Tailwind 3 重编译排版样式；`scripts/prepared_layouts.test.mjs` 校验颜色 class 没有丢失。排版文件不直接读取外部 CSS 运行时。
- `docs/construction-flow.md`：迁来的六步顺序。`docs/design-branches.md`：咨询、学术、红金。`docs/page-parts.md`：容器、文字、图片、图标、图表、表格、图示、二维码、公式和代码。`scripts/check_story.mjs` 与 `scripts/check_design.mjs` 不通过就不得作页。
- `docs/audience-and-story.md`：论证链格式。
- `docs/story-routes.md`：五类 PPT 类型与原始章节流程。
- `docs/content-research-and-evidence.md`：并行检索、金字塔章节、证据状态、按范围修改。
- `narratives/index.json`：190 个内容叙事模板；`narratives/README.md` 说明数据边界；`scripts/pick_narrative.mjs` 用于读取叙事模板。
- `docs/outline-style-and-sample.md`：大纲、风格与样张方法；以本 skill 的 HTML 样张契约为准。
- `docs/workflow-gates-and-progress.md`：审批与进度；以本 skill 的 HTML 工作流为准。
- `assets/dom-to-pptx.LICENSE`：第三方转换引擎许可。
- `scripts/assemble_ppt.py`、`scripts/image_gen.py`、旧图片 jobs/CLI 文档仅供历史迁移参考，**不属于可编辑 PPTX 流程**。
