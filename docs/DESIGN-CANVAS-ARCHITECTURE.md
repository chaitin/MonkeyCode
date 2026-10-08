# MonkeyAI 本地无限设计画布架构

> 状态：方案草案。画布与媒体已拆成独立的设计能力进程（apps/design-provider），接入方式以 [运行时架构](RUNTIME-ARCHITECTURE.md) 第 4、6 节为准；本文中经 runtime 的 `_monkeyai/design/*` 方法已改为设计能力的 MCP 工具。
>
> 本文定义 MonkeyAI 本地无限设计画布的目标架构与首期实现边界。设计能力本身保留完整闭环；首期只限制画布节点类型为图片和 HTML。系统暂不实现 OhMyDesign 的产物同步与版本管理；模板、设计风格和 Design System 通过客户端既有 OhMyDesign 资源 API 按需获取，但基础设计能力不依赖这些远端资源。

## 1. 目标

MonkeyAI 应在未接入 OhMyDesign、未登录或离线时仍具备完整的基础设计能力：

- 用户可以创建本地无限画布；
- 在画布中放置多个图片和 HTML 节点；
- 用户可以平移、缩放、选择、移动和调整节点尺寸；
- OhMyAgent（下称 OMA）可以理解当前画布和选区；
- OMA 可以创建或修改图片、HTML 设计产物；
- 本地设计文件可以自动保存、恢复和撤销；
- 后续增加其他节点类型时，不需要重写画布核心。

产品不是“聊天旁边的浏览器预览器”，而是由 Agent 驱动的本地多产物无限画布。

## 2. 范围与边界

### 2.1 首期节点与画布能力

- 无限画布平移和缩放；
- 单选、框选、拖动、Resize、删除和层级调整；
- 图片节点；
- HTML 节点；
- HTML 沙箱预览与确定性截图；
- 本地画布持久化；
- Undo/Redo；
- 崩溃恢复；
- OMA 通过本地 Canvas MCP 操作画布；
- 当前画布和选区作为对话上下文。

### 2.2 完整保留的设计能力

节点类型的首期限制不得削弱设计流程。系统仍应实现：

- Design Expert 的稳定设计师身份和判断原则；
- 按需澄清需求；
- 用户提供的品牌和参考资料上下文；
- 视觉方向推断与多方案比较；
- Typography、Color、Accessibility、Anti-AI-slop 等 Craft；
- HTML、图片和评审等类型 Skill；
- 通过 既有 OhMyDesign 资源 API 接口按需获取模板、设计风格和 Design System；
- 计划、生成、真实预览、评审、修改和交付；
- Designer、Critic、Brand、Accessibility、Copy 五视角 Design Jury；
- 最多三轮的评审与修改收敛；
- 结构化评审记录、分数、must-fix 和最终交付说明；
- 新建设计与精修已有设计两条 Workflow。

### 2.3 延后增加的画布节点

- PPTX、DOCX 和 PDF；
- 音频和视频；
- 其他媒体或结构化内容。

新增节点类型通过 Renderer Registry 扩展，不改变画布、Agent 和 Design Expert 的核心边界。

### 2.4 明确不做

- OhMyDesign 接入；
- 云端同步、远端版本和多人协作；
- HTML 内部元素级可视化编辑；
- 多 Agent 设计流程；
- 复杂流程图、连线和矢量编辑；
- OpenDesign Daemon、Plugin 市场和多 Runtime Adapter；
- 在 MonkeyAI 客户端重复内置或维护模板、设计风格和 Design System 静态目录。

## 3. 总体架构

