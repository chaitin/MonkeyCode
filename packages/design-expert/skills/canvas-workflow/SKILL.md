---
name: canvas-workflow
description: 在 MonkeyAI 本地画布中执行新建设计、样例图仿制、Logo、分层海报或精修设计的受控工作流。
---

# Canvas Workflow

纯备忘、故事方案、剧本或分镜文稿不进入本视觉工作流；遵守 text-whiteboard-contract，交给内置 short-drama-* 技能并写回文本节点。不要创建 HTML 文稿、生成图片或开启视觉评审。

先读取画布上下文和当前任务规则，再判断本轮是继续当前产物还是开始新产物，然后选择一条 route：

- `create`：创建新的通用 HTML 或图片节点。网页原型预览必须按模板技能里的资源渲染页面，禁止把 `preview.mp4` 当成主视觉，也禁止 `controls` 和播放器控制条。`designType=prototype` 的网页原型只创建可交互 HTML 节点。多页原型必须先建立有序 page manifest，为每页指定唯一 `page_key`、route、目标、核心内容、主要交互和 `main_content_signature`，再逐页执行创建、提交、预览和评审循环；先锁定并贯穿复用全站 visual foundation，包括栅格、导航、字体、颜色、间距和组件。页面差异只由真实内容与功能驱动，相同布局和共享组件不是重复；不得原样复制页面专属主体内容或把同一节点冒充多个页面。`designType=slide_deck` 的 PPTX 不得进入本工作流，必须交回 `ppt-designer` 生成真实 `.pptx`；选了模板也只是该技能的起点。若已按宿主要求为预览调用 `canvas_create_html`，每一页必须传入与 `.pptx` 一致的 `slide_index`（从 1 开始，封面是 1）。画布 HTML 是可编辑 PPTX 的页面来源，但仍需由 `ppt-designer` 导出并验证真实 `.pptx`；不能仅交付画布预览。这两种任务都不得选择 `poster`，不得传 `include_node_ids`，不得生成「合成海报」。
- `reference`：用户给出样例图并要求照着制作；先提取风格和识别类型，再匹配内置类型流程或使用模型兜底，并始终分离无字底图与真实文字。
- `logo`：用户指定风格或要求按样例图设计时直接生成一个 Logo；否则每批从 OhMyInspire 的 Logo 二级分类免费池随机抽四个未使用模版；接口失败或可用池不足四个时退回六个无模版方向。位图成立后才矢量化精修。
- `poster`：先定核心表达和版式，再创建独立无字底图和透明真实文字层。不允许纯文字海报；文字旋转、字号对比等仅作为文字层的可选技巧，不要求每张采用，不改变原有分层交付。
- `refine`：对现有目标节点做范围明确的最小有效修改。

## 网页原型的任务与验收

- 选风格前在 Brief 中按页面主要任务确定表达：促成决定、完成操作、理解内容或观看作品；记录成功条件，不把整个产品固定为一种页面任务。
- page manifest 每页补充任务类型、成功条件和适用状态验收用例（触发动作、预期反馈、恢复路径）；全站记录至少一条完整用户路径。模拟数据和失败演示明确标注。
- 评审先记录视觉判断，再结合浏览器测量与真实操作。五视角不代表独立验证；客观检查的工具不可用时记录未验证，不以截图或评分冒充。
- 逐页完成后，执行跨页任务走查，检查跳转、数据/选中状态、返回、恢复和三种视口。核心路径失败不得宣称通过；交付保留实际证据和未测项。
- 精修先锁定允许修改与必须保留；重设计可以换视觉，不得丢失产品事实、内容和功能约束。

## 长对话中的产物路由

