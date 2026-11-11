# Provenance

本资源是依据 MonkeyAI `docs/DESIGN-CANVAS-ARCHITECTURE.md` 对 OpenDesign 设计方法与质量标准的重新组织和压缩，不复制 OpenDesign 大 Prompt、运行时协议或平台实现。

OpenDesign 上游仓库：`/Users/caiqj/project/company/baizhiyun/open-design/od-upstream`（项目根许可证为 Apache License 2.0）。部分上游 Craft 标明改编自 `referodesign/refero_skill`（MIT）；本资源仅提取通用原则并重新表述。发布时仍应由维护者确认适用的 NOTICE、归属及第三方许可证义务；不得将本文件视为法律意见。

## 逐文件来源

| 本资源文件 | 主要参考来源 | 提取说明 |
|---|---|---|
| `expert.json` | MonkeyAI `docs/DESIGN-CANVAS-ARCHITECTURE.md`；OMA `docs/expert-guide.md` | OMA schema v1 包装和本地依赖清单，未取用 OpenDesign 平台清单。 |
| `prompt.md` | `apps/daemon/src/prompts/core-slim.ts`、`official-system.ts` | 重写稳定身份、目标优先、参考优先、范围保持与不伪造原则。 |
| `rules/canvas-contract.md` | MonkeyAI `docs/DESIGN-CANVAS-ARCHITECTURE.md` | MonkeyAI 专属 Host/OMA 权责和 Canvas MCP 边界，非 OpenDesign 运行时内容。 |
| `rules/artifact-contract.md` | 同上；`apps/daemon/src/prompts/core-slim.ts` | 按 MonkeyAI create/write/commit 协议重写交付完整性原则。 |
| `rules/design-quality-gates.md` | `core-slim.ts`；`craft/*.md`；`specs/current/critique-theater.md` | 压缩为持续生效的最低质量门槛。 |
| `skills/ppt-designer/` | 历史图片流程参考 ningzimu/codex-ppt-skill；HTML 可编辑导出参考 OpenDesign `skills/html-to-pptx` 与 `apps/desktop/src/main/deck-capture.ts` | MonkeyAI 专用流程；旧图片脚本仅留作历史资料。原始技能副本未见许可证文件，发布前需核对保留部分的使用边界。 |
| `skills/ppt-designer/assets/dom-to-pptx.bundle.js.gz`、`dom-to-pptx.LICENSE` | OpenDesign 内置的 dom-to-pptx v2.0.1 浏览器 UMD bundle | 第三方 MIT 授权；许可证随 bundle 保存，发布时须保留。 |
| `skills/canvas-workflow/SKILL.md` | `plugins/_official/scenarios/od-new-generation/`、`od-design-refine/`；MonkeyAI 架构文档 | 重写新建、样例图仿制、Logo、海报与精修任务的执行边界和工具约束；未迁移插件 Runtime。 |
| `skills/canvas-workflow/workflow.json` | 同上；OMA `internal/skills/workflow.go` | 保留 `create`/`image`/`logo`/`refine` routes；图片共用流程保留主体消歧与完整评审，将资料、技能、版式和分层制作合并为按需制作阶段。交付方式未明确时确认一次，整图直接生成评审；按真实类型选择方法，仅在制作/修正步骤按需查找与加载，不预装海报和 HTML；外部方法可部分借鉴且失败不阻塞，不要求完整适配正文或技能文件。制作与评审工具隔离，首个可用版本立即进入评审，通过即停且由 Host 结果自动推进，三轮为上限。 |
| `skills/reference-image-style/` | MonkeyAI 产品设计决策；参考 uyoujian/style-prompt-extractor 的风格/主体分离思路与 OOMOL GPT Image Reverse Prompt 的结构化视觉描述思路 | 独立编写风格模板契约、视觉证据与校验脚本，支持只提取或组合生成；未复制外部技能正文或代码。 |
| `skills/image-style-generation/SKILL.md` | 同上；MonkeyAI 现有图片制作和 Logo 协议 | 独立编写已有模板复用、内容替换、专项流程组合和真实成品检查，不安装外部技能或引入其运行时。 |
| `skills/design-discovery/SKILL.md` | `apps/daemon/src/prompts/discovery.ts`、`core-slim.ts` | 提取“只问阻塞问题”和参考资料优先。 |
| `skills/visual-direction/SKILL.md` | `plugins/_official/atoms/direction-picker/`、`apps/daemon/src/prompts/directions.ts` | 提取先收敛、显式请求时才发散的原则。 |
| `skills/html-design/SKILL.md` | `core-slim.ts`、`official-system.ts` | 仅保留 HTML 设计和完成度规则，替换为 MonkeyAI Artifact 契约。 |
| `skills/image-design/SKILL.md` | `official-system.ts`、`core-slim.ts` | 提取构图、内容真实性和媒介适配原则。 |
| `skills/logo-design/SKILL.md` | MonkeyAI 产品设计决策；参考用户提供的超级符号设计原则和 `op7418/logo-generator-skill` 的通用构图方法 | 独立重写造型简报、剪影/留白/字标评估；用户指定风格或样例图时直接设计；否则按用户提供的 Logo 艺术指导方法，从 OhMyInspire Logo 二级分类随机取四个未用模版迁移设计方法；目录故障或免费池耗尽时退回六个品牌化无模版方向，不复制参考案例完整独特图形；原参考外部仓库未见许可证文件，发布前需核对使用边界。 |
| `skills/poster-design/SKILL.md` | MonkeyAI 产品设计决策 | 定义核心表达、无字视觉命题、先版式后底图、真实文字分层、减法检查和海报专项评审；不复制外部模板或 Prompt。 |
| `skills/design-refine/SKILL.md` | `plugins/_official/scenarios/od-design-refine/`、`atoms/patch-edit/`、`core-slim.ts` | 提取最小有效修改和范围保持。 |
| `skills/design-review/SKILL.md` | `plugins/_official/atoms/critique-theater/`、`specs/current/critique-theater.md`、`docs/critique-theater.md` | 保留五视角、8/10、must-fix 阻塞、最多三轮；未复制 XML、SSE、SQLite 或 Parser。 |
| `skills/craft-typography/SKILL.md` | `craft/typography.md`、`typography-hierarchy*.md` | 重写排版尺度、行长、字重、CJK 与 tracking 原则；上游注明 refero_skill（MIT）。 |
| `skills/craft-color/SKILL.md` | `craft/color.md` | 重写颜色角色、强调色纪律和对比度；上游注明 refero_skill（MIT）。 |
| `skills/craft-anti-ai-slop/SKILL.md` | `craft/anti-ai-slop.md` | 重写可检查的模板化反模式；上游注明 refero_skill（MIT）。 |
| `skills/craft-accessibility-baseline/SKILL.md` | `craft/accessibility-baseline.md` | 提取 WCAG 2.2 AA 实务基线，不复制时效性法律综述。 |
| `skills/craft-state-coverage/SKILL.md` | `craft/state-coverage.md` | 重写五态、表单、错误恢复与状态通知原则。 |

