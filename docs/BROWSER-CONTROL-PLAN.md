# Desktop 控制用户浏览器技术方案

状态：基于当前工作区源码修订的技术方案。本文说明已经存在的实现、需要继续完善的设计和验收要求；“已有代码”不等于已通过发布验收。安装入口见 [浏览器控制](BROWSER-CONTROL.md)。

代码核对日期：2026-09-17。MonkeyAI HEAD：`776f808c2dc24e2ea1b43846c97d16eed2d4da86`；当前 OhMyAgent 子模块：`69252ceb1da52685cffed8c1c992b8fe269815e5`。浏览器控制的大部分实现位于尚未提交的工作区变更，因此本文依据 **HEAD + 当前工作区**，只检出 HEAD 无法得到本文描述的全部能力。方案已进入实现与验收，当前验证记录见 16.3。

## 1. 目标与技术决策

目标是让 Desktop 中的 Agent 操作用户已经打开的 Chrome / Edge 标签页，直接使用该浏览器现有登录态；用户能够看见操作过程，并随时暂停、接管和撤销控制权。

采用 **浏览器扩展 + Native Messaging + Desktop BrowserService + 本地 MCP**。浏览器扩展通过 `chrome.debugger` 使用 CDP；Desktop 管理会话授权、操作队列、生命周期和操作记录；OhMyAgent 通过已有 MCP 客户端调用浏览器工具。

当前 `BrowserService` 直接依赖可注入的 `BrowserBridge`；后续接入 Electron 内嵌浏览器时再抽取 `BrowserAdapter`。浏览器实现不会进入 `packages/runtime`，Runtime 仍可在没有 Electron 的环境中启动。

| 决策 | 采用方案 | 原因 |
|---|---|---|
| 控制现有个人浏览器 | Chrome / Edge MV3 扩展 | 复用当前页面和登录态，无须以调试参数重启个人浏览器 |
| 扩展到 Desktop 的连接 | Native Messaging + 独立 helper + 本地管道 | 避免普通网页直接连接浏览器控制服务，支持明确的扩展身份和安装注册 |
| Agent 工具入口 | Streamable HTTP MCP，本机随机端口 | 当前引擎已支持，可沿用资源开关、工具发现、审批和模型工具调用 |
| 页面定位 | 可访问性树 + 短期元素引用 | 降低上下文体积，操作绑定实际观察到的页面 |
| 运行身份 | 引擎注入的 MCP `_meta` + 宿主登记的会话 | 模型参数不负责声明调用者身份 |
| 图片 | MCP image block 给模型，独立产物给 UI | 当前模型链路支持图片，桌面工具事件链路并不保留图片 |
| native host 实现 | 独立 Go 小程序 | 可复用现有跨平台构建环境，发行包不依赖用户安装 Node |
| 引擎改动 | 已补充 `_meta.tool_call_id` 和 `mcpToolCallMeta` 能力声明 | 支持操作去重、准确关联历史和故障恢复，随子模块固定提交交付 |

基础闭环包括授权普通 HTTP(S) 标签页、读取结构、导航、点击、填写普通输入框、按键、滚动、等待和截图。页面读取、交互授权、暂停和撤销必须一起交付。

当前协议已定义 **22 个工具**，工作区进一步包含多标签页、iframe/OOPIF、JavaScript 对话框和上传下载的实现。它们应逐项通过兼容性与故障验收，再决定发行版开放范围。坐标操作、任意脚本执行、内嵌浏览器 Agent 适配和子代理委派未提供。Safari / Firefox 需要独立适配，不能将 Chromium 扩展方案直接视为支持它们。

| 接入方式 | 在本项目中的定位 | 取舍 |
|---|---|---|
| 扩展 + Native Messaging + CDP | 当前主路线 | 能操作用户正在使用的页面；需要扩展安装、helper 注册和版本维护 |
| Electron `WebContentsView` + `webContents.debugger` | 后续适配器 | 能复用内嵌页面管理；Cookie 属于 Electron 分区，不能直接继承个人 Chrome 登录态 |
| Playwright 启动独立浏览器 | 后续独立任务 / 测试 | 环境可控，适合隔离任务；需要独立 profile 和登录流程 |
| 系统鼠标键盘 / 截屏识别 | 暂不作为主路径 | 依赖前台焦点和窗口几何位置，无法直接复用元素引用、frame 身份及标签页授权 |

