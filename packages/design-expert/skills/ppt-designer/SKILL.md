---
name: ppt-designer
description: 学习上传 PPTX 的模板风格，或在 MonkeyAI 画布逐页创建 HTML 幻灯片并导出可编辑 PPTX。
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

本技能必须通过 `Skill` 以精确名称 `ppt-designer` 加载。加载成功后，`{skill_root}` 只使用该次成功结果中当前专家包内置 `ppt-designer` 的 `Skill directory (absolute)` / `skill_root`；这是宿主解析并返回的技能目录，不是用户模板目录或其他同名技能路径。`DESIGN_TASK.md` 不需要重复提供技能目录字段，不得因任务文件未重复声明目录而阻塞或取消工作流；禁止用 `Bash`、`find`、`grep`、`Glob`、`ToolSearch` 或其他本地目录扫描寻找、猜测或重建路径。Skill 加载成功前，不得读取或执行本技能的脚本、布局文件或文档；加载失败时停止并报告失败，不要回退到路径搜索。

## Workflow 路由

PPTX 任务必须先调用 OMA Workflow，并按 `workflow.json` 逐步推进；不能只靠提示词自行循环。`workflow.json` 的当前步骤是唯一进度来源：普通步骤完成后立刻调用 `Workflow(action=complete_step)`，收到下一步后才执行下一步；`export` / `reexport-*` 由 `canvas_export_pptx` 的真实 `exported=true` 回执自动推进，不能用手工 `exported` outcome 或文字声明代替；不得在 `story` 步骤一次性提前完成 `story-check`、`design`、`design-check` 或 `visual-plan`，也不得等多项门禁全部完成后再补报进度。

- 用户仅要求“学习 / 分析 / 提取”上传 PPTX 的模板或视觉风格，且没有同时要求创建或修改演示文稿时，选择 `learn-template` route。优先读取全部渲染联系表并按需检查代表性单页；渲染依赖缺失或失败时自动读取 OOXML `STYLE_STRUCTURE.json` 并记录视觉不确定项，禁止询问用户选择后端、安装软件或解析方式。该路线必须写出并校验工作区 `DESIGN.md`，得到 `design_ok` 后才算完成；不创建 `STORY.md`、`visual-plan.json`、Canvas 页面或新 PPTX，也不调用 `design_await_style_choice`。
- 用户要求在已有 PPTX 中替换指定页面或在指定位置插页，并要求其他原页面保持不变时，选择 `edit-existing-deck` route。读取 `docs/edit-existing-deck.md`，只在 Canvas 重建 `EDIT_PLAN.json` 列出的页面；创建这些页面时给 `canvas_create_html` 传 `style_source=inherited`，让 Host 使用已验证的 `DESIGN.md` 而不弹风格选择卡。再用 `scripts/patch_pptx.py` 定点合并到源 PPTX 的新副本；继承源稿视觉风格，不调用 `design_await_style_choice`，不弹设计风格推荐卡片；不得覆盖源文件、不得重建无关页面、不得回退为全量导出。
- 用户要求创建全新演示文稿，或续写、重建章节、修改当前 Canvas 已有演示文稿时选择 `create-deck` route；这类当前产物修改不得因为工作区里已有导出的 `.pptx` 就切到 `edit-existing-deck`。只有用户把既有 PPTX 作为只读源文件，并明确要求未涉及的原页面保持不变时，才选择 `edit-existing-deck`。即使先学习了上传模板，只要目标是重建整套新 PPT，也使用 `create-deck`，并把学到的规则写入该项目的 `DESIGN.md`。当前 Canvas 的继续修改在 `understand` 以 `revise` 进入 `inspect-revision → revise-deck → review-revision → prepare-export`；只改受影响页面，不重新询问已确认需求、研究和风格，整轮提交后统一生成新版。

## 审批和研究

`create-deck` 的构建顺序以 `docs/construction-flow.md` 为准，设计分支以 `docs/design-branches.md` 为准，页面零件以 `docs/page-parts.md` 为准。内容优先：核心结论、章节判断、逐页证据和“所以呢”没有写清之前，不得挑模板、做样张、生成图片或写 `DESIGN.md`。这一限制不适用于只产出模板视觉契约的 `learn-template` route，也不覆盖 `edit-existing-deck` 的局部修改流程。画某一页之前，先读该页用到的零件节。

