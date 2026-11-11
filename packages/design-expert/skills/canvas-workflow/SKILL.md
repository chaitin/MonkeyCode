---
name: canvas-workflow
description: 执行独立图片风格提取、按风格生成、网页、图片、Logo 或精修；方法可组合，生成复用真实预览与设计评审。
---

# Canvas Workflow

纯备忘、故事方案、剧本或分镜文稿不进入本视觉工作流；遵守 text-whiteboard-contract，交给内置 short-drama-* 技能并写回文本节点。不要创建 HTML 文稿、生成图片或开启视觉评审。

用户暂停后只回答当前问题，不自动续作；只有明确要求继续时才用 Workflow action=resume，并在 evidence 引用用户请求。

先读取当前任务规则并判断本轮意图；只有创作或引用画布对象时才读取画布。风格提取是独立任务，不受首轮产物类型影响。判断本轮是继续当前产物还是开始新任务，然后选择一条 route：

- `extract-image-style`：仅提取参考图风格、反推可复用提示词或保存模板；实际读图后分离风格与主体，保存并校验工作区 JSON。无需生图主体、品牌、编辑层或比例，不生成图片、不创建画布节点。

- `create`：创建网页原型或通用 HTML 节点。网页原型预览必须按模板技能里的资源渲染页面，禁止把 `preview.mp4` 当成主视觉，也禁止 `controls` 和播放器控制条。`designType=prototype` 的网页原型只创建可交互 HTML 节点。多页原型必须先建立有序 page manifest，为每页指定唯一 `page_key`、route、目标、核心内容、主要交互和 `main_content_signature`，再逐页执行创建、提交、预览和评审循环；先锁定并贯穿复用全站 visual foundation，包括栅格、导航、字体、颜色、间距和组件。页面差异只由真实内容与功能驱动，相同布局和共享组件不是重复；不得原样复制页面专属主体内容或把同一节点冒充多个页面。`designType=slide_deck` 的 PPTX 不得进入本工作流，必须交回 `ppt-designer` 生成真实 `.pptx`；选了模板也只是该技能的起点。若已按宿主要求为预览调用 `canvas_create_html`，每一页必须传入与 `.pptx` 一致的 `slide_index`（从 1 开始，封面是 1）。画布 HTML 是可编辑 PPTX 的页面来源，但仍需由 `ppt-designer` 导出并验证真实 `.pptx`；不能仅交付画布预览。这两种任务都不得选择 `image`，不得传 `include_node_ids`，不得生成「合成海报」。
- `poster`：海报、活动主视觉或宣传图；制作步骤自动提供 poster-design。
- `greeting-card`：贺卡、生日卡、祝福卡；制作步骤自动提供 greeting-card-design。
- `image`：没有内置专项技能的 Banner、品牌图、封面等兜底；制作步骤提供 image-design。三类图片复用主体确认、制作协议和完整评审，不混合专项正文。
- `logo`：用户指定风格或要求按样例图设计时直接生成一个 Logo；否则每批从 OhMyInspire 的 Logo 二级分类免费池随机抽四个未使用模版；接口失败或可用池不足四个时退回六个无模版方向。位图成立后才矢量化精修。

- `refine`：对现有目标节点做范围明确的最小有效修改。

图片创作中，资料阶段把真实 Logo、产品图、界面截图和品牌吉祥物作为候选素材，记录来源并实际读取；不强制每张使用，也不默认排除。按目标决定原样复用、创意改编或不用；普通取舍可自行判断，只有会明显改变方向或品牌身份时才询问。吉祥物可基于真实参考图改变姿态、服装、道具和场景，但保留关键识别特征；准确 Logo 与产品事实不凭空重画。素材可放入透明排版层或独立图片层，不限底图加文字两层；生成底图的无 Logo 约束不禁止最终作品使用真实品牌素材。

## 网页原型的任务与验收