```text
MonkeyAI Desktop
├── Web Renderer（apps/web）
│   └── Infinite Canvas UI：经 runtime 的 /cap/monkeyai-design/mcp 调设计能力、收画布通知
│       ├── Viewport / Pan / Zoom
│       ├── Selection / Drag / Resize
│       ├── Image Renderer
│       └── HTML Renderer
│
├── Runtime（apps/runtime，Go）
│   ├── 能力注册与会话编排（capability/session，新建时的 creating 阶段）
│   ├── /cap 代理：界面经它调能力的 MCP
│   └── 把能力的 MCP 服务写进 OMA 的 resource_config
│
├── 设计能力（apps/design-provider，独立进程）
│   ├── Canvas Store / Canvas Operations
│   ├── Asset Store
│   ├── History / Recovery
│   ├── Preview / Screenshot（经 runtime 调 monkeyai-render）
│   ├── Design Jury State
│   ├── Canvas MCP（monkeyai-canvas）与 Media MCP（monkeyai-media）：给引擎
│   └── 界面 MCP（monkeyai-design）
│
├── Bundled Design Resources（packages/design-expert）
│   ├── Design Expert
│   ├── Canvas Workflow
│   ├── HTML / Image Design Skills
│   ├── Discovery / Direction / Refine Skills
│   ├── Design Review Skill
│   └── Craft Modules
│
├── Existing OhMyDesign Resource API Client
│   ├── Templates
│   ├── Visual Styles
│   └── Design Systems
│
└── OhMyAgent
    ├── 加载 Design Expert
    ├── 执行 Skill / Workflow
    ├── 生成和修改设计内容
    └── 调用 monkeyai-canvas / monkeyai-media
```

核心边界：

- MonkeyAI 是画布状态、节点坐标、本地资产和渲染结果的权威；
- OMA 是设计推理、内容生成和 Workflow 执行的权威；
- 既有 OhMyDesign 资源 API 是模板、设计风格和 Design System 静态资源的权威；
- OMA 不直接修改画布文档；
- MonkeyAI 不实现模型设计推理。

### 3.1 Expert 与执行位置演进

当前阶段以快速调试设计效果为目标：Canvas MCP、Media MCP、画布文件和真实预览都在设计能力进程（`apps/design-provider`）里，随客户端分发；OMA 由本地 Go 运行时驱动。设计能力经能力协议向运行时注册，运行时把 `monkeyai-canvas`、`monkeyai-media` 连同会话头写进设计会话的引擎配置（[运行时架构](RUNTIME-ARCHITECTURE.md) 第 4、6 节）。Design Expert 是独立版本化 Bundle `packages/design-expert`，设计能力在清单的 `provides.experts` 里交给运行时发布。

Bundle 的 `bundle.json` 固定声明 Expert ID、语义版本、入口和所需 Host Tools；运行时发布时校验它要求的工具与服务都由这项能力提供，并计算完整内容 SHA-256。

未来 Agent Runtime 可用后，部署边界调整为：

```text
Agent Runtime: OMA + Design Expert Bundle + Media MCP
MonkeyAI Client: Canvas MCP + Canvas Store + Electron Renderer
```

当前 `monkeyai-media` 是设计能力进程里的独立模块，首个 Agnes Adapter 支持真实文生图，模型名随 Tool Call 动态传入，网关地址与调用密钥由设计能力经 `_monkeyai/gateway/image-model` 向运行时要（只对能力进程开放）。未来同一 Expert Bundle 内置到 Agent Runtime，Client 仅发送 Expert ID/版本；Canvas MCP 不迁移，通过 Agent Runtime 提供的 Host Tool Relay 调用；Media MCP 整体迁往 Agent Runtime。远程执行和 Expert 传输协议不在当前阶段实现。

## 4. MonkeyAI 职责

### 4.1 Canvas 协议

在 `packages/protocol` 定义稳定协议，建议新增：

```text
packages/protocol/src/design-canvas.ts
```

第一阶段数据模型：

```ts
export interface CanvasDocument {
  schemaVersion: 1
  id: string
  title: string
  nodes: CanvasNode[]
  createdAt: number
  updatedAt: number
}

export type CanvasNode = ImageCanvasNode | HtmlCanvasNode

export interface CanvasNodeBase {
  id: string
  type: 'image' | 'html'
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  title?: string
  locked?: boolean
  hidden?: boolean
}

export interface ImageCanvasNode extends CanvasNodeBase {
  type: 'image'
  source: string
}

export interface HtmlCanvasNode extends CanvasNodeBase {
  type: 'html'
  entry: string
  preview?: string
}
```

节点使用判别联合，不使用无约束的 `Record<string, unknown>` 承载核心类型数据。未来增加节点类型时新增独立接口，并由 TypeScript 检查 Renderer 覆盖情况。

### 4.2 Canvas Operation

用户和 Agent 对画布的修改必须通过统一操作入口：