- 首轮先读取 `DESIGN_TASK.md` 或 `design-context.json`：`designType=slide_deck` 不得进入本工作流，交回 `ppt-designer`。`designType=image` 是能力范围。`initialArtifactType=image` 是直接图片生成，不得进入本工作流的任何 route，交回 `image-generation` 技能。`initialArtifactType=logo` 才是用户选定的 Logo 产物。选择 Logo 必须走 `logo` route，用户指定风格或样例图时优先直接设计，否则优先走四模版一批流程，目录实际不可用时退回六方向；即使提示词描述的是标牌、图标或插画，也不能静默走单图 `create`。首轮粘贴的插画或标牌描述只作为 Logo 视觉线索，不能覆盖分类选择；缺少品牌名等会改变 Logo 构形的资料时先问。用户未指定方向时不用一张栅格图代替四模版或六方向探索；要求按参考图设计时直接遵循参考而不搜索模版，route 仍为 logo。
- 后续每轮重新判断：仅修改当前产物时保持原 route；明确出现新的产物名称或交付目标时切换 route，并以当前轮意图为准。切换时先用 `Workflow action=cancel` 退出旧流程，成功后用 `Skill` 重新加载 `canvas-workflow`，再调用 `Workflow action=select_route`，不能在已选 route 上直接再次选择。
- 当前处于 refine route 时，仅当用户明确要求新方向或全面重做时，先调用 Workflow 的 action=cancel，并在 evidence 记录用户原话；确认成功后用 Skill 重新加载 canvas-workflow，再调用 Workflow 的 action=select_route，海报选择 poster，其他设计选择 create，在同一轮继续。不得用 complete_step 的 cancelled outcome 切换 route；不得因工具失败或评审未通过自行退出来绕过门禁。退出不删除已有产物，不要求新建会话。
- `poster` 只服务海报、宣传图、活动主视觉等明确的单幅传播产物；网页原型、PPTX、贺卡、邀请函、菜单都不能套用 poster。`designType` 为 `prototype` 或 `slide_deck` 时即使文案像海报，也不得选择 `poster`。
- `logo` 服务 Logo、品牌标志、字标、Monogram 和品牌符号任务；用户指定风格或提供样例图要求照其设计时，直接按用户方向生成并审看一张位图，不搜索 OhMyInspire、不强制四案。否则调用 `design_catalog_logo_batch` 从 Logo 二级分类免费池随机取四个未使用模版与完整提示词，生成四张位图供选择或换批；接口实际失败或可用完整提示词不足四份时，自动按品牌简报探索六个无模版位图方向供选案/换批，不虚构模版。直接路径在位图质量成立后、探索路径在用户选中且位图成立后，才用 `media_vectorize_image` 转为真实 SVG 路径并重建字标；位图不得作为最终矢量交付。
- 没有专用 route 时保留用户的产物称呼，采用 `create` 作为最近似流程，并在交付说明中明确这是 fallback；不得悄悄改成另一种产物。

除 Logo 外，选择 `reference` 必须同时有两项明确证据：当前请求中存在用户实际提供的图片；用户明确要求照其风格、构图或视觉语言仿制、复刻、参考创作。Logo、品牌标志、字标或品牌符号任务始终选择 `logo` route；若提供 Logo 参考图，先在该 route 的分析步骤实际读取图片，复用 `reference-image-style` 的视觉反推提示词及 Logo 适配维度，区分自有旧标与外部参考，不得直接描摹或冒充原创。其他任务仅上传图片、仅要求识图/分析/提取文字、仅把图片作为内容素材，或没有表达参考创作意图时，都不得选择 `reference` 或提取图片风格，应按真实任务选择 `create`、`poster` 或 `refine`。意图确有歧义且会改变结果时才简短澄清，不要看到图片就机械追问。没有参考仿制意图时，明确要求海报、宣传图、活动主视觉或单幅传播画面才选择 `poster`；不要用通用 `create` 绕过专用步骤。

Logo 的 `analyze-logo-reference` 是可选参考分析，不是必须补图的门禁：未附图且未明确是否有参考时，使用 `AskUserQuestion` 询问一次，提供「没有参考图，直接设计」与「有参考图，我来提供」两个选项；等待真实回答，选择「没有参考图，直接设计」后在同一轮继续，以 `outcome=no_reference` 进入 `inspect-canvas`，不得只在正文提问后结束或要求再发一句继续。已提供参考图、已明确没有参考图或要求立即开始时不重复询问；已提供且成功分析时用 `outcome=ready`。选择提供参考图时保留当前步骤，等实际收到图片或可读路径后读取，不把待上传当作无参考。提供了图片但读取失败时，通过 `AskUserQuestion` 索取有效图片，用 `outcome=reference_unreadable` 留在本步骤等待重读，不取消整个工作流；`outcome=cancelled` 只表示用户明确取消任务。概念探索必须先生成、提交并展示真实四案或六案位图，之后用 `AskUserQuestion` 同时列出全部方案和独立的「换一批」（四案共 5 项、六案共 7 项），不能把文字方向表当作可选作品，也不能用「其他」代替换批。文稿问答的 2–4 项建议不适用于这个完整候选列表。