- 选风格前在 Brief 中按页面主要任务确定表达：促成决定、完成操作、理解内容或观看作品；记录成功条件，不把整个产品固定为一种页面任务。
- page manifest 每页补充任务类型、成功条件和适用状态验收用例（触发动作、预期反馈、恢复路径）；全站记录至少一条完整用户路径。模拟数据和失败演示明确标注。
- 评审先记录视觉判断，再结合浏览器测量与真实操作。五视角不代表独立验证；客观检查的工具不可用时记录未验证，不以截图或评分冒充。
- 逐页完成后，执行跨页任务走查，检查跳转、数据/选中状态、返回、恢复和三种视口。核心路径失败不得宣称通过；交付保留实际证据和未测项。
- 精修先锁定允许修改与必须保留；重设计可以换视觉，不得丢失产品事实、内容和功能约束。

## 长对话中的产物路由

以下产物类型约束只针对创建或修改产物；用户仅要求提取图片风格时优先使用 extract-image-style，不被首轮 Logo、图片或 PPTX 选择覆盖。

- 首轮先读取 `DESIGN_TASK.md` 或 `design-context.json`：`designType=slide_deck` 不得进入本工作流，交回 `ppt-designer`。`designType=image` 是能力范围。`initialArtifactType=image` 是图片能力范围；按当前真实产物选择 route：海报选择 poster，贺卡选择 greeting-card，Logo 保持 logo；Banner、品牌图、封面等没有内置专项技能时才选择 image 兜底。根据编辑需要选整图或分层；只有用户明确要求跳过设计流程/评审时才交回 `image-generation`。`initialArtifactType=logo` 才是用户选定的 Logo 产物。选择 Logo 必须走 `logo` route，用户指定风格或样例图时优先直接设计，否则优先走四模版一批流程，目录实际不可用时退回六方向；即使提示词描述的是标牌、图标或插画，也不能静默走单图 `create`。首轮粘贴的插画或标牌描述只作为 Logo 视觉线索，不能覆盖分类选择；缺少品牌名等会改变 Logo 构形的资料时先问。用户未指定方向时不用一张栅格图代替四模版或六方向探索；要求按参考图设计时直接遵循参考而不搜索模版，route 仍为 logo。
- 后续每轮重新判断：仅修改当前产物时保持原 route；明确出现新的产物名称或交付目标时切换 route，并以当前轮意图为准。切换时先用 `Workflow action=cancel` 退出旧流程，成功后用 `Skill` 重新加载 `canvas-workflow`，再调用 `Workflow action=select_route`，不能在已选 route 上直接再次选择。
- 当前处于 refine route 时，仅当用户明确要求新方向或全面重做时，先调用 Workflow 的 action=cancel，并在 evidence 记录用户原话；确认成功后用 Skill 重新加载 canvas-workflow，再调用 Workflow 的 action=select_route，图片兜底选择 image，海报选择 poster，贺卡选择 greeting-card，网页原型选择 create，在同一轮继续。不得用 complete_step 的 cancelled outcome 切换 route；不得因工具失败或评审未通过自行退出来绕过门禁。退出不删除已有产物，不要求新建会话。
- poster、greeting-card、image 仅服务静态图片，不服务网页原型、PPTX 或纯文稿。海报选择 poster，贺卡选择 greeting-card，Logo 保持 logo；Banner、品牌图、封面等没有内置专项技能时才选择 image 兜底。专项技能由制作步骤自动提供，不重复调用 Skill。
- `logo` 服务 Logo、品牌标志、字标、Monogram 和品牌符号任务；用户指定风格或提供样例图要求照其设计时，直接按用户方向生成并审看一张位图，不搜索 OhMyInspire、不强制四案。否则调用 `design_catalog_logo_batch` 从 Logo 二级分类免费池随机取四个未使用模版与完整提示词，生成四张位图供选择或换批；接口实际失败或可用完整提示词不足四份时，自动按品牌简报探索六个无模版位图方向供选案/换批，不虚构模版。直接路径在位图质量成立后、探索路径在用户选中且位图成立后，才用 `media_vectorize_image` 转为真实 SVG 路径并重建字标；位图不得作为最终矢量交付。
- 专项优先，通用兜底。海报选择 poster，贺卡选择 greeting-card，Logo 保持 logo；Banner、品牌图、封面等没有内置专项技能时才选择 image 兜底。不预加载其他类型的正文。image-design 仅维护兜底方法发现，image-production 维护共用制作协议，design-review 维护评审。flat 直接生成评审，不查找或适配外部技能；整图与禁止联网同时成立时在 understand 记录 flat_offline，不用 offline 覆盖整图方式，主体只按用户材料确认，缺少必要资料时询问，不联网补查；需要补方法时按 workflow 的实际调用检查完成 SkillSearch 和必要网页读取。方法可完整采用或部分借鉴，不创建或改写技能文件，不要求完整适配正文。查找失败记录真实限制，不另设用户确认关卡。