```ts
type CanvasOperation =
  | { type: 'node.create'; node: CanvasNode }
  | { type: 'node.move'; nodeId: string; x: number; y: number }
  | { type: 'node.resize'; nodeId: string; width: number; height: number }
  | { type: 'node.update'; nodeId: string; patch: CanvasNodePatch }
  | { type: 'node.delete'; nodeId: string }
  | { type: 'node.reorder'; nodeId: string; zIndex: number }
```

统一由纯函数或等价的确定性入口处理：

```ts
applyCanvasOperation(document, operation)
```

Canvas Operation 是以下能力的共同基础：

- UI 编辑；
- Agent 工具调用；
- Undo/Redo；
- 自动保存；
- 崩溃恢复；
- 操作审计；
- 未来可选的同步能力。

第一阶段无需实现完整事件溯源数据库，可以采用“当前 `canvas.json` + 内存撤销栈 + 本地恢复日志”。

### 4.3 本地存储

建议目录：

```text
.monkeyai/design/<canvasId>/
├── canvas.json
├── artifacts/
│   └── <htmlNodeId>/
│       ├── index.html
│       └── assets/
├── assets/
│   └── images/
├── previews/
├── reviews/
│   └── round-<n>.json
└── history/
```

所有路径都必须经过标准化和边界检查：

- `canvas.json` 只由设计能力进程写入；
- OMA 只写 Host 分配的 HTML Artifact 目录；
- 图片通过资产导入接口进入 `assets/images/`；
- 预览和历史目录只由 MonkeyAI 管理；
- 禁止符号链接逃逸和跨画布访问；
- 关键状态文件使用原子写入。

### 4.4 无限画布 UI

建议模块：

```text
apps/web/src/features/design-canvas/
├── CanvasViewport.tsx
├── CanvasNode.tsx
├── CanvasSelection.tsx
├── CanvasToolbar.tsx
├── CanvasContext.tsx
├── renderers/
│   ├── ImageNodeRenderer.tsx
│   └── HtmlNodeRenderer.tsx
├── interactions/
│   ├── pan-zoom.ts
│   ├── selection.ts
│   ├── drag.ts
│   └── resize.ts
└── design-canvas.css
```

画布容器负责：

- 世界坐标；
- Viewport 变换；
- 平移和缩放；
- 节点选中和框选；
- 拖动和 Resize；
- 层级；
- 节点虚拟化。

节点 Renderer 只负责节点内部内容。画布核心不能依赖 HTML 或图片的具体渲染逻辑。

### 4.5 Renderer Registry

Renderer 通过类型注册：

```ts
interface CanvasNodeRenderer<T extends CanvasNode> {
  type: T['type']
  render(node: T): React.ReactNode
}
```

第一阶段注册：

```ts
const renderers = {
  image: ImageNodeRenderer,
  html: HtmlNodeRenderer,
}
```

#### Image Renderer

第一阶段负责：

- 安全读取本地图片；
- 等比显示；
- 加载失败状态；
- 原始尺寸初始化；
- 画布 Resize。

暂不负责裁切、滤镜、蒙版和图片内部编辑。

#### HTML Renderer

第一阶段负责：

- 沙箱 iframe 或等价隔离环境；
- HTML 和相对资源预览；
- 固定视口尺寸；
- 画布选择模式与页面交互模式切换；
- 禁止 Node 权限；
- 默认限制外部网络和任意本地文件访问；
- 必要时生成缩略图。

HTML 节点是画布中的一种节点，不是整个设计任务的唯一入口。海报采用“独立图片节点 + 透明 HTML 文字覆盖层”：文字层设置 `passThrough` 后，未进入编辑模式时指针事件穿透到底图，因此底图可直接拖动；正式评审通过 `canvas_capture_preview.include_node_ids` 合成两类节点的真实预览。

### 4.6 Local Canvas MCP

设计能力进程提供仅本机可访问的 MCP Server `monkeyai-canvas`：引擎直接连它（不经 `/cap`），服务本身无会话，按运行时写进引擎配置的 `X-MonkeyAI-Session-ID` 区分会话。界面另用 `monkeyai-design`，经运行时的 `/cap` 代理。第一阶段工具：

```text
canvas_get_document
canvas_get_selection
canvas_create_image
canvas_create_html
canvas_update_node
canvas_commit_html
canvas_capture_preview
design_jury_submit
canvas_delete_node
```

安全要求：