独立 Playwright 浏览器可作为将来的第三种适配器，用于测试和独立任务。它不承担复用个人默认 profile 的职责：Chrome 自 136 起要求远程调试使用非默认用户数据目录。[官方说明](https://developer.chrome.com/blog/remote-debugging-port)

## 2. 现有代码与扩展位置

以下“当前”均指本次读取的工作区。原方案中的 `queue.ts`、`adapters/extension.ts` 等拆分尚不存在，不能按这些草案路径直接安排开发。

| 代码位置 | 当前行为 | 后续设计重点 |
|---|---|---|
| [`apps/desktop/src/main/browser-host.ts`](../apps/desktop/src/main/browser-host.ts) | 手动操作的 `WebContentsView`；按窗口/账号/会话持有页面，使用 `persist:monkeyai-browser-<accountId>` 分区 | 未来通过适配器开放 Agent 操作；后台内嵌任务需另行拆分页面与窗口所有权 |
| [`apps/desktop/src/main/browser/service.ts`](../apps/desktop/src/main/browser/service.ts) | `BrowserService`：会话登记、共享候选、授权、tab 队列、去重、控制状态和工具调度 | 第二种后端出现时抽取适配器；补充新增工具的故障与生命周期验证 |
| [`apps/desktop/src/main/browser/setup.ts`](../apps/desktop/src/main/browser/setup.ts) | main 服务装配、账号存储、IPC、原生文件选择、Runtime 请求入口 | 保持 UI 管理操作与 Agent 工具调用边界；完善诊断 |
| [`apps/desktop/src/main/browser/mcp-server.ts`](../apps/desktop/src/main/browser/mcp-server.ts) | SDK 实现的无状态 Streamable HTTP，loopback + bearer，严格 Host/Origin 检查 | 协议升级与端点重建需按 Runtime 代次测试 |
| [`apps/desktop/src/main/browser/native-bridge.ts`](../apps/desktop/src/main/browser/native-bridge.ts)、[`apps/browser-native-host/main.go`](../apps/browser-native-host/main.go) | main 启动 `--listen` broker；浏览器启动同一程序的 Native Messaging 客户端，经本地 socket/pipe 汇聚 | 验证多浏览器实例、helper 退出、平台权限及注册修复 |
| [`apps/browser-extension/src/worker.ts`](../apps/browser-extension/src/worker.ts)、[`page.ts`](../apps/browser-extension/src/page.ts)、[`frames.ts`](../apps/browser-extension/src/frames.ts) | 固定命令、能力协商、CDP、元素引用、iframe、dialog、本地去重与停止 | 更多站点和复杂 frame / SPA 兼容性 |
| [`apps/desktop/src/main/browser/uploads.ts`](../apps/desktop/src/main/browser/uploads.ts)、[`apps/browser-extension/src/downloads.ts`](../apps/browser-extension/src/downloads.ts) | 上传句柄、租约与回收；下载按 grant 跟踪、撤权取消、重启清理和最终来源检查 | 更多浏览器版本的文件交互回归 |
| [`packages/protocol/src/browser.ts`](../packages/protocol/src/browser.ts)、[`packages/host-bridge/src/browser-control.ts`](../packages/host-bridge/src/browser-control.ts) | 22 个工具 schema、桥接协议、公共状态和用户控制接口 | 新增能力同步类型、校验、扩展执行和 UI，不只增加工具描述 |
| [`packages/runtime/src/server/host-resources.ts`](../packages/runtime/src/server/host-resources.ts) | 临时装配宿主 MCP、能力检测、prepare/commit 登记和工具开关 | 保持凭据不落盘；明确专家限制由引擎执行，宿主镜像范围见 6.2 |
| [`packages/runtime/src/server/session-resources.ts`](../packages/runtime/src/server/session-resources.ts)、[`session-manager.ts`](../packages/runtime/src/server/session-manager.ts) | 真实 session ID 返回后更新资源；取消、模式、换模、恢复、退出同步 | 更新失败、迟到 ACK、引擎重启等竞态回归 |
| [`packages/runtime/src/host.ts`](../packages/runtime/src/host.ts)、[`apps/desktop/src/main/runtime.ts`](../apps/desktop/src/main/runtime.ts) | `browser/request` / `response` / `changed`；进程身份、关闭清理和迟到响应拒绝 | 后续独立 descriptor 推送按需求演进 |
| [`apps/web/src/features/browser-control/BrowserControl.tsx`](../apps/web/src/features/browser-control/BrowserControl.tsx)、[`BrowserToolDetails.tsx`](../apps/web/src/entities/tool-call/BrowserToolDetails.tsx) | 设置、共享、接管、附加 origin、文件选择、下载状态、产物回看、跨实例通知过滤 | 完善站点相关的错误恢复指引 |
| [`vendor/ohmyagent/internal/mcp/client.go`](../vendor/ohmyagent/internal/mcp/client.go)、[`loop.go`](../vendor/ohmyagent/internal/agent/loop.go) | 可信 session/toolCall 元数据及 MCP 图片；工具事件文本仍截断到 500 | 模型结果和 UI 详情继续使用两条输出链路 |
| [`apps/desktop/electron-builder.yml`](../apps/desktop/electron-builder.yml)、[`scripts/package.mjs`](../scripts/package.mjs) | 打包 helper 和扩展，排除开发 helper，保持 Electron fuses | Chrome / Edge 商店身份、签名和三平台真实安装升级验收 |

有三点必须作为设计前提：

1. **MCP 的真实调用者是 OhMyAgent。** Runtime 装配配置并接收引擎事件，不直接执行模型的 MCP 工具请求。
2. **新会话 ID 由引擎返回。** 当前 `prepareNew()` 生成配置后才调用 `engine.createSession()`，不能在准备阶段假定真实会话 ID 已经存在。
3. **浏览器页面不是操作系统隔离边界。** 外部浏览器的登录态归用户 profile 所有，MonkeyAI 账号切换只撤销访问授权，不切换或清除网站账号。

## 3. 进程与依赖结构

```mermaid
flowchart TD
    UI["apps/web · 浏览器连接与控制界面"] -->|ACP| R["packages/runtime"]
    R -->|现有 JSON-RPC| E["OhMyAgent"]
    R <-->|HostLink：登记、生命周期、产物查询| B["Desktop main · BrowserService"]
    UI -->|HostApi / preload IPC：选择与接管| B
    E -->|MCP · loopback + bearer| B
    B --> Q["service.ts 内：tab 队列 / 授权 / 操作记录"]
    Q --> A["NativeBrowserBridge"]
    A <-->|带长度的 stdio 消息| K["Go helper：--listen broker"]
    K <-->|Unix socket / Windows named pipe| N["Go helper：浏览器启动的客户端"]
    N <-->|Native Messaging| X["Chrome / Edge MV3 扩展"]
    X -->|chrome.debugger / CDP| T["用户授权的标签页"]
    Q -.-> I["BrowserAdapter / EmbeddedAdapter · 后续"]
    I -->|webContents.debugger| W["现有 BrowserHost / WebContentsView"]
```

各层职责如下：

- **BrowserService**：主进程中的服务实例，拥有连接、会话登记、授权、句柄、操作调度和产物目录。生命周期独立于主窗口；用户隐藏窗口不会使外部浏览器连接丢失。
- **MCP server**：将公开工具参数转成已校验的命令；认证调用者；将结果编码为 MCP。当前使用 `@modelcontextprotocol/sdk`，声明版本为 `^1.30.0`、解析版本由 lockfile 固定，升级时验证当前引擎兼容性。
- **NativeBrowserBridge**：当前执行出口，管理 broker 子进程、请求 ID、超时、取消和分块。`BrowserBridge` 接口可注入 fake bridge 做服务测试；它是扩展传输抽象，还不是多后端适配器。
- **Native host**：同一个 Go 二进制的两种运行方式。Desktop 启动一个 broker；每个 Native Messaging 连接由浏览器启动一个客户端。它们只处理消息帧和本地连接，不维护账号、Agent 会话或 CDP 业务逻辑。
- **扩展**：维护浏览器真实 tab/frame/CDP session，执行固定的观察和操作命令；本地停止按钮可以直接禁止后续命令。
- **Runtime**：同步可信会话身份和生命周期，装配宿主资源，把可展示状态及历史产物提供给客户端。

`packages/protocol` 只放类型、纯校验器及协议版本。`packages/runtime` 只依赖注入的宿主接口，不 import Electron。`apps/web` 通过 `@/services/host` 使用宿主能力，通过 `@/services/browser` 查询会话状态及历史。新增代码继续受 `scripts/check-layers.mjs` 约束。

## 4. 浏览器连接与扩展

### 4.1 连接流程

1. Desktop 的 `setupBrowserControl()` 启动 MCP 服务，以及 `monkeyai-browser-host --listen` broker。用户在“浏览器”设置中完成用户级 native host 注册，并安装对应扩展。
2. 扩展 service worker 使用 `chrome.runtime.connectNative('com.chaitin.monkeyai.browser')`；浏览器启动该 helper 的 Native Messaging 客户端进程。开发版名称带 `.development` 后缀。
3. 客户端校验浏览器传入的扩展 origin，连接当前 OS 用户的 socket/pipe；broker 复核 origin 并分配 connection ID，再通过 stdio 与 main 通信。
4. 扩展发送 `hello`：`protocol`、`minProtocol`、`tools`、`version`、`installationId`、`browser`；Desktop 选择共同协议版本并返回 `welcome {connectionId, protocol, tools}`。每条连接独立协商工具集合；没有声明 tools 的旧组件仅按最初 9 个工具兼容，不推断支持高级功能。
5. 用户在扩展中选择“共享当前标签页”，Desktop 展示待连接页面。用户在 Desktop 选择已有会话及读取/交互范围后，才建立授权。
6. 授权生效后扩展 attach 对应 tab；Desktop 给 Agent 返回不透明的 `tabId`，不直接暴露浏览器原始数字 tab ID。

初次连接必须有用户可见的选择。扩展的 hello、重新连接或模型的 `browser_tabs` 调用都不会自行创建授权。候选页面有效期为 5 分钟，最多保留 32 条；页面弹出的窗口可以成为带父会话归属的候选，仍需用户在 Desktop 选择共享。Agent 主动调用 `browser_open_tab` 的授权继承规则见 8.3。

Chrome 没有适合这里直接使用的稳定 OS profile 路径接口。扩展在 `storage.local` 生成随机 `installationId`，broker 为每条连接分配 `connectionId`；后续可增加实例命名，当前 UI 展示浏览器类型和扩展版本。安装实例 ID 只用于识别，不是认证凭据，也不能据此跨连接恢复控制权。复制 profile、重装扩展和无痕环境都不能复用旧标签页句柄。

### 4.2 扩展权限

当前 manifest 申请 `debugger`、`nativeMessaging`、`storage`、`activeTab`，并把 `downloads` 声明为可选权限，由用户在扩展 popup 中开启。没有申请 `tabs` 或全站 host permissions；用户点击扩展后共享当前页。

不申请 cookies、history 或全站 content script 权限。`debugger` 本身是较强能力，不能把 `activeTab` 描述为对 debugger 的自动访问约束；实际可操作范围由 BrowserService 和扩展的授权表共同校验。

模型使用结构化命令，扩展执行随包发布的固定实现；不提供模型传入任意 JS、任意 CDP 方法或任意网络请求的入口。读取 DOM、创建隔离执行世界等所需脚本属于扩展固定实现。

当前 `frames.ts` 已使用 CDP flat sessions 处理 OOPIF，manifest 的最低 Chromium 版本为 125。frame 和其它工具能力均参与握手协商；`browser_tabs` 返回每个标签页支持的 tools，宿主和扩展在执行时再次校验。

### 4.3 service worker 和 debugger 生命周期

Native Messaging 长连接和活动 debugger session 可以延长 MV3 worker 生命周期，但都不等于进程永久存在。必须处理 `onDisconnect`、`debugger.onDetach`、标签页关闭、扩展更新、浏览器退出和 worker 重启。

打开 DevTools 或用户终止调试可能导致 debugger detach。此时立即停止派发命令，失效快照，并显示原因；恢复连接后需要核对页面，不能直接续跑旧操作队列。

原生消息使用 UTF-8 JSON，前置 4 字节本机字节序长度；stdout 专用于协议，诊断输出写 stderr。官方限制为 helper → 扩展单条不超过 1 MB，扩展 → helper 不超过 64 MiB。本方案额外限制每个消息帧为 256 KiB，图片和大结果使用带序号和总长度的分块，限制重组体积和超时，防止不完整分块长期占用内存。

## 5. 身份、授权与状态契约

下列为 `packages/protocol/src/browser.ts` 的核心契约摘录；标识均由可信代码生成，模型不能通过工具参数创建授权。

```ts
type BrowserAccess = 'observe' | 'interact'
type BrowserControlState =
  | 'ready'
  | 'running'
  | 'paused'
  | 'user_control'
  | 'needs_rebind'
  | 'outcome_unknown'
  | 'revoked'

interface BrowserScope {
  accountId: string
  sessionId: string
}

interface BrowserSessionRegistration {
  sessionId: string
  mode: 'default' | 'auto' | 'plan' | 'bypassPermissions'
  enabled: boolean
  tools: string[]
  supportsImages: boolean
  stopped?: boolean
}

interface BrowserExtensionGrant {
  id: string                    // 同时作为 Agent 看到的不透明 tabId
  tabId: number                 // 浏览器原始数字 ID，仅存在于可信桥接内部
  revision: number
  access: BrowserAccess
  origins: string[]              // 精确 origin：scheme + host + port
  expiresAt: number
}
```

Runtime / engine 的代次位于 `BrowserHostDescriptor`，由 bearer 绑定，不由 renderer 的 `BrowserScope` 声明。main 内部的 `Target` 组合 scope、`BrowserTab`、原始 tab ID、授权起点、当前 AbortController 和串行队列。

`BrowserBridgeRequest` 的 `execute` 分支携带 `operationId`、`grantId`、`revision`、`tool`、`args`、`deadline`；新建页和上传还携带宿主生成的 `newGrant`、`files`。这些是内部字段，不会原样出现在 MCP input schema。扩展不接收账号密钥或 MCP bearer。

连接状态与授权状态分别维护：浏览器在线不代表某个会话已经被授权；MCP 连接成功也不代表 extension 在线。

每个原始浏览器 tab 同时只允许一个会话拥有控制授权，读取也随该授权归属。其它会话请求相同 tab 时返回 `tab_in_use`；用户需要先解除原授权再共享，当前没有原子转交接口或占用者详情。同一会话的不同 tab 可以并行，单 tab 内观察与操作统一排队。

授权仅在当前运行实例内有效。持久化可以记住浏览器显示名称和“优先使用外部浏览器”等偏好，但不保存可直接恢复的 tab 授权。新会话不会继承旧会话授权，子代理也不自动继承父会话授权。

授予权限时先更新 main 中的待生效记录，再向扩展下发最小授权表（grant ID、revision、原始 tab、origins、访问级别、到期时间），收到 attach 和授权 ACK 后才置为 ready。撤销时 main 先使记录失效，再通知扩展；扩展断开本地管道后自行暂停。执行命令携带预期 grant revision，扩展在每个实际输入步骤前重新检查。初始授权可采用 30 分钟无活动失效、8 小时最长有效期，续期不扩大原范围，跨运行实例始终重新确认。

当前已经采用上述 30 分钟 / 8 小时限制，清理定时器每 5 秒检查一次；工具入口另外实时校验过期时间。`additionalOrigins` 最多 19 项，加当前顶层来源合计最多 20 项，由用户在共享时指定。

```mermaid
stateDiagram-v2
    [*] --> ready: attach 和授权 ACK
    ready --> running: 出队并通过校验
    running --> ready: 得到确定结果
    ready --> paused: 用户暂停或轮次取消
    running --> paused: 停止后续步骤
    ready --> user_control: 用户接管
    paused --> ready: 用户恢复或取消门禁随新轮次解除
    user_control --> ready: 用户恢复并失效旧引用
    running --> outcome_unknown: 交互已派发但结果无法确定
    outcome_unknown --> ready: 用户核对指定操作并恢复
    ready --> needs_rebind: 断线或 debugger detach
    running --> needs_rebind: 连接失效且无需保留 unknown 状态
    ready --> revoked: 撤权、过期或实例失效
    paused --> revoked: 撤权
    user_control --> revoked: 撤权
    outcome_unknown --> revoked: 撤权
    needs_rebind --> revoked: 清理旧授权
```

这是主要状态路径；任何仍有效的授权均可撤销。`needs_rebind` 需要新的共享候选和授权；不能用普通恢复复用失效连接。`outcome_unknown` 允许观察以核对页面，禁止再次交互；普通暂停和接管同时阻止读取与交互。新轮次只解除 `reason = turn_cancelled` 的暂停。

## 6. Runtime、HostLink 和 MCP 接入

### 6.1 宿主 MCP 描述

main 启动 BrowserService 后，在 HostLink 初始化信息中附加内部描述：

```ts
interface BrowserHostDescriptor {
  revision: number
  runtimeEpoch: string
  engineGeneration: number
  endpoint: string               // http://127.0.0.1:<随机端口>/mcp/browser
  bearer: string                 // 仅内存，不进入 renderer、日志或模型
}
```

使用保留 server name `monkeyai_browser`。装配后的引擎配置示例：

```json
{
  "name": "monkeyai_browser",
  "transport": "streamable-http",
  "url": "http://127.0.0.1:PORT/mcp/browser",
  "headers": { "Authorization": "Bearer <runtime-scoped-token>" },
  "enabled": true,
  "tool_filter": { "whitelist": ["browser_tabs", "browser_snapshot", "browser_click"] },
  "tool_states": {}
}
```

这里的工具列表仅用于示例，实际由已实现能力和用户工具开关计算。模型侧完整工具名为 `mcp__monkeyai_browser__browser_click` 等。

server 不写入 `connectors/user/local.enc.json`，不出现在可编辑的用户 MCP 列表。配置视图增加不含地址/凭据的 `hostCapabilities` 摘要，UI 显示为“桌面浏览器”。现有 `resourcePreferences.enabled['mcp/monkeyai_browser']` 和 `tool_states.monkeyai_browser` 可继续承载会话工具开关。

第一阶段新会话默认关闭宿主浏览器工具。用户在会话选择“使用浏览器”时，UI 先通过现有 `_monkeyai/session/resources/set` 提交 `{kind: 'resource', id: 'mcp/monkeyai_browser', enabled: true}`，等待资源装配完成，再通过 `HostApi.browserControl.grant()` 绑定共享页面。main 不直接写 Runtime 的资源偏好。绑定失败时保留“工具已开启、页面未授权”的明确状态，可重试或关闭工具，不能因为资源开关已经打开就自动共享任何页面。

新增本机 MCP 时拒绝使用保留名；旧配置若已有同名 server，报告资源冲突并暂不启用宿主浏览器，不静默覆盖用户配置。

### 6.2 资源配置的装配位置

保留 `ResourceLibrary.configuration()` 的纯资源合并职责，由已有的、无 Electron 依赖的 `HostResources` 在 `SessionResources` 最终下发路径装配：

```ts
// 示意：只在最终下发路径调用，必须覆盖新建后的更新、恢复和热更新。
const base = library.configuration(revision, gatewayKey, expert, preferences, connectors)
const config = hostResources.decorate(base, preferences)
```

`decorate()` 保留 base 中既有资源配置，遇到保留名冲突时不追加宿主 server。无 Desktop 宿主、缺少 `mcpToolCallMeta` 或 reset 失败时返回 base。当前宿主登记镜像 server 开关与工具 whitelist / blacklist / tool_states；**专家的完整工具上限仍由引擎执行**，不能把当前 `HostResources.desired()` 说成已计算所有专家策略。若产品要求 main 也独立执行该上限，需增加可信的“最终可调用工具集合”契约和相应测试，不能从模型参数推断。

新建顺序：

1. `prepareNew()` 保持原有资源准备，此时不注入需要真实会话归属的浏览器 server。
2. `engine.createSession()` 返回真实 ID，Runtime 创建 store 和 live session。
3. `resources.queue(live)` 装配宿主 MCP；`HostResources.prepare()` 先按新旧允许集合的交集登记 main，等待 ACK。
4. `engine.updateResources()` 成功后，`HostResources.commit()` 才开放新增工具。浏览器工具启用不等于授予标签页。
5. 第一条 prompt 仍经过当前资源就绪检查。用户可在此后将页面绑定到该会话。

从未尝试启用浏览器的会话，在禁用状态登记失败时仍可继续普通资源更新。`HostResources` 记录可能已经送达 main 的启用请求；一旦存在已启用或结果不明的登记，收紧与撤权必须收到 ACK，不能把通信错误当成关闭成功。对应降级和失败关闭路径已有测试。浏览器任务返回明确的能力不可用状态。

恢复时已知 session ID，但仍需重新登记当前实例。现有 `loadSession()` 会调用 `ensureActive()` 恢复引擎；新增的浏览器历史查询接口独立读取宿主记录，不调用 `loadSession()`、激活引擎或 attach 浏览器。引擎恢复不会恢复页面授权。

资源热更新需要保持以下约束：

- `pendingStamp()` 已包含宿主配置 revision，失败后保留的 `resourcePending` 不能重新下发过期 endpoint 或 token。
- 当前通过引擎 reset / 会话重新激活取得新描述并进入资源更新；后续若支持独立 descriptor 推送，也必须触发 `queue()`。普通工具开关变化不重新生成 token。
- 引擎 `sameConnection()` 忽略工具开关和 filter，但会比较 headers / URL；凭据轮换自然触发重连。
- extension 短暂离线更新宿主状态即可，不必每次让全部 MCP 连接重建。
- 资源开关关闭时先在 main 撤销执行权限，再热更新引擎；热更新失败也不能继续操作页面。

`HostResources` 同时产出宿主需要执行的工具允许集合，包含 server 开关和单工具配置。main 不仅检查“整个浏览器已启用”，也检查当前工具。收紧集合先在宿主生效；扩大集合等引擎更新成功后再开放。后续必须保留这一 prepare → engine update → commit 顺序；宿主失败应以明确资源状态呈现，并验证普通会话仍可继续的降级路径。

### 6.3 HostLink 消息

实际传输只有 `browser/request`、`browser/response`、`browser/changed` 三类消息，不能把早期设计的 `browser/session/register` 等名称当成可调用接口。请求使用独立 `browserPending` 表，不复用 access token 的 pending 表。

| 消息 / request.action | 方向 | 语义 |
|---|---|---|
| `browser/request` + `register` | Runtime → main | 创建或更新登记：session、模式、工具集合、图片能力、stopped |
| `browser/request` + `revoke` | Runtime → main | 撤权；`remove: true` 同时删除会话记录 |
| `browser/request` + `reset` | Runtime → main | 撤销旧引擎代次，返回新 descriptor |
| `browser/request` + `state` | Runtime → main | 查询会话控制状态 |
| `browser/request` + `operation` | Runtime → main | 按 session + toolCallId 查询操作 |
| `browser/request` + `artifact` | Runtime → main | 按 session + artifactId 查询产物 |
| `browser/response {id, result?, error?}` | main → Runtime | 对应请求 ACK 或错误 |
| `browser/changed {sessionId?}` | main → Runtime | 提醒 Runtime 重新查询并通知客户端；省略 sessionId 表示全局变化 |

普通请求超时 1.5 秒，artifact 查询 5 秒。初始 descriptor 位于 HostLink `init.browser`；reset 的响应替换 descriptor，目前没有独立的 descriptor 推送。HostLink 关闭时立即 reject browser pending、释放凭据请求并清除 descriptor，迟到响应不能恢复旧凭据；Runtime 的关停流程也调用这一清理。

`main/runtime.ts` 继续使用 `child === proc` 守卫：旧 runtime 的迟到登记和消息不能影响新账号或新实例。main 根据绑定进程确定账号，忽略消息里任何试图替换账号身份的字段。

### 6.4 MCP 调用者与引擎改动

当前 `ToolAdapter.Execute()` 已在参数外层注入：

```json
{
  "name": "browser_click",
  "arguments": { "tabId": "t7", "snapshotId": "s42", "ref": "e2" },
  "_meta": { "session_id": "真实引擎会话ID", "tool_call_id": "真实工具调用ID", "work_dir": "工作目录" }
}
```

当前子模块已通过 `tools.ToolCallIDFrom(ctx)` 注入 `_meta.tool_call_id`，并在 `initialize` capabilities 中声明 `mcpToolCallMeta`。这两处是不可省略的引擎前置条件；后续继续固定子模块提交，不在构建脚本临时修改 vendor 源码。

宿主只接受有效 bearer 对应的 runtime/engine 代次，再用 `_meta.session_id` 查询可信登记；`tool_call_id` 用于关联和去重。工具 arguments 中出现 `sessionId`、`accountId`、`grant`、`_meta` 等非 schema 字段时拒绝。`work_dir` 不作为授权证据。

当前引擎已为每次执行设置 call context，子代理也有独立 session ID。初期只有根会话登记；子代理浏览器调用返回 `session_not_registered`，不能回退为父会话身份。未来若支持委派，需要显式下放授权子集和并发归属规则。

## 7. MCP 工具契约

所有工具使用严格 JSON Schema：`additionalProperties: false`、字符串长度和数值范围上限。静态工具目录可以在 MCP 初始化阶段发现，`tools/call` 则必须通过完整会话与授权检查。

| 工具 | 主要输入 | 输出 | 访问级别 |
|---|---|---|---|
| `browser_tabs` | `{}` | 本会话已授权标签页及能力 | observe |
| `browser_open_tab` | `tabId`、`url` | 同 profile 下的新 tab；继承父页授权范围 | interact |
| `browser_close_tab` | `tabId` | 关闭回执；只允许本会话创建的页 | interact |
| `browser_focus_tab` | `tabId` | 将真实浏览器标签页置前 | interact |
| `browser_pending_pages` | `tabId` | 父页弹出的待共享页面 origin | observe |
| `browser_frames` | `tabId` | frame 句柄、父子关系、URL、是否已授权 | observe |
| `browser_snapshot` | `tabId`，可选已授权 frame | 页面结构、snapshot ID、截断标志 | observe |
| `browser_screenshot` | `tabId` | MCP image + 产物摘要 | observe |
| `browser_wait` | `tabId`、有限条件、`timeoutMs` | 条件结果和页面版本 | observe |
| `browser_navigate` | `tabId`、HTTP(S) URL | 导航结果、最终 URL、页面版本 | interact |
| `browser_click` | `tabId`、`snapshotId`、`ref` | 操作回执和观察到的变化 | interact |
| `browser_fill` | 元素引用、`text` | 是否完成输入，不自动附加 Enter | interact |
| `browser_press_key` | `tabId`、`snapshotId`、枚举按键 | 按键回执 | interact |
| `browser_scroll` | `tabId`、`snapshotId`、方向、可选 `pixels` | 滚动后位置与版本 | interact |
| `browser_dialogs` | `tabId` | 当前 JS dialog 的 ID、类型和文本 | observe |
| `browser_handle_dialog` | `tabId`、`dialogId`、`action`、可选 `promptText` | 接受 / 拒绝指定 dialog 的回执 | interact |
| `browser_upload_files` | `tabId` | 用户为该页选择的文件句柄、名称、大小、到期时间 | observe |
| `browser_file_inputs` | `tabId`、可选 `frameId` | 文件控件专用 snapshot 与引用 | observe |
| `browser_upload` | `tabId`、`snapshotId`、`ref`、`fileIds[]` | 将已授权文件设置到观测到的文件控件 | interact |
| `browser_download` | `tabId`、`url`、可选 `filename` | 下载 ID 与状态 | interact |
| `browser_downloads` | `tabId` | 只返回该授权发起的下载 | observe |
| `browser_cancel_download` | `tabId`、`downloadId` | 取消自有下载的回执 | interact |

访问级别描述的是工具所需控制范围，不承诺网页应用没有额外副作用。例如 `fill` 可能触发自动保存，滚动可能触发页面脚本，打开 URL 也可能产生服务端行为。

当前 `browser_wait` 的条件只有 `ready`、`text`、`url`，后两种是有限文本片段匹配；可选 `frameId`。它不接受 selector、JS 表达式或“元素可点击”条件，轮询间隔 150 ms，`timeoutMs` 范围为 100–30,000 ms，默认 10 秒。`ready` 接受 interactive / complete，避免长连接网站永久等待 networkidle。

其它已实现参数上限：URL 8,192 字符、fill 文本 16,384 字符、dialog prompt 4,096 字符、滚动距离 1–3,000 px、每次上传 1–10 个文件 ID。完整 schema 以 `BROWSER_TOOLS` 为唯一源，MCP 和扩展均调用 `parseBrowserTool()` 复核。

公共结果 envelope：

```ts
interface BrowserResult {
  operationId: string
  tabId?: string
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  page?: { url: string; title: string; documentVersion: string }
  artifacts?: BrowserArtifact[]
  data?: unknown
  error?: { code: string; message: string; recovery: string }
}
```

有结构化输出时，MCP `structuredContent` 与 text block 中的 JSON 表示必须一致。当前引擎会校验二者是否一致，并对 `outputSchema` 进行验证。失败用 `isError: true`，浏览器业务错误使用上述错误码，不复用 MCP 的“session not found”协议错误。

快照示例：

```json
{
  "operationId": "op_a91",
  "tabId": "t7",
  "outcome": "succeeded",
  "page": {
    "url": "https://example.com/orders",
    "title": "订单查询",
    "documentVersion": "doc_18"
  },
  "data": {
    "snapshotId": "s42",
    "truncated": false,
    "nodes": [
      { "ref": "e1", "role": "textbox", "name": "订单号" },
      { "ref": "e2", "role": "button", "name": "查询" }
    ]
  }
}
```

第一版不提供 `browser_evaluate`、任意 selector 执行、任意 CDP 调用、Cookie 导出或浏览器请求重放。新增工具需对应明确用例、能力标记和验证范围。

## 8. 页面观察和操作实现

### 8.1 Snapshot

通过 CDP Accessibility 域获取主 frame 的可访问性结构，结合 DOM 信息筛选有意义的文本、交互元素和状态。保留 role、name、必要的 value、disabled/checked/expanded 等属性；过滤密码值、隐藏噪声和重复容器。页面文本始终作为外部数据进入模型上下文。

不直接把整页 HTML 返回模型。当前节点预算为 1,000 个或 60 KiB 的节点序列化累计体积，先达到者截断；返回 `truncated` 和 `omitted`。这不是完整 JSON envelope 的大小上限，保存产物还有独立的 128 KiB 上限。当前没有快照分页 / 子树继续读取工具，不能把截断页面当作完整页面；后续按需增加范围观察能力。

`ref` 指向内部记录：连接 epoch、tab、frame、documentVersion、backend node、角色/名称摘要和 snapshot ID。ref 不使用页面自行提供的 ID 作为唯一可信标识，也不把浏览器底层句柄直接交给模型。

导航、frame 替换、debugger 重连和连接 epoch 变化使对应引用全部失效。DOM 局部变更不必每次清空全表，但执行前必须检查节点仍连接、角色/名称等目标语义仍匹配；不成立就返回 `stale_ref`，禁止自动换一个“类似按钮”。SPA URL/路由变化保守失效相关快照。

### 8.2 Click、fill、key 和 scroll

执行前解析元素引用，必要时滚动到可见区域，检查可见/启用状态和遮挡，再用 CDP Input 域发送输入。优先真实输入事件；固定 DOM 辅助脚本仅用于定位、观察和有限的状态验证。

`browser_fill` 只支持普通文本控件，校验长度、焦点和目标引用；密码框由用户接管，文件框使用专用上传工具。`press_key` 的允许集合不包含操作系统级快捷键，也不会调用系统鼠标键盘。fill 的回执包含 `inputDispatched` 和 `valueMatches`，避免把输入事件完成当成字段值一定被应用接受。

键盘事件和文本插入根据真实焦点再次校验：从顶层 activeElement 逐层检查 frame 和 Shadow DOM，先确认子 frame 来源被授权，再读取其焦点。密码 / 文件控件拒绝键盘输入；fill 还要求实际焦点的 backend node 和 frame 与观察到的目标一致。页面在 focus 事件里把焦点转到其它 iframe 时，不会把待填写文本交给该 iframe；若已经触发了 focus 等页面动作，仍按不确定结果处理。Chrome / Edge 回归覆盖未授权 iframe 抢占焦点、密码焦点和封闭 Shadow DOM 文本输入。

每个操作包含三段结果：执行前页面版本、实际派发的动作、执行后可观察状态。点击命令返回成功只表示输入已派发且完成约定观察，不能等同于订单、付款或发送消息在业务上成功。

导航可能使执行上下文销毁，这类预期变化不应一概判为失败；通过导航事件和最终页面状态确定结果。无法确认动作是否已经执行时进入 `unknown`，不能伪装为“未执行”。

### 8.3 iframe、弹窗和其它特殊页面

当前 frame 实现位于 `frames.ts`，行为如下：

- `browser_frames` 返回文档级随机句柄，导航改变 loader / URL / origin 后换新句柄，不直接暴露可长期复用的 CDP frame ID。
- `browser_snapshot({tabId, frameId})` 一次观察一个已授权 frame；主 frame 的快照只显示 iframe 边界，模型需要明确选择 frame。每个 tab 只保存最近一次 snapshot / ref 表，观察另一 frame 后旧引用失效。
- `authorizeFrame()` 检查目标及祖先链的精确 origin；`about:blank` / `srcdoc` 只有 CDP 给出有效非 opaque `securityOrigin` 时才可能获得访问，不因父页被共享就无条件放行。
- OOPIF 使用 `Target.setAutoAttach({flatten:true})` 和子 session；坐标逐层转换到顶层 viewport，并检查 iframe owner 遮挡。旋转 / 倾斜 frame 会被拒绝；复杂 CSS 变换仍须单独验收。

多标签页分两条路径：`browser_open_tab` 以一个已共享页为父页，只允许当前 origins 内的 URL，创建后继承同会话、读取/交互级别和授权最长有效期；`createdByAgent` 与扩展侧 `ownedGrants` 双重限制 `browser_close_tab`。用户自己共享的页只能解除控制，不能被该工具关闭。网页脚本 `window.open` 产生的页进入待共享列表；`browser_pending_pages` 只返回来源提示，用户共享后才 attach。

`chrome://`、其它扩展页面、浏览器 UI、非 HTTP(S) 页面和 debugger 禁止的目标不进入正常控制范围。对 HTTPS 形式的商店或特殊文档不能仅靠 URL scheme 判断可用，attach / DOM 能力失败时返回明确错误，用户接管。

JS dialog 已有 `browser_dialogs` / `browser_handle_dialog`。操作必须引用最近观察到的 `dialogId`，支持 alert、confirm、prompt、beforeunload；prompt 文本只在 `prompt + accept` 时有效。扩展在 dialog 打开时结束阻塞等待，返回对话框状态；其它页面命令返回 `dialog_open`，由后续显式工具或用户处理，不自动 accept。验收需包含鼠标按下时弹窗、导航 beforeunload 和跨 frame dialog。

### 8.4 上传和下载

上传走“用户选择 → 宿主暂存 → 句柄调用”的链路：

1. UI 调用 `HostApi.browserControl.chooseUploadFiles()`，main 使用原生文件选择器取得路径；模型不能在工具参数中提供本地路径。
2. `BrowserUploads.stage()` 校验普通文件、数量、大小和当前授权，把文件复制到会话 `uploads/<随机ID>/<文件名>`。复制过程校验大小 / 修改时间并计算 SHA-256，返回 15 分钟有效的文件句柄。
3. Agent 用 `browser_file_inputs` 观察文件控件，获得专用 `snapshotId + ref`；包括常见隐藏文件控件，但仍限定已授权 frame。
4. `browser_upload` 只接收 `fileIds`。main 验证会话、grant、到期时间及暂存副本摘要后，把内部路径交给扩展；扩展用 `DOM.setFileInputFiles` 设置目标控件。页面 change 事件可能立刻上传，回执只证明文件设置步骤完成。

当前上限为单文件 64 MiB、每个 grant 同时最多 10 个有效文件、每账号暂存总量 256 MiB。过期句柄立即不可再用，后台每 5 秒回收一次；撤权、断线和关页触发回收，新进程首次访问存储时清理旧上传副本。在途上传通过 `acquire()` 持有租约，执行结束的 `finally` 释放租约后才允许清理；新一批选择前也回收过期文件，释放配额。删除账号 / 会话仍立即撤销归属并清理目录，不恢复旧句柄。

下载使用扩展可选的 `downloads` 权限，`BrowserDownloads` 只记录本模块发起且属于当前 grant 的下载。完成且浏览器判定安全、文件仍存在时才返回路径；不调用危险文件放行接口。`filename` 只允许文件名，由浏览器决定下载目录和重名处理，不允许模型指定任意保存路径。

下载启动 URL 受 origin 检查，读取状态时还复核 `finalUrl`；发现未授权来源会取消仍在进行的下载，并禁止向模型返回文件路径。这不是重定向前的网络拦截，不能承诺请求尚未发生。撤权、关页和断线会取消本授权未完成的工具下载；完成文件保留。扩展在 `storage.session` 保存有限的下载 ID 回执，worker 重启后取消遗留未完成任务，不恢复页面授权。若可选 downloads 权限被用户撤销，清理在权限恢复后重试，用户也可在浏览器下载列表中管理文件。页面点击产生的其它下载不自动纳入管理。

## 9. 权限模式与用户接管

### 9.1 两层约束

沿用引擎对工具的 permission 检查；宿主额外负责“这个调用有没有权访问这个页面”的执行范围校验。后者包含账号、代次、会话、tab、origin、读取/交互授权、暂停状态和资源开关，不能被引擎的 allow 规则取消。

当前引擎 `auto` 对普通 MCP 工具允许执行；`default` 默认询问；`plan` 的只读工具集合是固定内置名单，**不会因为 MCP 的 `readOnlyHint` 而自动允许 `browser_snapshot`**。对应浏览器行为如下：

| 引擎模式 | 当前浏览器行为 |
|---|---|
| `auto` | 在用户已授予的 observe / interact 范围内执行 |
| `default` | 沿用引擎逐工具审批；审批通过后仍检查页面授权 |
| `plan` | 当前默认策略会拒绝这些 MCP 工具；宿主也保持禁用，界面提示暂不支持此模式下的浏览器工具 |
| `bypassPermissions` | 跳过引擎审批，但不会自动建立页面授权、解除暂停或扩大来源范围 |

后续若要求 plan 下可读浏览器，应在引擎正式增加可信宿主工具效果描述，明确哪些调用只读，并补充模式测试。不能仅把 server 名加入硬编码只读名单，也不能相信任意 MCP server 自报的 annotations。

“总是允许 `browser_click`”记忆属于引擎工具审批，不等于授权所有标签页和网站。页面授权仍限于当前会话和用户选定范围。

通用 CDP 无法可靠识别所有网站的付款、发送、删除和自动保存语义。本方案不会声称仅凭按钮文字就能完整拦住高风险操作：初始共享默认为 observe；用户开启 interact 时明确展示目标页面和允许交互范围。需要逐动作审阅时使用现有 `default` 模式；需要业务级强确认的场景，使用有结构化参数的业务工具或经过验证的站点适配器。

当前浏览器界面的“逐项审批”入口通过 `reviewBrowserActions()` 调用标准 `session/set_mode`，切换为 `default`。这一操作作用于整个会话，不能显示成只改变浏览器权限。这里不新增第二套宿主动作审批队列。

### 9.2 origin 检查的边界

以 URL 解析后的精确 origin 匹配授权，包含 scheme 和 port，禁止字符串前缀匹配。拒绝带用户名密码的 URL，初期仅 HTTP(S)。localhost / 内网是否可访问沿用用户明确选择的页面范围，不额外推断组织策略已经存在。

`browser_navigate` 在派发前检查目标 origin；页面自己重定向、点击跳转或用户手动切换到未授权 origin 时，马上暂停后续读取/操作并要求扩展授权。跨站 OAuth 登录可以由用户接管，完成后重新绑定页面。

这是一条**自动化访问范围约束**，不是网络沙箱：页面自己的子资源、请求和已经发生的跳转不由这个检查完整拦截。架构文档中内嵌浏览器未来的 `webRequest` 白名单不能直接视为外部扩展已经具备的网络策略。

当前 origins 同时用于顶层页面和显式 frame 观察 / 操作的校验；用户可以在初次共享时填写附加来源。截图仍是整个共享标签页的可见合成画面，可能包含未获 DOM 访问授权的跨域 iframe。frame DOM 授权不等于截图内容隔离；需要只看特定来源时，还必须增加截图裁剪 / 遮盖及相应测试。

### 9.3 接管

Desktop 控制条提供暂停、接管、恢复和解除连接；扩展 popup 提供“我来操作”和“解除连接”。从扩展接管时先在本地停止接受后续命令，再向 main 上报，不依赖 renderer、Runtime 或模型先响应。从 Desktop 发起时先封住宿主派发并取消在途操作，再向扩展发送控制命令。

暂停使待执行操作失败返回 `paused`；已经派发的网页动作不能撤销，按实际观察结果收尾。接管期间失效旧快照；恢复后先重新观察页面，更新 grant revision，再接受下一条操作。

第一阶段以显式接管、导航检测和 debugger detach 为确定性机制。自动识别人类点击/键盘输入只能作为辅助：`event.isTrusted` 无法可靠地区分用户输入和浏览器自动化输入，不能据此承诺“用户碰一下鼠标就必定抢占”。

## 10. 操作队列、去重、取消与异常恢复

### 10.1 一次调用的执行流程

```mermaid
sequenceDiagram
    participant E as OhMyAgent
    participant B as BrowserService
    participant X as 扩展
    participant P as 页面
    E->>B: tools/call + bearer + _meta(session, toolCall)
    B->>B: 校验代次/授权/模式/开关，按 tab 入队
    B->>B: 出队时再次校验 grant revision 和页面版本
    B->>B: 记录 operation intent，分配 operationId
    B->>X: execute(operationId, tab, expectedDocument, deadline)
    X->>X: 去重并校验本地授权/暂停状态
    X->>P: CDP 观察或输入
    P-->>X: 页面状态/导航事件
    X-->>B: 结果 + 页面版本 + 产物
    B->>B: 保存结果与产物，更新操作记录
    B-->>E: MCP 结构化结果 / image
```

同 tab 的读和写都串行，保证 snapshot 的时序可解释；授权撤销和停止信号使用优先控制通道，不能排在长等待操作之后。队列设置长度上限，例如 16；调用方不得无限堆积。

当前普通动作超时 10 秒，导航 / 新建页 30 秒，等待按 `timeoutMs` 且最多 30 秒；排队时间计入 deadline。取消信号贯穿 MCP HTTP 请求、服务调度、本地桥接与扩展执行。CDP 方法已经派发时，取消只停止后续步骤，不承诺回滚网页副作用。

### 10.2 去重与不确定结果

当前内存中的在途去重键为 `(runtimeEpoch, engineGeneration, sessionId, toolCallId)`；持久化查询按 `sessionId + toolCallId` 建索引，记录另外保存 epoch / generation。工具名与按键排序的参数摘要计算 SHA-256。同键同参数返回已有结果或等待同一执行；同键不同参数返回 `operation_conflict`。

因此历史回执可以跨 Runtime 代次被查到，不能把持久化索引描述为完全按 epoch 隔离。跨代同 toolCallId、同参数返回原回执且不再次派发；新 toolCallId 引用旧 tab 被拒绝，相同 toolCallId 改为新 tab 也会冲突。恢复测试覆盖这些路径。截图回执还校验当前模型图片能力，换为非视觉模型后不会通过去重分支返回图片。引擎若改变 toolCallId 的生成或恢复语义，需要同步修订该契约。

main 在派发交互动作前持久化 intent；扩展在派发 CDP 前保存最小操作状态，并按同一个 operation ID 去重。扩展的 `storage.session` 可保存有限的状态摘要，图片和页面内容不放在那里。worker 恢复后未完成的 intent 视为结果不明，不能无条件重放。

这不构成网页业务的 exactly-once 保证。若动作可能已经执行但响应丢失，记录 `outcome_unknown`，暂停该 tab 的后续交互；允许重新观察并由用户确认实际状态后解除。仅获取一个新快照不会自动证明上一个提交没有发生。

当前引擎 HTTPTransport 在 MCP session 失效时可能重新握手并重试调用，因此浏览器业务错误不能返回 MCP session-not-found。宿主 MCP 初期采用 SDK 支持的 stateless HTTP 模式；业务去重仍保留，不依赖 HTTP request ID 或 MCP transport session ID 作为操作身份。

模型自己以新 toolCallId 再发一次同样的操作不属于传输层重试，不能仅靠请求去重防止。`outcome_unknown` 状态的交互锁负责阻止这种重复提交；错误信息要求先核对状态。

### 10.3 生命周期处理表

| 事件 | 必须执行的动作 |
|---|---|
| `session/cancel` | 先封住该会话新操作并取消队列，再调用现有引擎 cancel；已派发动作按确定/不确定结果收尾 |
| 新一轮 prompt | 仅恢复由上一轮取消产生的执行门禁；用户暂停、接管或 unknown 锁不能被自动解除 |
| 权限模式切换 | main 先进入更新门禁，确认引擎结果后提交新模式；失败恢复旧模式；同步失败时保持浏览器停止 |
| 关闭/删除会话 | 撤销授权、终止队列、detach；删除时清理本会话浏览器历史和产物 |
| 删除父会话 | 沿用 Runtime 递归删除，同时清理可能存在的子会话产物；初期没有继承授权 |
| 引擎退出/重启 | 旧代次撤权；轮换引擎凭据与登记状态；旧命令和回执失效 |
| Runtime 退出 | main 立即撤销绑定该进程的全部权限，不能等待新的 Runtime 请求清理 |
| 账号切换/服务器切换 | 在停止旧 Runtime 前封住旧 epoch；新账号重新共享页面 |
| Desktop 主窗口隐藏/关闭但应用仍在托盘 | 外部控制服务继续存在，保留扩展上的暂停/撤销入口 |
| Desktop 应用退出 | 限时撤权和断开；关闭 helper 管道；扩展本地失去连接后停止执行 |
| 浏览器或扩展断线 | 队列停止、句柄失效、在途动作按状态收尾；连接恢复为 `needs_rebind` |
| tab 关闭/换 frame/跨授权 origin | 失效相关 ref，关闭或暂停对应授权 |

外部标签页在撤权时只 detach，不自动关闭；Cookie、存储和下载文件也不随 MonkeyAI 账号删除。当前 Agent 新建页带 `createdByAgent`，只有显式 `browser_close_tab` 会关闭它；会话退出不自动批量关页。

新增清理过程必须服从现有退出预算：Runtime 自身 9 秒硬截止、宿主 10 秒优雅退出预算。浏览器撤权立即生效，清理等待设独立短超时，不能逐个等待所有导航超时耗尽退出预算。

## 11. 图片、操作历史与数据归属

### 11.1 模型和 UI 使用不同输出路径

模型通过 MCP `content: [{type: 'image', mimeType, data}]` 接收截图。当前 `ToolAdapter` 已将其转成 `ToolResult.Images`，无需把 base64 塞进文本 JSON。选择不支持图片的模型时只提供结构信息，并明确截图无法参与模型判断。

图片能力使用现有 `ModelRegistry.runtimeConfig().supports_images`，经可信会话登记/更新传给 main；模型切换和配置刷新时同步。模型不支持图片时，Agent 的 screenshot 工具返回 `model_vision_unavailable` 并提示使用 snapshot；用户仍可在 Desktop 查看本地截图，不能把 base64 文本作为模型视觉的替代。

UI 工具事件只有截断文本，现有 `TOOL_OUTPUT_PREVIEW_CHARS = 64_000` 只是 Runtime 对已经收到的文本再做展示裁剪，不能恢复上游截掉的内容。因此需要浏览器操作查询，不把通用工具投影误改成“已经拥有完整截图”。

### 11.2 持久化归属

当前 main 拥有的目录：

```text
<userData>/profiles/<accountId>/browser/
  deleted.jsonl                    删除会话的墓碑，防止在途记录复活
  sessions/<sessionId>/
    operations.jsonl               intent / result / unknown，按 toolCallId 关联
    artifacts/<artifactId>.json    有限页面结构
    artifacts/<artifactId>.jpg     截图
    uploads/<fileId>/<name>        用户选定文件的暂存副本
```

`preferences.json` 和浏览器实例重命名是后续功能，当前没有该文件。宿主授权和 ref 只在内存中存在；原生连接注册使用设备级 `userData/browser-host/`，不是账号会话数据。

原有 `runtime/sessions/<id>/events.jsonl` 继续只保留原始引擎消息，不向里面伪造 CDP/HostLink RPC。浏览器操作记录是独立的宿主记录，通过真实 `toolCallId` 关联。原有 `replay.jsonl` 重建逻辑保持其数据来源边界。

每条操作至少包含：scope、toolCallId、operationId、tab 句柄、工具名、脱敏参数摘要、grant revision、开始/结束时间、结果状态、错误码和产物 ID。密码、Cookie、Authorization、MCP bearer 不写入；输入文本默认只记录长度/摘要，完整页面产物需遵守用户对页面读取的授权。

上面的摘要规则只约束新增宿主记录。当前引擎历史和 Runtime 原始 `tool_call` 事件仍可能包含 `browser_fill.text`，页面快照和图片也可能由引擎存入自己的历史；新增产物配额不能代替整套会话数据的保留策略。密码等凭据由用户在接管状态下输入，不作为工具参数传递。若产品要求普通填写内容也不进入原始日志，需要先设计引擎侧引用式敏感输入或日志契约变更，不能在宿主收到调用后才宣称已经脱敏。

操作记录同时保存执行范围校验的允许/拒绝结果及原因；被拒绝的调用也能定位到对应身份和工具，但错误响应不泄露其它会话的页面内容。这是宿主执行范围记录，现有引擎审批继续保留在其原始 RPC 日志中。

文件名只使用宿主生成的随机 ID，目录使用经过严格校验的账号/会话 ID，禁止通过 URL 或页面标题拼文件路径。产物先写临时文件再 rename；交互 intent 在派发前落盘。main 恢复时把未完成 intent 标为 unknown，绝不自动执行。

当前限额：单截图压缩后 2 MiB、单页面结构 128 KiB、每账号浏览器产物总量 256 MiB。产物超额时按 mtime 清理旧文件并保留当前新文件，操作元数据仍在；读取已清理产物返回 `artifact_expired`。上传暂存另有 256 MiB 配额，两者不共享。`operations.jsonl` 尚无总量 / 保留期上限，后续应增加归档或压缩，但不能丢弃未决 intent 和必要的去重结果。

当前删除流程已通过带 ACK 的 `browser/request {action:'revoke', remove:true}` 清理记录，而不只依赖 `onSessionDeleted` 单向通知。`BrowserOperationStore.remove()` 先写墓碑并 fsync，再删除会话目录，后续启动重试墓碑清理；迟到结果不得重建已删除记录。账号删除同样清理目录，不能把 detach 成功视为数据清理成功。

文本层过滤密码字段不代表截图绝对没有敏感信息。截图按显式读取授权使用；需要遮盖时先在本地处理，再进入模型和产物存储，不声称能自动识别所有敏感内容。

### 11.3 客户端查询接口

已在 `packages/protocol/src/methods.ts` 登记和校验的 ACP 扩展：

| 方法 | 作用 |
|---|---|
| `_monkeyai/session/browser/state` | 读取本会话的连接、授权和控制状态快照 |
| `_monkeyai/session/browser/changed` | 状态通知，带宿主实例及单调递增 stateVersion |
| `_monkeyai/session/browser/operation` | 按 sessionId + toolCallId 取完整操作详情 |
| `_monkeyai/session/browser/artifact` | 按 sessionId + artifactId 取受限的图片/结构内容 |

Runtime 首先检查账号内会话存在及请求上下文，再经 HostLink 向 main 获取记录。客户端不能传任意文件路径。历史查询不要求原浏览器在线，也不会启动引擎或恢复页面控制。

连接状态经宿主 IPC 展示，会话查询/通知使用上表作为统一客户端接口；状态以 main 为源，renderer 仅维护投影。`instance` 使用 Runtime epoch，`stateVersion` 在宿主进程生命周期内单调递增，Runtime 切换不会归零。UI 丢弃较旧版本，会话状态另外必须匹配当前宿主 instance；旧请求和旧实例通知不能覆盖新状态。

## 12. Desktop 界面与现有内嵌浏览器

保留 `HostApi.browser` 和 `BrowserPane` 的布局、手动导航能力。当前 `HostApi.browserControl` 负责本机连接和用户操作入口，实际接口如下：

```ts
interface BrowserControlHost {
  status(): Promise<BrowserHostStatus>
  registerNativeHost(): Promise<BrowserHostStatus>
  unregisterNativeHost(): Promise<BrowserHostStatus>
  openExtension(): Promise<void>
  grant(input: BrowserGrantInput): Promise<BrowserTab>
  chooseUploadFiles(scope: BrowserScope, tabId: string): Promise<BrowserUploadFile[]>
  pause(scope: BrowserScope, tabId: string): Promise<void>
  takeOver(scope: BrowserScope, tabId: string): Promise<void>
  resume(scope: BrowserScope, tabId: string): Promise<void>
  resolveUnknown(scope: BrowserScope, tabId: string, operationId: string, grantRevision: number): Promise<void>
  revoke(scope: BrowserScope, tabId: string): Promise<void>
  focus(scope: BrowserScope, tabId: string): Promise<void>
  onState(listener: (state: BrowserHostStatus) => void): () => void
}
```

以上是用户操作 API，scope 经可信 renderer IPC 和 main 登记双重校验；`grant()` 只能使用扩展提供的一次性 candidate，不能传任意浏览器数字 tab ID。候选列表位于 `status().candidates`，没有单独的 `listShareCandidates()`。非 Electron 环境的 HostApi 降级实现返回 `host_unavailable`。

`resume()` 只处理普通暂停或接管。unknown 状态必须经“我已核对页面结果”操作调用 `resolveUnknown()`，精确匹配待核对 operation 和 grant revision；普通恢复按钮和新 prompt 都不能隐式解除它。

当前 UI 入口及后续保持的交互：

- 设置中的浏览器连接项：扩展安装入口、helper 注册/修复、版本和连接诊断。
- 会话中的页面选择及状态：浏览器实例、标题、当前 origin、读取/交互范围、占用情况。
- 持续可见的控制条：正在操作、暂停、用户接管、需要重新绑定、结果待核对。
- 浏览器工具详情：按真实 toolCallId 查询操作记录，展示页面、动作、结果和截图；产物已清理时仍显示操作摘要。

当前已采用分层组合：`features/browser-control` 维护交互组件，`AppShell` 将 `BrowserControlPanel` 注入 `WorkspacePanel.browserControl` 插槽，设置页组合 `BrowserConnectionSettings`。`features/workspace` 不横向 import 浏览器 feature。工具详情位于 `entities/tool-call/BrowserToolDetails.tsx`，通过 services 按 `sessionId + call.id` 查询，不能反向依赖 feature。

外部 Chrome 页面不会自动嵌进 Electron。第一阶段展示状态、截图和“切换到此标签页”，用户在真实浏览器中看见执行过程。`NativeViewport` 仍只管理 Electron 的原生视图。

后续 `EmbeddedAdapter` 从现有 BrowserHost 获取受控页面句柄，使用 `webContents.debugger`，不打开远程调试端口。不要把 WebContents 暴露给 renderer。当前 BrowserHost 以 owner window 管理页面，窗口关闭就释放；若要支持无窗口内嵌任务，应另行拆分页面所有权与视图挂载，不能仅接上 adapter 就宣称可后台运行。

适配器抽取时保留 MCP schema 和 `BrowserService` 的授权 / 历史逻辑，只把 attach、execute、detach、事件订阅和 capabilities 下沉到 `BrowserAdapter`；`ExtensionAdapter` 包装现有 `BrowserBridge`，`EmbeddedAdapter` 包装 Electron debugger。对两种后端运行同一套授权、过期、取消和 unknown 契约测试，避免维护两套策略。

## 13. 安装、打包与版本升级

### 13.1 native host

当前 `apps/browser-native-host` 使用独立 Go module；Windows named pipe 依赖 `go-winio` 和 `x/sys/windows`，Unix socket 使用 OS 文件权限。构建保持目标平台明确，不依赖终端用户安装 Node。

输出到现有资源布局：

```text
apps/desktop/resources/bin/<os>-<arch>/
  ohmyagent[.exe]
  monkeyai-browser-host[.exe]
```

`scripts/browser-native-host.mjs` 已集成到 `scripts/package.mjs`，构建时从扩展 public key 计算 ID，通过 Go ldflags 注入 allowedExtensionIDs。打包时从平台目录复制到 `Resources/bin/`，扩展进入 `Resources/browser-extension/`；开发 helper 带 `-dev` 后缀且不能混入发行包。macOS 签名必须包含 helper，Windows 发布应校验 helper 签名和可执行路径。现有 fuses 不需要放宽。

### 13.2 注册和本地 IPC

注册 manifest 使用固定 host name 和当前实际 helper 绝对路径，`allowed_origins` 只包含对应扩展 ID。当前发行版 ID 为 `libpbmcohgkicjmbieofcjgkkgpdgfje`，开发版为 `bphjfjelgdfihghgkbidaeeepihmfikk`；以构建时的 key 推导结果为准。开发使用独立 host name、helper 名称和 IPC 路径，避免连接生产实例。

Chrome / Edge 的 manifest 位置和 Windows 注册表键按平台封装；用户级注册不要求管理员权限。应用移动、升级和安装目录变化后在用户启动/修复流程中幂等重写注册。“停用本机连接”先停止 broker，再删除与本安装标记摘要匹配的 manifest；Windows 只删除仍指向本 manifest 的键。注册被另一安装实例替换时拒绝删除，提示先修复。Windows 状态查询同时检查 registry 与 manifest，日常页面状态推送复用缓存，避免逐操作启动 reg.exe。

Unix socket 放在仅当前用户可访问的运行目录，控制路径长度；Windows named pipe 设置当前用户 SID 的访问 ACL。协议端点不开放任意 OS 命令。helper 的 caller origin 校验、OS 权限和 Desktop 用户确认共同约束来源，不把它描述为能隔离同一 OS 用户的任意恶意进程。

helper 与 main 使用确定的本地发现规则，避免要求浏览器继承 Desktop 环境变量：macOS/Linux 可采用 `/tmp/monkeyai-browser-<uid>/control.sock`，父目录必须由当前 uid 持有、权限为 0700 且不是符号链接；Windows 使用包含当前用户 SID 摘要的固定 pipe 名并限制 ACL。开发和生产使用不同命名空间。启动时只清理确认由本实例拥有的失效端点，不删除未知文件；握手中的连接 epoch 每次启动重新生成。

Linux AppImage 的挂载路径不能直接作为下次启动可用的 helper 固定路径：注册前需把与当前发行版本匹配的 helper 放到稳定用户目录，再更新 manifest；文件校验和升级替换规则需要独立测试。Desktop 未运行时 helper 返回“应用未启动”并退出，第一阶段不自动寻找和启动不确定的可执行文件。

### 13.3 MCP 端点和升级兼容

MCP 仅监听 `127.0.0.1` 随机端口，校验 Host 和 Origin；不对网页开放跨域访问。每个 runtime/engine 代次使用随机 bearer，轮换立即失效旧凭据；地址、token 不写全局 env、URL query、普通日志、会话记录或配置视图。

当前 extension / Desktop 支持 `BROWSER_PROTOCOL_VERSION = 1`；hello 声明支持范围和工具名，协商工具集合取本机已知工具与对端声明的交集。未知未来工具被忽略，非法声明或无共同版本拒绝连接。没有能力声明的旧组件仅开放原始 9 个工具。helper 的 ready / 本地 hello 带协议版本与构建时注入的组件版本，Desktop 可报告不兼容组件；helper 仍只理解 framing 与路由，不执行浏览器业务命令。

extension 静态脚本独立构建，包内不下载执行远端脚本。**当前交付方式仍是打开扩展目录并手动加载**，Chrome / Edge 商店分发尚需完成；正式安装路径应提供商店链接和组件状态，商店 public key / 扩展 ID 必须同步到扩展构建、helper 允许列表和 native manifest。

### 13.4 发布顺序与回退

先固定引擎提交和桥接协议，再构建相匹配的 helper / 扩展 / Desktop，最后在三平台运行安装及升级验收。扩展商店与 Desktop 更新不会同时发生，因此兼容性验收至少包含当前版对当前版、当前 Desktop 对前一扩展版、前一 Desktop 对当前扩展版；不兼容组合应停止控制并提供修复入口。

当前新会话的 `mcp/monkeyai_browser` 默认关闭，可按受支持工具集合开放。后续远端灰度需要独立宿主配置，当前没有该开关。回退时先禁用宿主工具并撤销所有 grant，停止 broker，再恢复匹配的组件版本。保留历史产物但不恢复旧授权；“停用本机连接”可清理本安装实例的注册项，操作系统安装器的卸载流程仍需按发布渠道验收。

## 14. 错误码与诊断

| 错误码 | 含义 | 调用方动作 |
|---|---|---|
| `browser_unavailable` | 当前宿主或引擎不具备能力 | 展示原因，继续其它任务 |
| `engine_capability_missing` | 引擎缺少可信工具调用 ID 元数据 | 提示升级，禁用控制工具 |
| `model_vision_unavailable` | 当前模型不能接收工具图片 | 使用结构快照，用户可在本地看图 |
| `browser_disconnected` | extension/helper 不在线 | 等用户连接，停止操作队列 |
| `session_not_registered` | 会话/代次没有可信登记 | 拒绝，不使用参数中的备用身份 |
| `tab_not_granted` | tab 不属于会话授权范围 | 引导用户共享页面 |
| `interaction_required` | observe 授权下请求交互 | 引导用户明确开启交互 |
| `tab_in_use` | 标签页属于其它会话 | 用户转交控制权 |
| `origin_not_granted` | 当前或目标来源越界 | 暂停并重新授权 |
| `stale_ref` | 页面或元素引用失效 | 重新获取快照 |
| `target_not_interactable` | 隐藏、禁用、遮挡等 | 观察页面并处理原因 |
| `unsupported_target` / `unsupported_capability` | 受限页面或功能未实现 | 用户接管或换受支持路径 |
| `frame_origin_not_granted` | 目标 frame 或祖先来源未授权 | 用户添加明确来源后重新共享 |
| `upload_not_granted` / `upload_file_changed` | 文件句柄失效、归属不符或副本改变 | 重新选择文件 |
| `download_permission_required` | 可选下载权限未开启 | 在扩展 popup 开启下载管理 |
| `download_origin_not_granted` | 下载最终来源越界 | 停止访问该文件，核对授权来源 |
| `native_host_registration_changed` | 注册由其它安装实例替换 | 修复后再停用，不删除其它注册 |
| `paused` / `user_control` | 控制已暂停/接管 | 等用户恢复，不自动解除 |
| `operation_conflict` | 重复身份对应不同参数 | 拒绝并记录协议问题 |
| `outcome_unknown` | 动作可能发生，结果不确定 | 禁止重复交互，核对实际状态 |
| `artifact_expired` | 历史产物已清理 | 保留摘要，明确显示不可查看 |
| `version_mismatch` | 组件协议不兼容 | 提示升级具体组件 |

日志记录连接/操作 ID、阶段、耗时、错误码、队列等待和产物体积；页面正文、输入值和截图不进入普通诊断日志。可观测指标先覆盖连接成功率、操作成功率、stale_ref 比例、超时、断线和 unknown 次数，定位实际可靠性问题。

## 15. 文件级实施清单

本轮不需要重新创建外部浏览器主链路。下面把现有模块与下一步修改对应起来；每项 PR 应同时附带相应故障或边界测试。

| 文件/目录 | 当前实现 | 下一步变更 |
|---|---|---|
| `packages/protocol/src/browser.ts` | 类型、22 个工具 schema、消息分块、协议范围与工具能力协商 | 新协议维持明确的兼容规则 |
| `packages/protocol/src/methods.ts`、`packages/host-bridge/src/browser-control.ts` | ACP 与本机控制接口 | 与诊断、下载恢复等新增交互同步，保留精确的参数校验 |
| `apps/desktop/src/main/browser/service.ts` | 授权、队列、跨代去重、连接能力、控制竞态保护 | 接入第二后端时再抽取 queue / adapter |
| `apps/desktop/src/main/browser/mcp-server.ts` | 鉴权、静态工具目录、MCP 编码；执行由 service 按连接能力约束 | 保留 Host / Origin 和请求体限制 |
| `apps/desktop/src/main/browser/native-bridge.ts` | broker 生命周期、版本、pending、超时、取消 | 新 helper 协议的兼容测试 |
| `apps/desktop/src/main/browser/native-registration.ts` | 三平台注册与归属校验、停用清理、Windows registry 状态、开发隔离、AppImage 路径 | 对应平台安装器的升级 / 卸载验收 |
| `apps/desktop/src/main/browser/operations.ts` | fsync intent、产物配额、墓碑 | 大日志归档、索引增长控制和主进程 I/O 性能评估 |
| `apps/desktop/src/main/browser/uploads.ts` | 文件副本、摘要、句柄、配额、租约及过期 / 撤权 / 启动回收 | 大文件与慢磁盘性能测量 |
| `apps/desktop/src/main/browser/setup.ts`、`runtime.ts`、`index.ts` | 服务装配、IPC、Runtime 代次绑定 | 将恢复失败映射为可操作的状态；回归退出预算 |
| `packages/runtime/src/host.ts` | HostLink pending、超时、关闭清理及迟到响应拒绝 | 独立 descriptor 推送按需求演进 |
| `packages/runtime/src/server/host-resources.ts` | prepare / commit、能力门禁、瞬态 MCP 配置、未启用会话的宿主故障降级 | 若需要宿主独立执行专家上限，接入可信最终工具集合 |
| `packages/runtime/src/server/session-resources.ts`、`session-manager.ts` | 创建、恢复、热更新、取消、模式和换模同步 | 竞态测试，旧 pending descriptor 不得重发 |
| `apps/browser-extension/src/worker.ts`、`frames.ts`、`page.ts` | 连接协商、授权、页面 / frame / dialog、恢复竞态及主文档等待 | 更多复杂站点的断线和取消回归 |
| `apps/browser-extension/src/downloads.ts` | grant 归属、下载回执、取消、重启清理和最终来源检查 | 保持只查询自身下载，权限恢复后继续清理 |
| `apps/browser-native-host/` | Go broker / 客户端、组件版本、Unix socket / Windows pipe | 三平台实际安装权限验收 |
| `apps/web/src/features/browser-control/`、`services/browser/` | 连接与停用、共享、控制条、ACP 查询、跨 epoch 过滤、文件授权反馈 | 更多状态与错误的交互验证 |
| `apps/web/src/entities/tool-call/BrowserToolDetails.tsx` | 按真实 toolCallId 回看产物 | 过期 / 断线历史体验，完善高级工具摘要 |
| `scripts/browser-native-host.mjs`、`scripts/package.mjs`、CI | helper / 扩展构建和测试接入 | 商店签名身份、升级 / 卸载和多平台发布矩阵 |
| OhMyAgent 固定子模块提交 | 已有可信 session / toolCall 元数据与 capability | 基础闭环无须再改；plan 只读和委派按独立引擎需求设计 |

现有 `ARCHITECTURE.md`、`RESOURCE-CONFIG.md`、`LOCAL-STORAGE.md`、`UI-ARCHITECTURE.md` 和 `BUILDING.md` 已包含浏览器接入说明，继续随相应代码 PR 更新；不要把“有源文件”直接改写为“正式支持”。

## 16. 实施阶段与验收

原 P0–P5 路线保留为能力分组，按当前源码重新标注状态：

| 阶段 | 当前源码状态 | 仍需满足的验收条件 |
|---|---|---|
| P0：协议和引擎前置 | 已有 schema、HostResources、toolCallId 和 capability | 真实引擎身份不可被参数覆盖，凭据不落盘 |
| P1：连接与读取 | 已有扩展、helper、注册、snapshot / screenshot | Chrome / Edge 实际连接、未共享 tab 不可读、图片真正进入模型 |
| P2：交互与控制 | 已有交互、队列、接管、取消和 unknown 锁 | 竞争、断线、重复提交、暂停恢复和旧引用拒绝 |
| P3：资源 / UI / 历史 / 发布 | 资源、UI、历史、构建脚本已有；商店和平台发布待验收 | 重启能看历史但不恢复授权；生产包、安装升级、签名和退出预算 |
| P4：网页兼容扩展 | 多 tab、iframe/OOPIF、dialog、上传下载已有代码及 smoke 场景 | 每项增加失败 / 恢复验证，补齐文件生命周期与版本能力约束 |
| P5：内嵌适配和引擎扩展 | 尚未实现 | 第二后端公共契约；plan 只读 / 子代理委派分别设计 |

建议按以下增量 PR 顺序推进，无需重写现有链路：

| 优先级 / PR | 具体交付 | 完成标准 |
|---|---|---|
| 已实现 / G1：版本与能力 | 每连接版本和工具能力协商；旧扩展拒绝高级工具及 frame 参数；不兼容提示 | 协议 / 宿主测试及 Chrome、Edge 真实连接 |
| 已实现 / G2：生命周期收口 | HostLink 关闭清 pending、UI 跨实例过滤、宿主故障降级、跨代回执、恢复竞态保护 | 生命周期、迟到响应、重试不重放、模型图片能力回归 |
| 已实现 / G3：文件生命周期 | 上传回收与租约；下载撤权 / 重启清理、最终来源检查 | 文件模块测试和真实浏览器上传、下载、取消、撤权清理 |
| 高 / G4：发布验收 | G1–G3 完成后跑真实引擎与浏览器测试，完成商店身份、三平台安装升级 / 卸载 | 对外承诺的每种浏览器 / 平台有验收记录；开发身份不污染发行版 |
| 中 / G5：性能与诊断 | 大日志归档、主进程同步 I/O 评估、阶段耗时与错误计数、修复指引 | 长会话和多页场景下界面响应、内存、磁盘预算可测量 |
| 后续 / G6：第二后端 | 抽取 BrowserAdapter，接入 EmbeddedAdapter | 共用工具契约与授权测试，现有 BrowserPane 回归通过 |

G1–G3 的代码已落地，G4 的本机构建和功能验证见 16.3，商店与平台发行验收独立执行。G5 是持续运行性能优化，G6 是第二后端扩展。外部浏览器功能交付不以完成 P5 / G6 为前置。

### 16.1 必测场景

| 层次 | 测试内容 |
|---|---|
| 协议 | 非法参数、额外身份字段、超长输入、版本不兼容、原生消息半包/粘包/超长帧/分块乱序 |
| 作用域 | 伪造 session/tab、旧 runtime 消息、跨账号、跨浏览器实例、过期授权、精确 origin 和端口匹配 |
| 工具 | 观察后点击、填表、导航上下文销毁、元素替换、遮挡、禁用、SPA 变化、超时、密码框拒绝 |
| 高级页面 | 同源 / 跨源 / 嵌套 / OOPIF、frame 重定向、祖先来源拒绝、旋转与遮挡、dialog ID 过期、beforeunload、新建页所有权 |
| 文件 | 隐藏文件控件、跨会话 fileId、文件变更 / 删除、复制中撤权、回收与上传并发、下载权限拒绝、危险文件、重定向和 worker 重启 |
| 并发 | 同 tab 串行；两个会话争抢；不同 tab 可并行；停止信号不被队列阻塞 |
| 故障 | 动作前断线、动作后 ACK 丢失、helper/worker/main 崩溃、DevTools detach、tab 被关闭 |
| 去重 | 同 toolCall 同参数仅派发一次；同身份不同参数拒绝；unknown 下新 toolCall 不能再次交互 |
| Runtime | 新会话 ID 返回后登记、浏览器历史查询不激活、恢复重新登记、资源开关先撤权、模式切换失败 |
| 资源 | 宿主 token 轮换使旧 pending config 作废；同名用户 MCP 冲突；专家工具上限不被扩大 |
| 审批 | auto/default/plan/bypass 的真实引擎行为；“总是允许”不会建立或扩大页面授权 |
| 图片/历史 | MCP image 到模型；UI 按 toolCallId 取图；引擎事件 500 截断不破坏详情；产物过期与删除 |
| 打包 | macOS/Windows/Linux 目标架构、签名、helper 路径含空格/中文、应用移动、AppImage 稳定路径、旧注册修复 |
| 退出 | main/Runtime 退出和账号切换立即撤权，遵守现有强杀预算，外部用户 tab 和登录态保留 |

测试网页使用本地 fixture server，包含普通表单、自动保存计数、点击提交计数、SPA、延迟响应、遮挡层、iframe 和弹窗；通过服务端计数确认未知结果和重连场景没有重复提交。不要用真实业务账号、订单或聊天发送做自动化验收。

测试框架沿用已有 Node 测试体系；Adapter 和本地协议以可注入依赖测试。浏览器扩展 E2E 可使用独立测试 profile 和支持加载扩展的测试浏览器，测试环境不承担个人浏览器复用能力的证明，仍需 Chrome/Edge 安装包人工 smoke。

### 16.2 现有测试入口与执行方式

| 入口 | 当前覆盖方向 |
|---|---|
| `apps/browser-extension/test/protocol.test.ts`、`page.test.ts`、`downloads.test.ts` | 参数 / 能力协商、origin、分块、旧 ref、observe、unknown、恢复竞态、文档等待、下载权限 / 归属 / 清理 |
| `apps/browser-native-host/main_test.go` | framing、长度、origin 校验 |
| `apps/desktop/scripts/browser-control.test.mjs` | MCP 身份、会话授权、去重、unknown、产物、删除与日志恢复 |
| `apps/desktop/scripts/browser-uploads.test.mjs` | 文件副本、跨授权拒绝、摘要、过期 / 撤权租约、启动清理、目录重定向拒绝 |
| `apps/desktop/scripts/browser-native-bridge.test.mjs`、`browser-registration.test.mjs` | 真实 helper 进程、连接路由、注册 / 修复、开发身份隔离 |
| `apps/desktop/scripts/browser-agent.test.mjs` | 真实引擎的可信 toolCallId、模型图片和凭据不落盘 |
| `packages/runtime/src/server/host-resources.test.ts`、`browser-host.test.ts`、`host-link.test.ts` | 资源收紧与提交、模式 / 模型、重启、恢复、删除、宿主断开清理与降级 |
| `apps/web/test/browser-state.test.ts` | 旧实例和迟到状态不覆盖当前会话 |
| `scripts/browser-smoke.mjs` → `apps/desktop/scripts/browser-smoke.mjs` | Chrome for Testing + 隔离 profile，连接 / 工具 / UI fixture，含多页、frame、dialog、上传下载场景 |

`apps/desktop/scripts/browser-downloads.test.mjs` 测的是现有 Electron 内嵌浏览器下载，不能作为外部扩展下载模块的完整验证。浏览器 smoke 会给隔离测试扩展预置 downloads 权限，因此真实用户首次授权、拒绝和撤销仍需独立测试。

已有根命令和 CI 已接入 extension/helper 检查。环境准备及最终验收命令：

```sh
pnpm install --frozen-lockfile
pnpm engine
MONKEYAI_REQUIRE_ENGINE=1 pnpm check
pnpm browser:smoke
```

在 Windows shell 中按其语法设置 `MONKEYAI_REQUIRE_ENGINE=1`。测试浏览器路径可通过 `MONKEYAI_TEST_CHROME` 指定，smoke 截图写入 `.cache/browser-tests/`。版本 / 平台验收应保存引擎提交、Desktop / extension / helper 版本、浏览器版本和测试日志，不能只记录“本机通过”。

### 16.3 本轮验证记录

验收环境为 macOS arm64、Node 24.16.0、Electron 44.1.1、Chrome for Testing 152.0.7977.75、Microsoft Edge 148.0.3967.70。所有浏览器测试使用临时独立 profile 和本地 fixture，不修改个人浏览器 profile。

- `MONKEYAI_REQUIRE_ENGINE=1 MONKEYAI_REQUIRE_BROWSER=1 pnpm check`：通过类型、层次、lint、791 项 Node 测试及 Go helper 测试；Node 测试 0 失败、0 跳过，真实引擎与 helper 已执行。
- `pnpm browser:smoke` 与指定 Edge 可执行文件的同一命令：逐个成功执行全部 22 个工具，验证共享、Cookie 登录态、frame/OOPIF、dialog、新建页、文件、取消、去重、接管和控制界面。
- `pnpm --filter @monkeyai/desktop smoke:resources`：真实 Electron utilityProcess、构建后的 Runtime 与固定 Go 引擎通信通过。
- `pnpm package --mac --arm64 --dir`：本地目录构建，核对 Web 资源、扩展/helper 身份及 8 项 Electron fuses。产物为 `apps/desktop/dist/mac-arm64/MonkeyAI.app`，不等于已经完成商店分发或公证发布。
- helper 已交叉编译 macOS x64、Windows x64、Linux x64；注册 / 卸载路径由平台参数测试覆盖。Windows / Linux 的真实安装、签名和升级需要在对应发行环境验收。

本轮 Chrome 截图位于 `.cache/browser-tests/2d5bc573/`，Edge 截图位于 `.cache/browser-tests/62dd48fa/`；控制界面截图已检查。两个真实浏览器均验证了停止本机连接的界面状态，撤权后取消下载与删除上传副本，以及键盘 / 填写焦点的来源和密码控件限制。浏览器测试额外保存失败页面的结构与截图，方便定位后续回归。

全量回归还修复了 Runtime 状态通知持有可变任务数组的问题：发送时固定快照，使历史通知与自身 eventSeq 对应，不会被后续任务更新改写。后台任务测试按对应任务停止事件等待通知续跑结束，并保留旧通知不变的断言。

最新测试输出和截图以实际运行生成的记录为准；新增代码后重新运行受影响检查，不把前一轮通过的结果当成后一轮实现的证据。

## 17. 外部规范与实现前复核

- [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)：helper 启动、注册、allowed_origins、消息帧和体积限制。
- [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)：可用 CDP 域、attach/detach、flat sessions 和限制。
- [MV3 service worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：Native Messaging/debugger 对 worker 生命周期的影响。
- [Chrome 默认 profile 远程调试变更](https://developer.chrome.com/blog/remote-debugging-port)：Chrome 136 起的调试参数限制。
- [Microsoft Edge Native Messaging](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging)：Edge 对应的部署和注册要求。
- [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports)：与当前引擎协商版本对应的传输约定。

以上是实现所依赖的官方规范入口，本次修订以本地源码为依据，未重新在线核对文档。发布前复核 Chrome / Edge 对应版本、扩展商店权限要求、SDK 协商版本及各平台安装更新行为；任何平台支持范围以实际验收记录为准。