reference-image-style 与 image-style-generation 是可组合的方法技能，不带另一份根 workflow。只有提取请求走独立 extract-image-style；已有模板生成按真实产物走 poster、greeting-card、image 或 logo，不要求原图、不重复提取；“仿这张图生成 xxx”在当前专项制作/规划步骤顺序组合两技能，不要求先保存或确认模板，不取消当前流程。仅上传素材、识图、普通内容分析或 OCR 不触发风格提取或创作。没有参考图时正常继续；用户指定的必要参考读取失败时不猜测。Logo 始终留在 logo route，风格模板视为明确方向，不搜索随机模版，不直接描摹外部参考或冒充原创。

Logo 的 `analyze-logo-reference` 是可选参考分析，不是必须补图的门禁：未附图且未明确是否有参考时，使用 `AskUserQuestion` 询问一次，提供「没有参考图，直接设计」与「有参考图，我来提供」两个选项；等待真实回答，选择「没有参考图，直接设计」后在同一轮继续，以 `outcome=no_reference` 进入 `inspect-canvas`，不得只在正文提问后结束或要求再发一句继续。已提供参考图、已明确没有参考图或要求立即开始时不重复询问；已提供且成功分析时用 `outcome=ready`。选择提供参考图时保留当前步骤，等实际收到图片或可读路径后读取，不把待上传当作无参考。提供了图片但读取失败时，通过 `AskUserQuestion` 索取有效图片，用 `outcome=reference_unreadable` 留在本步骤等待重读，不取消整个工作流；`outcome=cancelled` 只表示用户明确取消任务。概念探索必须先生成、提交并展示真实四案或六案位图，之后用 `AskUserQuestion` 同时列出全部方案和独立的「换一批」（四案共 5 项、六案共 7 项），不能把文字方向表当作可选作品，也不能用「其他」代替换批。文稿问答的 2–4 项建议不适用于这个完整候选列表。

使用 OMA `Workflow` 选择 route 并提交当前步骤证据。工具与写入边界以 Canvas 与 Artifact Rules 为准。图片模式、生成/导入、后续编辑边界由 image-production 维护；专项方法由当前分支自动提供。兜底方法按 image-design 执行实际查找，不要求完整适配正文；预览、五视角参数与通过契约由 design-review 维护，不在每种图片类型复制。有文字的 layered 必须保留独立底图和透明真实文字层，不把底图嵌进 HTML；无文字时使用实际图片层，不创建空排版层。flat 不创建无用文字层，但可按需合成真实品牌素材并交付整图；多素材使用 layout_mode=current 保留各自位置与尺寸。

PPTX 不在本 route 里确认视觉方向。网页原型做页前若尚无风格选择，调用 design_await_style_choice 并在同一轮等待返回。多页网页每完成一页再做下一页；重复 HTML 只在用户明确要求副本时允许。每个新交付项从 round=1 开启独立评审周期，遵守 design-review 的真实预览与最多三轮契约，不自行宣布正式通过。分层图片预览读取真实合成结果，保留源层；Host 当前合成节点标题为「合成海报」，不据此把 Banner 等用户产物改名为海报。网页原型与 PPTX 不传 include_node_ids。

客户端既有 OhMyDesign 资源 API 对非 Logo 任务仅作为可选上下文，不可用时从空白完成。Logo 仅在用户未指定风格或要求参照样例图时，才须调用内置 `design_catalog_logo_batch`，从与首页相同的 OhMyInspire 公开目录按 Logo 二级分类随机读取四份未用过的完整模版提示词；不以额外 MCP 未连接为目录不可用。实际查询失败、详情不足四份或免费 20 项池中未用项不足四个时，记录原因并自动退回六方向位图探索，不编造模版或让用户承担服务故障。用户指定方向时不依赖模版服务。