- 仅绑定 `127.0.0.1` 或使用等价的本地进程通信；
- 使用随机、会话级认证信息；
- 每个 Agent 会话固定绑定一个 `canvasId`；
- 服务端忽略模型提供的跨画布路径；
- 所有变更转为 Canvas Operation；
- MCP 调用不能直接覆盖 `canvas.json`；
- 创建和删除等高影响操作必须返回明确结构化结果；
- `canvas_capture_preview` 必须使用 MonkeyAI 的真实 HTML Renderer；
- `design_jury_submit` 由 Host 确定性计算加权分数、must-fix 阻塞和轮次上限；
- Jury 最多三轮，默认以 8/10 为通过线，存在 must-fix 时不得通过。

典型 HTML 流程：

```text
OMA 调用 canvas_create_html
→ 设计能力创建节点和 Artifact 目录
→ 返回 nodeId 与受控 artifactPath
→ OMA 写入 index.html 和节点资源
→ OMA 调用 canvas_commit_html
→ 设计能力校验入口文件
→ 设计能力更新节点，经 monkeyai-design 的通知推给界面（通知流断过时界面接上后自己补读画布）
→ 设计能力经 monkeyai-render 渲染真实预览
→ OMA 生成五视角结构化评审并调用 design_jury_submit
→ 未通过则按 must-fix 修改并重新评审，最多三轮
```

### 4.7 Design Session Coordinator

创建本地设计会话时（界面只发一次 `session/new { _meta.capabilities.design: <选择> }`）：

1. 运行时拿到会话 ID、建好默认工作区，在引擎建会话之前请求设计能力的 `creating` 阶段；
2. 设计能力创建独立 `canvasId`，初始化本地画布目录，写 `design-context.json` 与 `DESIGN_TASK.md`，应答负载 `{ canvasId, localDesignPath }`；
3. 运行时按清单的 profile 自动选择 Design Expert，把 `monkeyai-canvas`、`monkeyai-media`（带会话头）写入 OMA `resource_config.mcp_config`，任务说明作为会话规则；
4. 创建 OMA Session；
5. 运行时把负载存进会话记录，`canvasId` 与会话 ID 的映射由此持久化。

`canvasId` 与 OMA Session ID 必须分离。画布生命周期不应永久绑定某一个聊天会话。

### 4.8 既有 OhMyDesign 资源 API

MonkeyAI 通过客户端既有 OhMyDesign 资源 API 按需获取：

- 模板；
- 设计风格；
- Design System。

这些既有接口属于可选资源增强，不参与画布状态、Workflow、Design Jury、产物同步或版本管理。MonkeyAI 负责用户选择、下载、摘要校验、本地暂存和向 OMA 注入当前任务上下文；OMA 不直接调用资源 API，也不把资源服务作为 Workflow 的必经步骤。

资源不可用时采用明确降级：

```text
已选择并成功获取资源
→ 按资源约束完成设计

未选择或接口不可用
→ 根据 Brief + Craft 自主确定方向并从空白完成设计
```

因此离线基础能力依赖本地 Design Expert 和 Craft，但不依赖远端模板、设计风格或 Design System。

## 5. OMA 职责

### 5.1 加载资源

OMA 使用现有资源机制加载 MonkeyAI 传入的：

- Design Expert；
- Expert 私有 Skill；
- Workflow；
- Local Canvas MCP；
- 必要规则。

第一阶段不应把 Design Expert 硬编码进 OMA 二进制。OMA 保持通用 Agent Runtime。

### 5.2 设计推理和内容生成

OMA 负责：

- 理解用户设计目标；
- 读取当前画布和选区；
- 判断创建新节点还是修改已有节点；
- 生成和修改 HTML；
- 使用可用能力生成或导入图片；
- 读取 MonkeyAI 生成的真实预览；
- 按 Designer、Critic、Brand、Accessibility、Copy 五个固定视角生成结构化评审；
- 根据确定性 Jury 结果修复 must-fix 和高价值问题；
- 按 Workflow 完成创建或精修流程并在最多三轮内收敛。

OMA 不负责：

- 画布坐标存储；
- 节点拖动和 Resize；
- iframe 或图片渲染；
- Undo/Redo；
- 本地资产索引；
- 直接写入 `canvas.json`。

### 5.3 文件写入边界