使用 OMA `Workflow` 工具选择 route、提交每步证据并推进。严格遵守 Canvas 与 Artifact Rules。当前可调用的设计会话 MCP 包括 Logo 分类抽样工具 `design_catalog_logo_batch`，目录工具 `design_catalog_search`、`design_catalog_detail`，以及 Canvas MCP 的 `canvas_get_document`、`canvas_get_selection`、`design_await_style_choice`、`canvas_create_html`、`canvas_add_artifact_asset`、`canvas_commit_html`、`canvas_capture_preview`、`design_jury_submit`、`canvas_create_image`、`canvas_create_layer_group`、`canvas_update_node`、`canvas_delete_node`。媒体模型可用时，还可调用 `media_generate_image` 与其他 Media MCP 工具；Logo route 使用 `media_generate_image` 生成概念位图，四模版和六方向概念路径都只有用户选中且质量成立的方向才调用 `media_vectorize_image` 取得真实 SVG 路径。所有生成式底图都必须将媒体工具返回的工作区 `source_path` 交给 `canvas_create_image`，成为可独立选择、拖动和编辑的图片节点；`reference` 和 `poster` routes 的 HTML Artifact 只承载透明的真实文字与局部装饰覆盖层，创建时设置 `pass_through=true`，不得再把底图复制进 HTML 或把文字烘焙进图片。海报必须保留独立图片底图和真实文字层，不允许纯文字海报。用户指代已选 HTML 容器时原位复用，以 `canvas_update_node` 设置 `passThrough=true` 并与底图对齐；旋转等效果在该 Artifact 内用 HTML/CSS 实现，不旋转整张海报代替文字排布。

PPTX 不在本 route 里确认视觉方向。网页原型做页之前若还没有风格选择，调用 `design_await_style_choice` 并在同一轮等待返回，让会话弹出设计风格推荐卡片；不得结束或取消当前轮次，也不要用 `AskUserQuestion` 询问是否沿用当前视觉方向。多页网页每完成一页才进入下一页，每个新节点从 `round=1` 开启独立评审；`canvas_commit_html` 返回 `duplicate_prototype_html` 时必须重做当前页，只有用户明确要求完全相同的副本时才允许 `allow_duplicate=true`。每轮正式评审前必须调用 `canvas_capture_preview` 获取 MonkeyAI 隔离 Renderer 的真实截图。海报及 `reference` 中的分层仿制以 HTML 文字层的 `node.id` 作为 `node_id`，并通过 `include_node_ids` 包含独立底图及实际参与合成的其他图片节点；这会新建标题固定为「合成海报」的图片节点。交付时必须同时有独立底图、透明真实文字层和「合成海报」三个节点；缺少任一节点不得声称完成。网页原型和 PPTX 只传 `node_id`，传入 `include_node_ids` 会被 Host 拒绝。然后按五个固定视角形成结构化评审并调用 `design_jury_submit`。五份 review 的 `role` 参数必须恰好使用小写 `designer`、`critic`、`brand`、`accessibility`、`copy`，must-fix 只能写入 finding 的 `severity`，不得添加独立 `must_fix` 字段。每次新的创建或精修任务从 `round=1` 开启独立评审周期；参数错误时修正后重试原 `round`，不得把失败调用算作一轮或跳轮。图片节点直接使用 `canvas_create_image` 返回的 `node.id`，不要删除节点或虚构 `.ohmyagent/design` 目录。只以 Host 返回的 composite、must-fix 和 passed 为准；不得自行宣布正式通过。

客户端既有 OhMyDesign 资源 API 对非 Logo 任务仅作为可选上下文，不可用时从空白完成。Logo 仅在用户未指定风格或要求参照样例图时，才须调用内置 `design_catalog_logo_batch`，从与首页相同的 OhMyInspire 公开目录按 Logo 二级分类随机读取四份未用过的完整模版提示词；不以额外 MCP 未连接为目录不可用。实际查询失败、详情不足四份或免费 20 项池中未用项不足四个时，记录原因并自动退回六方向位图探索，不编造模版或让用户承担服务故障。用户指定方向时不依赖模版服务。