- 阅读 `docs/content-research-and-evidence.md`。草拟大纲和写 `research.md` 之前，对公开主题必须先检索。`mcp__monkey_browser__browser_research` 已在工具列表里时，同一轮直接调用它获取候选结果；检查候选后由你选择多个可信且相关的 URL，再逐个调用 `mcp__monkey_browser__browser_builtin_open` 进入具体网站并读取正文。你可以直接打开任意有依据的 HTTP(S) URL，不局限于搜索页链接。搜索摘要不是证据。只有内置工具未加载、被禁用或调用失败时才回退到已可调用的 `WebSearch` 和 `WebFetch`。不要先用 ToolSearch 找“研究工具”，那不是联网检索。两套流程都不可用时才列出证据缺口。私人公司或未公开客户不免除公开行业、政策、案例和趋势检索。结果必须把来源写进工作区 `research.md`。用户明确要求只用提供的材料，或整套内容都是未公开内部事实时才跳过；搜不到时列出证据缺口，不造数据、不假装搜过。
- 用金字塔原理排章节：先写一句核心结论，再用互不重叠的子结论支撑它，最后才落到页。阅读 `docs/audience-and-story.md` 和 `docs/outline-style-and-sample.md`。场合、详略或目标无法从原话推断时，先用 `AskUserQuestion` 一轮问完缺失项（最多 3 个，选项按本次主题现写）并停止。这时不要写风格口令，也不要创建页面。能推断的不问。
- 仅在 `create-deck` route 中，上述问题已经明确或用户答完之后，若还没有风格选择记录，调用 `design_await_style_choice` 并在同一轮等待返回；挂起的工具调用会弹出设计风格推荐卡片，不能结束或取消当前轮次，也不要输出风格口令。`learn-template` 和 `edit-existing-deck` route 禁止调用该工具；后者必须从源 PPTX 与 `DESIGN.md` 继承视觉风格。不要用 `AskUserQuestion` 询问视觉方向或「沿用当前视觉方向」。工具返回后继续当前轮，后续每一页的色彩、字体、留白和装饰必须沿用用户选择消息里的风格名称和描述，以及任务文件中的 Visual style reference，不要另起视觉方向。跳过时才按用户文字或自行决定。
- 风格选定或跳过后严格服从 Workflow 当前步骤，一次只完成一个产物或门禁：在 `story` 写 `STORY.md` 后立刻推进；在 `story-check` 单独运行 `check_story.mjs` 并得到 `story_ok` 后立刻推进；在 `design` 写 `DESIGN.md` 后立刻推进；在 `design-check` 单独运行 `check_design.mjs` 并得到 `design_ok` 后立刻推进；在 `visual-plan` 创建 `visual-plan.json` 后立刻推进；在 `visual-plan-check` 单独运行 `check_visual_plan.mjs` 并得到 `visual_plan_ok` 后立刻推进。不得跨步骤批量写完再集中调用 Workflow。`STORY.md` 必须按 `docs/story-routes.md` 选择报告/总结、产品/销售、培训/教育、路演/融资或活动/宣传及对应章节流程，并包含核心结论、章节判断、逐页 claim/evidence/implication/transition/visual/visual_role/anti_pattern、数据后的判断和内容边界；`DESIGN.md` 必须锁定整套唯一的色板（含背景和文本色）、标题/正文字体、圆角与阴影；`visual-plan.json` 必须覆盖全部页。没有 `story_ok`、`design_ok` 和 `visual_plan_ok` 就不能进入创建页面步骤。内容页标题必须是判断，不能是「介绍 / 分析 / 总结」。不准把页序改成资料清单。每页必须完成 `create-slide → build-slide → slide-check → commit-slide → review-slide`，并通过真实预览和五视角 Jury 后才允许 `next-slide`。导出前必须运行 `check_export_manifest.mjs`。对于单页的内容结构，可从 `narratives/index.json` 选择一个叙事模板；它只规定信息角色、分组和顺序，不提供视觉样式，也不能把其中的示例文案当成事实。先按叙事树填充真实内容，再从 `layouts/` 选择兼容的视觉排版；不能为了套布局改动叙事顺序。
- 保留已确认内容和样张。修改当前 Canvas 演示文稿时仍留在 `create-deck`，只更新受影响 Artifact 并重新导出；对上传的只读源 PPTX 做定点替换或插页时才使用 `edit-existing-deck` 和 OOXML patcher。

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

- 在 `prepare-export` / `prepare-reexport-*` 检查清单后进入 `export` / `reexport-*`，必须调用无参数的 `canvas_export_pptx`。执行端复用 Electron 原生导出，完成真实文件写入后返回 `exported=true`、绝对 `output_path`、`slide_count` 和独立 `validation`；workflow 按真实回执自动推进，每个导出步骤最多一次。不要寻找桌面私有接口，不要求用户点击“预览 PPT”或导出，不因 `saved=false`（没有另存）误报未生成。脚本仅供开发/CI 单独测试，不替代桌面工作流的成功回执。

```bash
node {skill_root}/scripts/export_editable_pptx.mjs {manifest_path} {workspace}/presentation.pptx
```

- 脚本按页序加载真实 Artifact，在浏览器内获得布局，再由随 skill 附带的 MIT 授权 `dom-to-pptx` 转为原生 PPTX 对象。它**不提供整页截图 fallback**；转换器或浏览器不可用时报告 blocker，不能调用旧图片组装器冒充完成。
- 验证 PPTX 页数、顺序和可编辑性：抽查 ZIP 中 `ppt/slides/slideN.xml` 的文字/形状对象；有图表时还要核对 `ppt/charts/chartN.xml` 和 `ppt/embeddings/*.xlsx`，并在 Office/WPS 中确认可编辑数据。检查图像不是占满整页的唯一对象，核对导出渲染结果与画布截图，发现字体、溢出、背景或图表差异就修正 HTML/图表 JSON 再导出。未实际验证不能声称完全可编辑。
- 导出后的排版修复必须按 `workflow.json` 的单向门禁执行：首次整稿导出并检查全部页面，汇总所有问题页；每轮先一次性修完全部问题页并提交，再只导出、复检整稿一次。修改单页仅使旧检查失效，不触发整稿导出。首次检查不计修复轮，最多 3 轮；第 3 轮后仍有问题就停止自动修复，保留最新可编辑产物与完整报告并照常提供实际 PPTX 预览，列出全部剩余页码和原因，由用户决定后续。三轮上限和排版检查状态不能阻断文件生成和预览，文件生成成功不等于质量检查通过；只有转换或文件写入实际失败才报告生成失败。不得循环重导出、重启工作流或重置计数规避上限，不得图片化兜底。
- 在 `deliver` / `deliver-with-issues` 用本轮 `output_path` 调用 内置工具 `PresentFiles`，主产物只交付真实 PPTX，`display=auto`；用户明确不要打开时用 `none`。成果登记成功才结束。预览遵守现有前台与首次展示策略，受理成功不表示已渲染。用户只需看结果、提出修改；向用户简短说明页数和必要限制，技术报告留在内部，不把报告作为成果，不把上一版当作本轮新版。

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