## 网页原型流程补强

参考 https://github.com/pbakaus/impeccable 的页面任务分类、精修与重设计区分、视觉判断与确定性检测分离的思路，在现有 discovery、state coverage、review 与 canvas-workflow 内独立重写：页面成功条件、允许修改/必须保留、可触发状态用例与跨页任务走查。未复制上游提示词或引擎，未引入其安装器、遥测、审美禁令或双 Agent 强制编排；保留 MonkeyAI 的五视角与 Host 通过协议。

## 图片风格方法参考

方法参考：https://github.com/uyoujian/style-prompt-extractor 与 https://oomol.com/ru/skills/@zjxuyunshi/gpt-image-reverse-prompt/ 。仅借鉴可复用风格与具体内容分离、结构化字段和生成约束这些通用思路，按 MonkeyAI 契约独立编写；没有复制外部 Prompt、代码或专有素材，也没有采纳批量生图验证、统一柔光等强制规则。

## 内置 Drama Skills

`skills/short-drama*/` 来自 https://github.com/zenstory-ai/drama-skills，固定提交 `c2426e03c0e7722bebcc6a488b6658dc38c65ac3`，MIT 授权，每个技能目录附上游 LICENSE。保留 11 个技能的 SKILL.md、参考资料和模板，在入口添加 MonkeyAI 适配说明；不分发上游 scripts/、Dashboard 或供应商 adapter。MonkeyAI 1.12.1 在本地适配中包含整片连续性规划、分镜图预审、镜头与生成任务解耦及原生媒体工程组装，并增加通过原生画布工具按真实来源与类别自动收纳分镜、角色图、场景图及分镜图，并按本轮触发文稿就近放置结果与收纳卡，提供视野外新增结果定位，并逐镜原子、增量保存和按真实节点恢复参数截断后的缺失镜头；这些是 MonkeyAI 自有实现，不宣称来自上游或属于行业标准。媒体生产须明确授权，使用当前 Host 工具，不执行上游生产脚本。`rules/text-whiteboard-contract.md` 与 `skills/short-drama-storyboard/references/short-drama-continuity.md` 是自有画布集成契约。

## 明确未迁移

未复制 OpenDesign CLI、XML-ish Critique、SSE、SQLite、Daemon、Runtime Adapter、插件市场、Figma/GitHub/发布集成，也未引入 OhMyDesign 产物同步或版本管理 Adapter。客户端既有 OhMyDesign 资源 API 仅提供可选的模板、设计风格和 Design System 上下文。