OMA 只能写 Local Canvas MCP 返回的受控 Artifact 目录。例如：

```text
.monkeyai/design/<canvasId>/artifacts/<nodeId>/
```

OMA 不得直接修改：

```text
canvas.json
history/**
previews/**
其他节点目录
```

动态写入边界由 MonkeyAI 路径校验作为最终安全保障；如果 OMA Workflow Policy 可以表达当前动态目录，则同时应用最小写入策略。

## 6. Design Expert 提取

### 6.1 归属和目录

Design Expert 由 MonkeyAI 随客户端发布（实际在 `packages/design-expert/`，设计能力经清单的 `provides.experts` 交给 runtime 发布）；目录结构：

```text
packages/design-expert/
├── expert.json
├── prompt.md
├── PROVENANCE.md
├── rules/
│   ├── canvas-contract.md
│   ├── artifact-contract.md
│   └── design-quality-gates.md
└── skills/
    ├── canvas-workflow/
    │   ├── SKILL.md
    │   └── workflow.json
    ├── design-discovery/
    │   └── SKILL.md
    ├── visual-direction/
    │   └── SKILL.md
    ├── html-design/
    │   └── SKILL.md
    ├── image-design/
    │   └── SKILL.md
    ├── poster-design/
    │   └── SKILL.md
    ├── design-refine/
    │   └── SKILL.md
    ├── design-review/
    │   └── SKILL.md
    └── craft/
        ├── typography/
        │   └── SKILL.md
        ├── color/
        │   └── SKILL.md
        ├── anti-ai-slop/
        │   └── SKILL.md
        ├── accessibility-baseline/
        │   └── SKILL.md
        └── state-coverage/
            └── SKILL.md
```

Craft 是 Design Expert 的本地通用设计知识。实现上复用 OMA 私有 Skill 和 Workflow Step 的按需加载能力，不为 OMA 新增一套 Craft Runtime。模板、设计风格和 Design System 不随 Expert 静态打包，而由 MonkeyAI 通过 既有 OhMyDesign 资源 API 接口按需获取并作为当前任务上下文提供。既有 OhMyDesign 资源 API 不可用或用户未选择资源时，Expert 仍根据 Brief 和 Craft 从空白完成设计。

具体资源路径需在实现时与桌面端打包规则核对，但资源包最终必须被 MonkeyAI 的 `ResourceLibrary` 编译为 OMA 可加载的动态 Expert。

### 6.2 提取原则

从 OpenDesign 提取“设计方法和质量标准”，不迁移平台实现。

提取来源主要包括：

- `od-upstream/apps/daemon/src/prompts/core-slim.ts`；
- `od-upstream/apps/daemon/src/prompts/official-system.ts`；
- `od-upstream/apps/daemon/src/prompts/discovery.ts`；
- `od-upstream/plugins/_official/scenarios/od-new-generation/`；
- `od-upstream/plugins/_official/scenarios/od-design-refine/`；
- `od-upstream/plugins/_official/atoms/direction-picker/`；
- `od-upstream/plugins/_official/atoms/patch-edit/`；
- `od-upstream/plugins/_official/atoms/critique-theater/`。

不迁移：

- OpenDesign Daemon；
- `od` CLI 命令；
- SSE 和 SQLite 状态；
- XML-ish Critique Parser；
- Runtime Adapter；
- Plugin 市场；
- Figma、GitHub 和发布集成；
- OpenDesign 模板库、设计风格目录和 Design System 目录（这些静态资源由 既有 OhMyDesign 资源 API 提供）；
- OpenDesign 专属项目路径和协议。

### 6.3 Expert Prompt

`prompt.md` 只保留稳定身份和判断原则：

- 资深数字产品设计师；
- 用户是设计决策者；
- 目标优先于视觉炫技；
- 只在信息缺失会实质改变结果时提问；
- 有参考或品牌资料时优先提取；
- 修改已有设计时保持范围；
- 不伪造数据；
- HTML 是设计媒介，不是设计类型；
- 避免通用 AI 风格；
- 局部任务不破坏未选中节点。

平台协议、工作步骤、工具名称和具体模板不得堆进 Expert Prompt。

### 6.4 Rules 与 Craft

- `canvas-contract.md`：选区语义、节点边界、不得直接修改 `canvas.json`；
- `artifact-contract.md`：HTML Artifact 目录和提交要求；
- `design-quality-gates.md`：所有任务始终生效的最低质量门槛；
- `craft/*`：按任务加载的通用设计工艺知识，例如 Typography、Color、Accessibility、State Coverage 和 Anti-AI-slop。

Craft 在概念上独立于 Skill：Skill 描述“当前任务怎么完成”，Craft 描述“无论采用何种风格，怎样才算专业”。实现上将 Craft 封装为 Expert 私有、不可由用户直接调用的 OMA Skill，由 Workflow Step 按需加载，从而复用现有机制并控制上下文体积。

### 6.5 Skills

- `design-discovery`：只问阻塞问题；
- `visual-direction`：优先使用已有参考，必要时才生成多个方向；
- `html-design`：生成完整可运行 HTML，并遵守 Artifact 边界；
- `image-design`：图片构图、比例、品牌和图片节点创建规则；
- `design-refine`：只修改当前选中范围，做最小有效修改；
- `design-review`：以 Designer、Critic、Brand、Accessibility、Copy 五个固定视角进行结构化评审，提交确定性 Jury，读取通过状态、must-fix 和修改目标。

Design Jury 保留 OpenDesign 的完整评审闭环，但不复制 XML-ish 流式协议、Parser、SSE Orchestrator 或 SQLite 状态机。五个评审视角在同一个 OMA 会话中完成，不代表五个并行子 Agent。MonkeyAI Local Design Host 负责确定性评分、每个创建或精修周期的轮次上限、评审记录持久化和 UI 展示。

### 6.6 Workflow

提供两个完整 Route。

新建设计：

```text
understand
→ inspect-canvas
→ context-and-direction
→ create-node
→ build-content
→ commit-node
→ render-preview
→ jury-round-1
→ revise-1（未通过时）
→ jury-round-2
→ revise-2（未通过时）
→ jury-round-3
→ deliver
```

精修设计：

```text
inspect-selection
→ scope
→ patch-content
→ commit-node
→ render-preview
→ jury
→ revise（未通过时）
→ deliver
```

每轮 Jury 都必须基于 MonkeyAI Renderer 生成的真实预览，而不是只读取源代码。达到通过线且没有 must-fix 时进入交付；当前创建或精修周期达到三轮上限仍未通过时交付当前最佳版本并明确剩余问题。

Workflow 管理 Agent 执行步骤和评审收敛，不管理画布坐标、渲染器、Undo/Redo 或 UI 状态。

### 6.7 来源和许可证

`PROVENANCE.md` 记录每个 Prompt、Rule 和 Skill 的参考来源及对应代码位置。若实质复制 OpenDesign 文本，必须核对并保留必要的许可证和归属信息。

## 7. 一次完整调用

```text
用户创建本地设计任务
→ 设计能力在 creating 阶段创建 canvasId 和 canvas.json
→ 运行时自动选择 Design Expert
→ 运行时把 monkeyai-canvas、monkeyai-media 写进 OMA 的会话配置
→ 用户发送设计要求
→ OMA 调用 canvas_get_document / canvas_get_selection
→ OMA 调用 canvas_create_html 或 canvas_create_image
→ 设计能力创建节点并返回受控路径
→ OMA 生成内容
→ OMA 调用 canvas_commit_html 或对应提交工具
→ 设计能力校验文件并应用 Canvas Operation
→ 设计能力经 monkeyai-design 推画布通知，Web UI 渲染节点
→ 设计能力经 monkeyai-render 生成真实预览
→ OMA 输出五视角结构化评审
→ OMA 调用 design_jury_submit
→ 未通过则修改、重新渲染并再次评审，本次任务最多三轮
→ 通过或达到轮次上限后交付当前最佳版本
→ 用户移动、缩放或选择节点
→ 下一轮对话继续使用当前选区
```

## 8. 实施顺序

### 阶段 1：协议和存储

- 定义 Canvas 协议；
- 实现 Canvas Operation；
- 实现本地目录、原子保存和恢复；
- 实现路径安全测试。

### 阶段 2：画布 UI

- 平移和缩放；
- 选择、框选、移动和 Resize；
- Image Renderer；
- HTML Renderer；
- 节点虚拟化基础。

### 阶段 3：Agent 通道

- Local Canvas MCP；
- Agent Session 与 Canvas 绑定；
- Design Expert 自动选择；
- HTML 创建和修改闭环；
- 图片导入闭环。

### 阶段 4：Design Expert

- 提取并改写稳定 Prompt；
- 增加 Canvas/Artifact Rules；
- 提取 Typography、Color、Accessibility、State Coverage、Anti-AI-slop 等 Craft；
- 将 Craft 封装为 Expert 私有 Skill，并由 Workflow 按需加载；
- 实现 Discovery、Direction、HTML、Image、Refine 和 Review Skills；
- 实现创建和精修 Workflow；
- 增加行为场景测试。

### 阶段 5：既有 OhMyDesign 资源 API（视为已具备）

- 接入模板查询和内容获取接口；
- 接入设计风格接口；
- 接入 Design System 接口；
- 校验资源摘要并暂存到当前设计任务；
- 将用户选定资源注入 OMA 上下文；
- 验证接口不可用时不阻塞本地设计。

### 阶段 6：Design Jury

- 实现真实预览截图；
- 实现五视角结构化评审协议；
- 实现 `design_jury_submit`；
- 实现确定性加权评分和 must-fix 阻塞；
- 实现每个创建或精修周期最多三轮的修改收敛；
- 持久化每轮评审记录并在 UI 展示。

### 阶段 7：可靠性

- Undo/Redo；
- 崩溃恢复；
- 大画布性能；
- HTML 隔离和网络限制；
- 资源清理与孤儿文件处理。

## 9. 验收标准

第一阶段完成必须满足：

1. 完全离线时可以创建和使用设计画布；
2. 一个画布可同时容纳多个图片和 HTML 节点；
3. 用户可以平移、缩放、选择、拖动和 Resize；
4. 重启 MonkeyAI 后画布完整恢复；
5. 用户与 Agent 的节点修改都经过 Canvas Operation；
6. OMA 不直接修改 `canvas.json`；
7. OMA 只能写 MCP 分配的 HTML Artifact 目录；
8. HTML 节点无法获得 Node 权限或读取画布外文件；
9. Design Expert 不依赖 OhMyDesign 或任何必需远端 Connector；
10. Design Expert 本地包含并按需加载 Craft；
11. 既有 OhMyDesign 资源 API 不可用或用户未选择资源时，仍能从空白完成 HTML 和图片设计；
12. 用户选择 既有 OhMyDesign 资源 API 模板、设计风格或 Design System 后，Agent 会加载并遵循对应资源；
13. 视觉方向存在明显歧义或用户要求探索时，可以在画布中生成多个真实候选节点；
14. 每轮 Design Jury 基于真实渲染预览，固定包含 Designer、Critic、Brand、Accessibility、Copy 五个视角；
15. Jury 分数由 Host 确定性计算，must-fix 会阻塞通过，并且每个创建或精修周期最多执行三轮；
16. 修改选中节点时不会误改其他节点；
17. 新增第三种节点类型时不需要重写画布核心。

## 10. 核心决策摘要

| 领域 | 决策 |
|---|---|
| 产品形态 | 本地 Agent 驱动的无限设计画布 |
| 第一阶段节点 | 图片、HTML |
| 画布权威 | 设计能力进程（apps/design-provider） |
| 推理与生成 | OhMyAgent |
| Agent 与画布通信 | Local Canvas MCP（设计能力的 monkeyai-canvas，运行时写进引擎配置） |
| Design Expert | MonkeyAI 随客户端发布的动态 Expert 资源包 |
| OpenDesign 迁移方式 | 提取设计方法，不迁移 Daemon 和平台实现 |
| OhMyDesign | 复用既有静态资源 API；暂不做产物同步与版本管理 |
| Craft | 随 Design Expert 本地提供，以私有 Skill 复用 OMA 按需加载机制 |
| 静态设计资源 | 模板、设计风格、Design System 由既有 OhMyDesign 资源 API 提供，不在客户端重复维护 |
| 云端依赖 | 基础设计无云端依赖；既有 OhMyDesign 资源 API 仅提供可选资源增强 |
| Design Jury | 五视角、确定性评分、must-fix 阻塞、最多三轮 |
| 多 Agent | 不采用；Jury 五视角在同一 OMA 会话中完成 |
| HTML 编辑粒度 | Artifact 文件级，不做元素级可视化编辑 |
