# MonkeyAI 桌面 Agent 架构

> 本文是边界与契约的权威定义。新功能先在这里找"该放哪"；要打破不变量先改本文再改代码。

远程设计当前实现：执行端持有画布、媒体和可编辑 PPTX；控制端承载界面、草稿、下载及浏览器媒体编码。读取、通知和持久写入复用 MCP。写入持久受理后立即返回操作记录，结果沿原编号查询。上传复用现有槽位，按用途保留原大小预算。

2026-11-16 已完成本仓传输收敛，不要求正式中转新增接口、上传头或发现标志。A 与 B 均须升级；自动验证与真实部署验收边界见[远程设计方案](REMOTE-DESIGN-PLAN.md)。

## 0. 定位与不变量

MonkeyAI 桌面端 = 一个常驻本机的 **Agent 运行时** + 一个 **Electron 宿主** + 若干 **客户端**（主窗口、托盘面板、CLI，以后是 Web 和手机）。
运行时是产品本身，宿主和客户端都是可替换的。

六条不变量，任何功能不能破：

1. 运行时可以在没有壳的情况下用 CLI 完整运行。做不到就是逻辑漏进壳了。
2. 每个副作用都经过策略引擎，并落进事件日志。
3. 会话与执行状态由执行设备保存；客户端可保存界面偏好、缓存和未确认操作的恢复依据。
4. 配置在服务端算一次、在运行时热应用一次，客户端不做合并。
5. 密钥不进 renderer，不进模型上下文。
6. 宿主能力只经 MCP 暴露，运行时不 import 任何 Electron 模块。

这六条在当前代码里的状态。【现状】指已实现并有测试覆盖，【目标】指尚未实现的设计：

| 不变量 | 状态 | 说明 |
|---|---|---|
| 1 | 现状 | 已有独立设备码登录与 serve；Linux 单文件安装记录 systemd/manual，有 systemd 时托管启动，否则用 run 前台启动，通过 ACP 执行会话。模型与资源仍依赖服务端；发布及验收状态见独立安装方案 |
| 2 | 目标 | 策略在引擎 OhMyAgent 的 permission 模块里；运行时只转发审批并把原始 RPC 记入事件日志，没有组织策略输入，也没有独立的决策事件 |
| 3 | 现状 | 会话由 runtime 保存；偏好经 IPC 落盘，客户端另以 IndexedDB 保存未确认操作和上传恢复记录 |
| 4 | 现状 | 生效配置由服务端计算，运行时按 ETag 轮询并热应用 |
| 5 | 现状 | 数据密钥、OAuth token 与网关密钥不进 renderer，也不进引擎环境；token 从登录起就只在运行时手里，main 不经手；本机 MCP 的 headers 和 env 只回传键名，编辑时留空表示保留已保存的值 |
| 6 | 现状 | 运行时是 Go 子进程，与 Electron 只有 stdin 的一行 init 和 stdout 的一行 ready；宿主能力（外部浏览器、HTML 渲染）由 main 以能力进程身份注册、经 MCP 暴露，设计能力是独立进程 `apps/design-provider`；`scripts/check-layers.mjs` 在 CI 里守着 TS 包的依赖方向 |

本文其余各节凡与代码不符的地方都标了【目标】，未标注的按现状描述；差异汇总见第 12 节。

## 1. 系统全景

### 多设备客户端的职责（2026-10-17 确认）

应用按账号组织，设备工作台按执行设备组织。侧栏选择其他设备默认在独立窗口打开，已有独立窗口则直接聚焦。宿主仍支持同窗口显示。Desktop 已接入隔离工作台页面，真实双机业务验收仍待完成。

| 业务 | 权威保存方 | 客户端请求归属 |
| --- | --- | --- |
| 模型与资源定义、连接器授权及凭据、分享、积分 | MonkeyCode 服务端 | 当前账号；Desktop 可复用本机 runtime 的认证代理，不随所选执行设备改变 |
| 会话、队列、审批、执行配置、资源准备状态 | 目标 runtime | 固定设备工作台；资源目录缓存不成为账号资源的权威副本 |
| 工作区、产物、终端进程 | 执行设备及对应能力提供方 | 使用目标设备的路径与业务协议 |
| 文件选择、截图、窗口、主题、下载保存与预览缓存 | 操作客户端 | 本机宿主；文件按用途提交到服务端或执行设备 |

应用级资源管理与设备执行配置分别展示。编辑资源使用已有服务端接口；选择模型、资源和连接器凭据修改目标会话。资源保存成功后，各执行设备按同步机制获取并报告应用状态。

切换工作台不取消已受理任务。每次请求、原生操作及恢复记录固定原账号和设备；界面切换不改变它们的目的地。主进程仍校验请求来源与可信目标，不能只接受 renderer 自报的地址或设备。

当前工作树已将终端入口接到执行端 runtime，客户端负责输入和显示。Desktop 的旧 node-pty 代码与打包依赖已删除；Windows、Win7 和最终安装包尚未验收。Desktop 托管与独立运行使用相同业务协议，区别在启动、凭据来源和监督方式。

终端迁移按[远程终端技术方案](REMOTE-TERMINAL-PLAN.md)实施：本机与远程共用 runtime 终端服务，分别适配 Unix PTY、ConPTY 和 Win7 的 WinPTY。runtime 持续维护内存终端状态并回答协议查询，客户端只显示并提交用户输入。ACP 承载生命周期及活动终端查询，数据通道的独立 WebSocket 承载输入输出。客户端只读取目标 runtime 汇总的能力和解析配置；Win7 作为控制端不要求本机 ConPTY。创建与会话删除共用准入状态，重连使用有界候选名额；实现证据及发布前缺口见方案第 13 节。

```mermaid
flowchart TB
    Account["MonkeyCode：账号资源与设备目录"]
    Relay["MonkeyCode：连接授权与中转"]
    subgraph Mac["Mac 安装"]
      MacUI["Desktop 应用页面与设备工作台"]
      MacRun["Mac runtime 与工作区"]
      MacUI -->|本机执行| MacRun
    end
    subgraph Win["Windows 安装"]
      WinUI["Desktop 应用页面与设备工作台"]
      WinRun["Windows runtime 与工作区"]
      WinUI -->|本机执行| WinRun
    end
    Mobile["mobile/ 手机控制端（React Native）"]
    Headless["系统服务启动的 runtime（后续）"]
    MacUI -->|账号业务| Account
    WinUI -->|账号业务| Account
    Mobile -->|账号业务| Account
    MacUI -->|远程工作台| Relay
    WinUI -->|远程工作台| Relay
    Mobile -->|远程会话| Relay
    MacRun <-->|执行端主动连接| Relay
    WinRun <-->|执行端主动连接| Relay
    Headless <-->|执行端主动连接| Relay
```

图中为业务关系。Desktop 账号业务复用本机 runtime 代理；会话连接仍由工作台直接建立。工作台用独立页面和存储分区隔离，主进程只登记自己创建的应用页面，预览网页不获得宿主权限。


```
┌──────────────── 团队控制面（管理端是它的前台）────────────────┐
│ 身份（OIDC 联邦）  组织资源（模型/MCP/技能/规则/专家/知识库/分组）   │
│ 生效配置计算 + Config API（ETag，客户端轮询）                        │
│ LLM 网关（三协议透传、运行时 token、用量采集）                      │
│ MCP Hub（streamable HTTP、三种授权模式、按次积分）                  │
│ 知识库 RAG（pgvector）  积分与额度  任务历史与审计                  │
└──────┬─────────────────────┬─────────────────────┬──────────────┘
       │ OpenAPI（轮询）       │ HTTPS                │ MCP streamable HTTP
┌──────▼─────────────────────▼─────────────────────▼──────────────┐
│ 桌面                                                              │
│  Electron 宿主 ── Agent 运行时（Go 子进程，本机 HTTP 面）── 客户端    │
└──────────────────────────────────────────────────────────────────┘
       以后：Web / 手机经中继连到用户的运行时；或运行时以容器宿主跑在服务端
```

三个边界各用一种协议，不混用：

| 边界 | 协议 | 说明 |
|---|---|---|
| 客户端 ↔ 运行时 | ACP（JSON-RPC） | 运行时是 Go 的 JSON-RPC 实现，客户端用官方 TS SDK；renderer、Web、main 都经运行时本机 HTTP 面的 WebSocket `/acp`（连接 token 作子协议，检查 Origin），main 的那条以能力进程身份注册宿主能力；运行时支持多客户端 |
| 运行时 ↔ 能力 | MCP | 团队 Hub、本地 server、宿主与设计能力一视同仁；宿主与设计能力经能力协议注册清单，运行时在 `/cap/<server>/mcp` 代理它们的 MCP（[运行时架构](RUNTIME-ARCHITECTURE.md) 第 4 节） |
| 运行时 ↔ 控制面 | OpenAPI，配置按 ETag 轮询 | 类型从 schema 生成，不手写 |

## 2. 桌面进程模型

```
┌─ main（宿主，只做宿主的事）────────────────────────────────────────────┐
│ 窗口 / 托盘 / 快捷键 / 深链 / 单实例 / 更新器                              │
│ RuntimeSupervisor：拉起、守护、退避重启 Go 运行时；把它本机 HTTP 面的地址与   │
│   连接 token 交给 renderer（runtime:endpoint）                             │
│ 自己也是一个 ACP 客户端（能力进程）：注册浏览器与渲染能力，收会话删除广播      │
│ 账号与数据密钥：accounts.json、auth.json（safeStorage）；登录登出交给运行时子命令 │
│ BrowserService：外部 Chrome / Edge 经扩展与 Native Messaging               │
│ IPC：main/ipc.ts 的 sender 与参数校验，对 renderer 的唯一出口               │
└──────┬────────────────────────┬──────────────────────────┬────────────┘
       │ 宿主 IPC                │ WebSocket /acp（能力进程） │ stdin init → stdout ready
┌──────▼──────────┐   ┌─────────▼──────────────┐   ┌──────▼───────────────┐
│ renderer        │   │ monkeyai-runtime serve  │   │ design-provider      │
│ React，无 Node  │══▶│ Go 子进程，本机 HTTP 面： │◀──│ 独立 TS 进程，设计     │
│ ACP client，经  │   │ /acp /files /cap /health │   │ 能力（画布、媒体，MCP）│
│ WebSocket 直连  │   │ 拉起 OhMyAgent 引擎      │   └──────────────────────┘
└─────────────────┘   └────────────────────────┘
```

renderer 自己是 ACP client：经 `runtime:endpoint` IPC 拿到运行时本机 HTTP 面的地址与连接 token，用 WebSocket 直连 `/acp`；Web 版走同一条路，协议不变。
main 不在会话数据路径上。它另开一条 ACP 连接，以能力进程身份注册浏览器与渲染能力、收 `_monkeyai/session/deleted` 广播、发退出登录与重读凭据这两个宿主请求；与运行时的启动握手只有 stdin 的一行 init（参数、数据密钥、连接 token）和 stdout 的一行 ready（端口），停止时关 stdin。【目标】托盘状态、系统通知、窗口不在时接住审批请求也走这条连接；现状系统通知由 renderer 经 IPC 请求 main 弹出。
运行时支持多客户端：会话更新发给所有打开过该会话的在线连接；审批与提问发给该会话最近活跃的连接，没有在线客户端时排队等待，客户端重连并打开会话后重新投递。
内嵌 BrowserController + CDP、Zod 校验的 IPC Router 仍是【目标】。外部 Chrome / Edge 已有 `BrowserService`，经扩展与 Native Messaging 操作共享标签页，以能力 `browser` 注册给运行时；HTML 渲染能力同样由 main 注册；设计能力是独立进程 `apps/design-provider`；Linux 使用随包 Node，其他平台使用 utilityProcess。内嵌 WebContentsView 仍由用户手动操作。进程边界、能力协议与身份的细节见 [运行时架构](RUNTIME-ARCHITECTURE.md)。

各边界的故障契约、统一能力模型、监督与恢复策略、发布安全见 [可靠性架构](RELIABILITY.md)。

## 3. 运行时内部

运行时分两层：真正的 agent 是 Go 写的 OhMyAgent（`vendor/ohmyagent` 子模块，编译成内置二进制），运行时内核 `monkeyai-runtime`（`apps/runtime`，同样是 Go）以 NDJSON JSON-RPC 驱动它，自己只做会话代理、资源同步与身份。移植前的 TS 内核已删除，契约套件与能力进程的集成测试都对 Go 内核跑。

引擎内（OhMyAgent，运行时不复刻）：

| 模块 | 职责 |
|---|---|
| Loop | 装配上下文 → 模型流式调用 → 工具调度 → 压缩 → 中断/恢复 |
| Permission | 模式（default / plan / auto / bypassPermissions）、按工具名的 allow/ask/deny 规则、危险命令与越界写入等内置保护；"总是允许"的记忆 |
| Tools | 内置 fs / shell / search；MCP 客户端接团队 Hub 与本地 server |
| Context | 分层 system prompt、技能渐进加载、专家包、规则 |
| Provider | anthropic / openai-chat / openai-responses 三种协议、团队网关、Prompt 签名、用量 |

运行时内（`apps/runtime/internal`）：

| 模块 | 职责 | 关键规则 |
|---|---|---|
| Session（`store`、`session`） | 原始引擎消息 → 展示投影 → 恢复；三文件存储与倒读分页；待发送列表 | 原始消息不改写；本机配置由 meta 保存；磁盘字节与 TS 内核一致（契约金样） |
| Clients（`session`） | 在线连接表、每个会话的 watchers、审批与提问的待投递队列 | 断线不丢审批，重连后重投 |
| Engine client（`engine`） | 拉起引擎、按方法分级超时、就绪超时 kill、关停预算 | 引擎假死不能拖住宿主的强杀时限；自己的凭据环境变量不进引擎 |
| HTTP 面（`httpserver`、`jsonrpc`） | `/acp` WebSocket、`/files` 签名地址、`/cap` 能力代理、`/health`；连接 token 与 Origin 检查 | 出口把 nil 切片补成 `[]`，发给客户端的 JSON 与 TS 内核同形 |
| Capabilities（`capability`、`session`） | 能力注册表、清单校验、会话生命周期编排、能力专家包 | 见 [运行时架构](RUNTIME-ARCHITECTURE.md) 第 4 节 |
| Config / Sync（`sync`、`controlplane`、`models`） | 服务端资源目录、内存 ETag 缓存、技能包下载校验、资源包物化、热应用 | 用户选择只是一组 ID |
| Identity（`identity`） | `login` 子命令的授权码流程与落盘；`serve` 的续期、401 后换 token、撤销；数据密钥经 stdin 取得 | token 与密钥不进引擎环境，不进任何 JSON，不进日志；凭据文件用数据密钥封装并记着服务器与用户 |

【目标】Scheduler（定时与后台任务）、组织策略作为数据下发给引擎的 Permission 模块、独立的决策事件。

### 3.1 事件模型

当前会话摘要 = `{id, cwd, title?, model?, thinking?, mode, status, createdAt, updatedAt, context?, lastError?, plan?}`，其中 model 引用服务端模型资源 ID；thinking 保存该会话的开关与 effort。新建页和会话输入区提供选择，不使用按模型共享的思考偏好。
状态：`created → running → idle | interrupted | error`。子会话树和跨工作区策略字段仍是后续设计。

每个 `runtime/sessions/<id>/` 保存三个文件：`events.jsonl` 保留原始引擎 JSON-RPC 消息，只在外层附加顺序、时间和收发方向；`replay.jsonl` 直接从原始消息生成有序 `parts`，保留正文、思考和工具的交替顺序；`meta.json` 保存会话身份、本机配置、派生状态和检查点。运行时与恢复过程共用同一个 reducer。ACP 只在对客户端输出时生成，元信息修改、内部状态与历史回读不写回原始日志。

运行时只保留元信息和当前轮次，已完成消息通过文件位置游标分页读取，游标是 replay 的记录边界，可以往前也可以往后读。UI 把读到的页累积成一段连续区间（最多八页，超出从另一端整页丢弃），区间到最新时通过 `eventSeq` 衔接实时增量。重启后重做未提交事件、将未完成轮次标为中断。执行上下文仍由 OhMyAgent 的独立历史恢复，详见 [本地存储](LOCAL-STORAGE.md#会话日志恢复与长会话)。

### 3.2 ACP 扩展方法（`_monkeyai/` 前缀）

完整方法表与参数校验在 `packages/protocol/src/methods.ts`；Go 内核的方法表由 `scripts/gen-go-methods.mjs` 从导出的 `packages/contract/generated/methods.json` 生成，`pnpm test:runtime-go` 核对两者一致；本节只列族别。

| 方向 | 方法族 | 用途 |
|---|---|---|
| client → runtime | `session/new` `session/load` `session/prompt` `session/cancel` `session/list` `session/delete` `session/set_mode`（标准） | 会话生命周期与权限模式 |
| client → runtime | `_monkeyai/sessions/delete` | 批量删除：去重、上限 200，运行时按并发上限逐个收尾并汇报成功与失败清单；不存在的会话按已删除处理。`deleteWorkspace` 为真时连普通对话的 `workspaces/chat-*` 工作区一起删，默认保留；单删用 `session/delete` 的 `_meta.deleteWorkspace` 表达同一个开关 |
| client → runtime | `_monkeyai/session/messages` `_monkeyai/session/outline` `_monkeyai/session/tool_output` | 按记录边界游标向前或向后读一页；整会话的用户轮次与定位游标；工具输出超过 `TOOL_OUTPUT_PREVIEW_CHARS` 时按需读全文 |
| client → runtime | `_monkeyai/session/task` | 会话的后台命令：get 读引擎里的实时输出，cancel 停止；子代理用标准 `session/cancel` 停止 |
| client → runtime | `_monkeyai/billing/account` `_monkeyai/billing/entries` | 当前账号的积分概览与分页消费记录；经 runtime 的 AgentApi 使用 OAuth 查询，金额保持十进制字符串，计费查询不启动引擎 |
| client → runtime | `_monkeyai/feedback/submit` | 用户反馈：分类、正文、评分和最多 3 张截图（dataUrl）。runtime 按服务端同样的上限校验后解成字节，补上宿主给的客户端版本与平台，以 multipart 经 OAuth 提交 `/api/v1/feedback`；返回 `{data, error}` |
| client → runtime | `_monkeyai/session/*`（rename、flags、model、thinking、compact、resources、skills、files、question） | 会话内的标题、置顶与归档、模型、思考深度、手动压缩上下文、资源选择、技能补全、文件预览与提问回答 |
| client → runtime | `_monkeyai/config/*` `_monkeyai/resources/*` `_monkeyai/preferences/*` `_monkeyai/projects/*`（list、create、update、move） `_monkeyai/workspace/*` `_monkeyai/runtime/*` `_monkeyai/users/search` `_monkeyai/groups/search` | 配置视图、资源目录与编辑、默认值、项目（顺序就是 projects.json 的数组顺序）、工作区文件与 Git、引擎重启与状态、共享用户与分组搜索 |
| runtime → client | `session/update`（标准）`_monkeyai/session/state` `_monkeyai/session/request_cancelled` | 内容增量与轮次状态，携带事件序号用于快照衔接 |
| runtime → client | `_monkeyai/session/tool_progress` `_monkeyai/session/tool_summary` | 引擎的工具摘要。进度快照按 sequence 原地替换、轮次结束清除，不持久化；批次小结随工具记录落盘，实时补挂到已发出的工具卡。两者都受 `_monkeyai/config/display/set` 的 `tool_summaries` 开关控制 |
| runtime → client | `_monkeyai/session/deleted` | 会话已从本机删除；单删与批删都逐个广播给所有在线客户端，宿主经自己的能力连接收到后释放该会话的浏览器、终端与预览 |
| runtime → client | `session/request_permission`（标准）`_monkeyai/session/question` | 审批与提问；无在线客户端时排队 |
| runtime → client | `_monkeyai/config/changed` `_monkeyai/session/resources/changed` | 配置与资源状态变化 |
| runtime → client | `_monkeyai/auth/changed` | 账号或凭据已切换：按旧身份派生的缓存作废；设计能力进程据此丢掉上一个账号的 respub token、config 与目录快照，下一次取源用新身份重新签发 |

宿主凭据（access token、网关密钥）不走 ACP：由运行时自己的 `login` 子命令写进凭据文件、`serve` 保管；main 只经能力连接发 `_monkeyai/auth/logout` 与 `_monkeyai/auth/credentials`（重新登录后让它重读文件）。【目标】`_monkeyai/schedule/*` 定时任务。

积分的权威在服务端。`BillingClient` 只查询 `/api/v1/billing/account`、`/api/v1/billing/entries` 与设置中的计费开关、方式，按当前 runtime 身份工作，不接受调用方指定用户或服务器。账户短缓存与计费设置 ETag 独立于资源配置同步，关停时终止请求。ACP 返回 `{data, error}`，只公开校验后的字段和明确的错误类别；renderer 不接触凭据、不自行计算扣费、不按缓存余额拦截会话。详见 [积分接入方案](CREDITS-INTEGRATION-PLAN.md)。

用户反馈同样走 runtime：`FeedbackClient` 以当前身份提交 `/api/v1/feedback`，客户端版本与平台由宿主在 init 行里给定（未打包为 `dev`），调用方不能指定。图片以 dataUrl 跨 ACP，协议层与 runtime 都按服务端的上限（4 类分类、正文 5000 字、评分 1–5、3 张图、单张 5 MiB、合计 15 MiB）先行拦截；幂等键由 renderer 生成，同一份内容的重试沿用同一个键，内容一变就换新。错误只映射为 `unsupported`（旧服务端没有接口）、`unauthorized`、`invalid`、`conflict`、`unavailable`、`invalid_response` 六类，不透传服务端正文。入口在侧栏底部与设计画布的帮助菜单。入口只是"请求打开"：草稿里还没有截图时，弹窗组件先经主进程 `webContents.capturePage()` 抓一张发起请求窗口的当前画面（PNG 超过单张上限时改 JPEG），挂到草稿上再真正弹出；已有截图的草稿是接着写，不再抓。草稿放在 store 里，关闭不丢，提交成功或用户清空才清。

专家选择在 `session/new` 的 `_meta.profile` 中传。runtime 把资源目录、本机选择和 Connector 实例组合为 OhMyAgent 的统一 `resource_config`，创建和恢复会话均显式下发。专家使用 schema_version 1 的资源包；空工具白名单沿用新版的宿主工具继承语义。

资源保存使用 `session/resources/update`，可在任务运行中执行。MCP、技能、候选专家和宿主工具共用一套配置与状态通知；模型切换仍为独立接口。设置页通过 `_monkeyai/resources/preferences/change` 原子更新一项设备默认值，旧客户端可用 `_monkeyai/resources/preferences/set` 整份替换；新建会话复制一份自己的资源选择，随后通过 `_monkeyai/session/resources/set` 按字段修改，只更新目标会话。资源选择保存在会话 meta，关闭、恢复与默认值变化均不会覆盖它。资源删除、连接参数和授权变化仍按实际可用范围同步，每个会话使用自己的开关。`resource_config` 的完整字段表、磁盘布局、下发时机与通知链路见 [RESOURCE-CONFIG.md](RESOURCE-CONFIG.md)。

输入框底栏通过“更多操作”打开两级操作菜单：主菜单提供添加附件、规则、专家、技能和工具，子菜单中分别选择具体项目。技能多选，工具按连接归组，专家单选角色。新建前的技能/工具改动通过 `session/new._meta.resourceChanges` 在首次调用前应用；会话内的选择只修改目标会话。专家身份独立于技能/工具开关，更换角色明确新建对话。

技能命令补全在前端本地计算：新对话用草稿偏好，已有会话用运行时推送的会话资源状态（专家与启用偏好），两者共用同一条规则配合技能库得出命令名和描述，不向运行时或引擎查询。发送的 `/技能名 任务描述` 由引擎确定性展开，应用仍保留原始用户输入。当前后端不提供目录命令元数据；新对话 composer 明确勾选技能时通过内部 prepare 请求准备包，再从已校验包解析命令名和可调用性。五类目录按后端分页契约逐页读取，完整校验后一次发布；刷新不下载技能包。已有对话选择完成准备后，仅更新该会话的引擎资源。设置页按团队/我的/他人分享三个 Tab 分类，单列表格触底分批加载，右侧开关列设置新对话默认启用，工具栏可只查看默认技能；仅团队支持标签筛选，包进度独立增量通知。模型与调用密钥就绪不等待技能目录或下载。

打开 AI 资源设置时，客户端按当前账号读取 `GET /api/v1/settings/member_resource_policy`。六类资源分别返回 `write` 和 `share`，取值为 `allow`、`approval` 或 `deny`。写入策略约束创建和修改个人资源定义。共享策略约束新增接收者和扩大权限。已有授权可以撤销或降权。移动端的个人模型和规则使用同一策略。策略原端点直接返回 404/405 时沿用提交回执。其他读取失败会提示重试，当前页面保留上次成功读取的限制。账号切换时丢弃旧策略。

专家 ZIP 含技能或规则时，预览按已知策略核对禁止新建的依赖。提交时 runtime 再读取当前策略。受限依赖必须匹配个人目录里的同名、同内容资源。依赖缺失或策略查询故障时，在首笔写入前停止。策略接口直接返回 404/405 的旧服务端继续使用写入回执。

成员提交个人模型、知识库、规则、技能、专家或连接器后，客户端按服务端回执显示状态。创建或修改返回 202 时，表单显示审核单号。正式目录继续使用已发布的版本。分享按接收者区分生效、待审核、策略禁止和等待首次发布。知识库权限表单仅在授权变更时提交。保存会替换该库待审的分享申请，并返回逐项撤销或授权结果。旧服务端的 204 表示整批生效。旧 runtime 丢失逐项结果时，客户端回读有效授权，其余对象显示尚未确认。 六类原始目录也会返回作者的审核状态。首版占位行标记 `has_effective_content: false`。执行目录按原始行数完成分页后过滤占位行，保留修订前的正式内容。作者管理列表通过 `GET /api/v1/resources/mine` 获取草稿与审核状态。执行目录未同步时，作者仍可查看已发布条目的只读摘要。分享弹窗通过 `GET /api/v1/resources/shares` 同时读取生效授权、逐接收人待审对象和历史申请。新版使用 `pending_shares` 区分待审与等待首次发布；缺少该字段时回读审核明细。手机设置通过 `GET /api/v1/approvals` 分页查看六类资源的审核记录。

作者编辑时从详情的 `draft` 回填。首版没有 ETag，桌面运行时先核对原审核单，再更新原资源；已有正式版本的资源沿用该类型的并发校验。模型按审核单重读详情。手机按审核单打开草稿，仅提交修改字段。编辑器省略未替换的脱敏地址与凭据。 编辑页从同一详情展示审核意见和单号。分享历史保留整单结论，并按对象显示撤回、等待发布与知识库直接授权。

个人模型、规则、技能、连接器与专家共用共享弹窗，支持搜索用户或真实分组，跨类型选择合计最多 100 个对象。资源共享与知识库权限弹窗通过 `GET /api/v1/groups` 读取完整分组列表。HTTP 请求省略 `q` 和 `limit`，客户端按 `parent_id` 组树。客户端向 runtime 的 ACP 列表请求携带 `limit: 100`，以便旧 runtime 返回其支持的最大数量。共享弹窗将虚拟根组置顶，勾选根组即共享给全部成员。同级按名称排序，父组不在结果里的分组作为顶层，上级已共享的下级标「已随上级共享」仍可单独勾选；输入关键词再走搜索，结果平铺。列表响应里根组或顶层分组的 `parent_id` 可能为 null，运行时保留根组给客户端画树、缺父组留空。旧服务端对缺少 `q` 的请求回 400，运行时转成 `group_list_unsupported` 原因码，弹窗退回关键词搜索并提示，不当作错误。向 `POST / DELETE /api/v1/resources/shares` 传递独立的 `user_ids`、`group_ids`；不展开成员。`_monkeyai/resources/recipients` 返回 `{ users, groups }`，依据详情中的 `grants`（模型为 `authorization`）还原直接授权，`shared_groups` 提供名称与父组摘要并贯穿目录同步。父组授权覆盖后代组，成员变动由服务端动态判定；撤销一条授权不影响其他用户或分组授权。共享给虚拟根组即对全部成员授权：服务端存为 all_users，并在 `shared_groups` 里以根组（团队名、无父组）回显，撤销同样按根组 ID；接收方不能转共享。


后台标为必选的规则在运行时恒定选中，不能通过会话开关关闭；其余规则使用会话 `resourcePreferences.enabled[rule/…]` 保存，普通规则默认关闭，没有显式选择时仅启用当前专家引用的规则，设置页的开关改的是新会话的默认。规则正文集中同步到账号引擎目录的 `rules/team/`、`rules/user/`，不随会话复制或删除。创建、恢复和资源更新通过原生 `resource_config.rules` 传入文件路径、正文摘要版本与开关。引擎接受更新前读取规则，每次模型请求动态生成系统提示；不通过消息附件注入，不生成规则上下文缓存。加载失败进入资源状态，所选规则未就绪时阻止新消息。引擎采用上游新版实现，客户端不添加旧版兼容通路。

客户端以 `_monkeyai/session/resources` 补查状态，并接收 `_monkeyai/session/resources/changed`。安全的专家摘要包含当前角色名称、说明及其自带技能，避免用候选目录猜测当前身份。资源通知独立于对话事件日志；当前专家与已开始的 Workflow 继续使用其激活快照。

### 置顶与归档

会话的 `pinned` 与 `archivedAt` 是本机 meta 字段，经 `_monkeyai/session/flags` 修改，只改给出的字段，归档同时取消置顶；取消时去掉键而不是留 false/null，状态通知里用 `pinned: false` / `archivedAt: null` 表示取消。`session/list` 在 `_meta` 里只在为真时带这两个字段，列表置顶优先、其余按最近活动，归档的不过滤，由客户端分区。归档的会话收到新输入（普通发送或立即发送）时运行时自动取消归档并广播。

### 跨端已读

会话的 `readAt` 是唯一跨端共享的「看过」事实：客户端**由用户自己**把正文拉到底（程序自动贴底不算）、这一轮已经结束（idle／interrupted／error）、并在底部停留约 500ms 后，用 `_monkeyai/session/flags` 的 `read: true` 上报；只是打开页面、停在历史中间或任务仍在运行都不算，时刻由运行时用服务端时间盖章并持久化在 meta 里，随 `session/list` 的 `_meta` 与 `_monkeyai/session/state` 摘要广播给其它连接。规则：只向前推进（重复、乱序上报幂等，不早于已有值）；不推进 `updatedAt`，因此查看不会把任务顶到列表最前；已覆盖最新一轮时不重写也不重复广播。客户端用它抑制未读提示——别的端看过了，本端就不再标。这仍然符合「客户端无持久状态」：已读是会话 meta 的一部分，由运行时持有，客户端只上报事实。

### 待回答的交互（等你确认）

审批与提问有两种可见性。**要作答的端**必须成为会话观察者：运行时的投递目标只取 `Registry.Controllers`（watcher ∩ 在线 ∩ 有控制权限），客户端用 `session/load` 或列表页的 `_monkeyai/session/subscribe` 登记；后者只 Watch 并补发已挂着的待决请求，不走 `ensureActive`，因此不会把一条只是在跑的任务重新拉进引擎。断开连接不视为拒绝：`ApprovalQueue.Retarget` 释放旧投递、重新 watch 时由 `Deliver` 换一个新的 `deliveryId` 补发，`interactionVersion` 保持不变。

**没打开过会话的端**靠摘要里的 `pendingInteraction`（`permission`／`question`／null）识别：`session/list` 的 `_meta` 与 `_monkeyai/session/state` 广播都带它，由 `ApprovalQueue.PendingKind` 汇总（审批优先于提问），待决增删后重新广播。摘要只给种类不给正文——它广播给所有端，审批正文仍按投递引用单独读。因此列表页的「等你确认」由两个来源取并集：本地的实时集合（打开过这条会话）与摘要字段（冷启动、从没打开过）。

客户端必须应答每一条服务端请求，否则那一轮会在引擎里永远等待；但「有没有界面接手」不等于「用户拒绝」。手机端在没有订阅者时把请求压进缓冲区（上限 16，超出取消最老的），订阅者一出现整份补派；断线或换账号时清空，不替用户作答。

### 上下文压缩

引擎在每轮前自动压缩超过水位的上下文，也接受手动的 `session/compact`。客户端经 `_monkeyai/session/compact` 触发手动压缩：会话运行中或有未完成轮次时拒绝（`session_running`），压缩期间新输入排在配置操作之后；引擎低于压缩目标时不改历史，结果以 `skipped` 返回。请求记入会话原始日志。引擎的 `compaction` 事件（手动、自动、溢出触发、本地截断回退）投影为消息里的 `compaction` 块，实时以 ACP `compaction_update` 下发并把规模放在更新的 `_meta` 里：轮次中的自动压缩留在当前回复里，空闲时的手动压缩自成一条记录；微压缩（只替换旧工具输出）不展示。压缩后的用量经 `usage` 事件与请求结果回写会话 meta。

知识库在产品上是独立资源。会话草稿和已建会话通过 `knowledge_selection` 保存所选库 ID；列表来自当前账号权限目录，连接器菜单不重复展示内置知识库。旧连接器总开关不会启用全部知识库。执行端从服务端工具目录发现 kb_id/kb_ids 范围规则，检查所选库后代理到既有 MCP 入口；服务端继续校验权限与资源归属。本地为列表、标签、创建库及图片上传保留独立规则；列表和标签经同一 gateway 的 kb_get 聚合所选库，图片上传将 source_path 解析为会话工作区内的文件并在执行端编码；工具执行统一使用 GatewayKey，OAuth 查询只供选库预检；扩展条件见 [代理与范围约定](KNOWLEDGE-MCP-PROXY.md)，凭据撤销规则见 [运行时架构](RUNTIME-ARCHITECTURE.md) 第 7 节。

### 子代理与后台任务

子代理是会话。引擎把每个 Agent 调用跑成独立的 loop，事件带自己的 `session_id` 和 `parent_session_id`、`parent_tool_call_id`、`parent_name`、`parent_agent_type`、`parent_description`。运行时收到带 `parent_session_id` 的第一条事件时，用引擎给的子会话 id 建一条会话记录（`SessionInfo.parent` 指向父会话和发起它的工具调用，`agent` 记类型、名字、描述），之后子代理的事件走和普通会话一样的原始日志与投影，前台和后台的 Agent 调用同一条路径。引擎不持久化子会话、不对它开放 `session/*` 请求：子会话只读，重启后只能看记录；`session/cancel` 对子会话转成引擎的 `subagent/cancel`（前台子代理随父会话一起取消），删除父会话级联删除子会话，`session/list` 的 `_meta` 带 `parent` 与 `agent`，侧栏由客户端过滤。新子会话经 `_monkeyai/session/state` 广播身份和工作目录宣告给所有客户端，之后的状态只发给打开了它的客户端。子会话的记录只来自引擎转发的事件，运行时不补造：多个子代理并发时引擎只给一个转发完整事件流，其余是 atomic 转发（由引擎决定转发哪些完整事件）。重建投影时子会话按一整轮累积（它没有自己的 `turn/stopped`），终态以 meta 为准。

父会话 meta 里的 `tasks` 是它发起的后台工作：Agent 调用在 `tool_call` 时登记为子代理任务（结果或任务通知收尾，子会话建立后记下 `sessionId`），`run_in_background` 的命令在 `tool_result` 给出 `{status:"running",task_id}` 时登记为进程任务；引擎的 `task_notification` 按 task_id 或 agent id 更新状态、退出码和就绪标记，父会话据此给子会话收尾（引擎不会给子会话发 `turn/stopped`）。`SendMessage` 唤醒已结束的后台子代理（结果 `{status:"async_launched",agentId}`）时原来那条任务回到运行中、起点从唤醒算、`lastToolCallId` 记下这次调用，子会话再收到事件时先回到运行中再投影，新一轮累积成一条记录；前台子代理随轮次结束，轮次结束时还在运行的标为已停止；引擎退出或会话从磁盘装入时运行中的任务一律标为已停止、运行中的子会话标为中断。任务变化随 `_monkeyai/session/state` 的 `tasks` 广播。发起后台工作的工具调用本身仍是"已完成"（启动成功），展示层按任务状态显示。

### 待发送列表

待发送消息由现有 `SessionStore` 写入会话目录的 `queue.json`，`SessionManager` 在顶层轮次正常完成时逐条发送。`_monkeyai/session/queue` 以 action 区分读取、添加、修改、移动、删除、恢复和立即发送；操作确认与整轮执行分开，标准 ACP `session/prompt` 仍等到轮次结束才返回。队列快照复用 `session/state` 和 `eventSeq`，不进入 meta 正文或历史分页。

用户停止先暂停队列再取消，恢复等待尚未完成的取消；主输入框的新消息携带 `sendIfIdle`，空闲时只发该条而不恢复旧队列，运行中仍正常排队；错误、上限、关闭和重启保留并暂停剩余内容。自动发送复用模型、资源、技能和附件准备；引擎后台轮次也占用会话。立即发送使用原生 `session/steer`，同一轮追加的用户消息在日志、实时通知和历史投影中保持独立边界。steer ACK 与真正接收分开：条目保留到原生用户事件，投影按下一次模型调用记录应用时间；后台通知续跑保留来源标记。普通发送在 ACK 事件中同步出队并通知用户消息，避免与紧随其后的模型输出错序。前端只维护投影，切换页面不改变调度。详细行为与验收见 [PENDING-MESSAGES-PLAN.md](PENDING-MESSAGES-PLAN.md)。

### 3.3 策略引擎

【现状】策略只在引擎的 permission 模块里：用户选的模式、专家配置带来的工具白名单，以及内置的危险命令与越界保护。运行时把引擎的 `permission/request` 转成 ACP 的 `session/request_permission`，审批卡内容区按钮只提交本次允许或拒绝；完全信任按按钮所需宽度显示为右侧按钮或底部整宽操作区，点击直接开启本会话完全信任，悬停仅说明允许本对话自动修改文件和运行命令；底栏单击切换按需确认与完全信任。用途来自已知工具参数，详情默认折叠。客户端不再提供含糊的“总是允许”，协议仍兼容 remember 标记；`session/set_mode` 对任何客户端开放，轮次进行中也可调用；切到完全信任时运行时放行本会话等待中的工具审批（不记住），不代答业务问题，并通知客户端收掉卡片；后续审批仍由独立维护的引擎权限规则决定；没有管理端管控点；审批回答先由交互日志持久受理，再转交引擎。

【目标】下面这一节。实现路径是策略变成服务端下发的数据、引擎按来源分优先级评估、运行时只做模式门禁与结构化审计，不在运行时再建一套策略引擎。

输入：工具、资源描述（路径 / 命令 / 域名 / 工具名）、动作、会话范围。
决策来源：组织强制策略（管理端下发，作为数据）、用户记住的决策（本次 / 本会话 / 本工作区 / 永久）、默认值。
默认值：工作区内读放行；写和编辑首次询问可记住；shell 按命令类别分级；网络按白名单；Hub 工具按管理端标记。
工作区边界在此强制：文件工具只在授权目录内，shell 的 cwd 不能越界，路径先规范化再判定。
工具输出进模型上下文前过脱敏。每个决策是一个事件。

## 4. 数据归属

### 4.1 按账号隔离（profile）

账号按服务端稳定的 user.id 识别，服务器地址是可更新的连接信息。登录过的账号保留在本机；退出清除凭证并保留数据，删除账号才删目录。

```
userData/
  prefs.json              设备级界面偏好（主题、语言、窗口、快捷键），不隔离
  accounts.json           账号索引：登录过的账号、当前账号、上次服务器
  profiles/<accountId>/   按账号隔离的一切
    auth.json               主进程的登录态与数据密钥密文（safeStorage）
    credentials.enc.json    运行时保管的 OAuth token 与网关调用密钥，用数据密钥加密
    prefs.json              模型/目录偏好、新会话资源默认值
    drafts.json             各输入框里没发出去的文字和附件
    runtime/sessions/       每个会话的元数据、选择与消息
    runtime/ohmyagent/      统一资源目录与引擎运行数据
      models/               不含上游配置的资源清单
      rules/                按 team/user 保存 Markdown
      skills/               按 team/user/shared 保存版本化技能包
      experts/              按 team/user/shared 保存 agent 专家包
      connectors/           资源清单及 user/local.enc.json 本机配置
```

accountId = user.id，地址变化不重新生成 ID 或更换 profile 目录。运行时按当前账号的 profile 目录启动，切换账号或更新服务器地址时重建连接；内嵌浏览器使用 `persist:<accountId>` 的 session partition。

### 4.2 各类数据的主人

| 数据 | 主人 | 形式 / 使用方式 |
|---|---|---|
| 会话、消息、工具调用投影 | 运行时 | 每会话 meta.json + events.jsonl + replay.jsonl；UI 只保留一页内存投影 |
| OAuth token 与网关调用凭证 | 运行时 | credentials.enc.json，用数据密钥封装；数据密钥由 main 生成、safeStorage 保管、经 stdin 交给运行时；登录由 `monkeyai-runtime login` 完成，main 不经手 token |
| 服务端模型与资源目录 | 服务端；运行时缓存 | 内存正文与 ETag；磁盘仅保存不含正文和凭据的统一清单，冷启动重新获取 |
| 默认模型 ID、本机工作目录 | 运行时 | profile 的 prefs.json |
| 输入框里没发出去的草稿 | 运行时 | profile 的 drafts.json；前端只做缓存，打字时防抖写回 |
| 会话的模型与 thinking/effort | 运行时 | 各会话的 meta.json；创建、恢复、换模时应用 |
| 生效配置的计算 | 服务端 | 分组与成员授权在服务端算完，客户端只拿本人生效集 |
| 技能与专家包 | 运行时保存在统一资源目录 | 版本目录直接传给 agent，无单独执行缓存；会话只保存身份和选择 |
| 窗口状态、主题、更新状态 | 壳 | JSON，原子替换 |
| 浏览器 profile / cookie | Electron session | persist 分区，与 UI 自身分开 |

## 5. 六条数据流

```
登录     壳运行 monkeyai-runtime login：运行时在 127.0.0.1 起临时端口接收回调 → 壳用系统浏览器打开它报出的 {server}/oauth/authorize（PKCE S256）
         → 临时授权链接按请求交给发起页面，等待期间可复制到本机浏览器；取消也核对请求与主 frame，旧页面不会取消新登录；取消、结束或页面卸载即清除链接
         → 回调带 code → 运行时换 token、报出用户 → 壳定下 profile 与数据密钥 → 运行时把 token 封进 credentials.enc.json
         → serve 到期前主动刷新，被 401 拒掉时先看文件再续期一次；壳从头到尾不经手 token
配置     运行时分别轮询 GET /api/v1/models、rules、skills、experts、connectors（启动后一次，之后约 5 分钟一次，支持手动刷新）
         → 各目录独立保留内存正文与 ETag → 客户端经 ACP 获取视图；不保存本地模型或上传队列
模型凭证 系统、自有、分享模型统一走 model_gateway，鉴权用客户端替用户创建的调用密钥（POST /api/v1/api-keys，一台设备一把，到期前 rotate，退出登录时撤销）；不用 access token 调模型。本地存储见 docs/LOCAL-STORAGE.md
设备登记 宿主提供稳定 machine_id 与系统信息，runtime 启动后、引擎版本就绪及每 24 小时 PUT /api/v1/endpoints/{machine_id}
会话     renderer ─ACP over WebSocket（运行时本机 HTTP 面）→ 运行时（唯一权威）；历史由运行时按消息分页物化，UI 只拼实时尾部
审批     运行时 session/request_permission → 该会话最近活跃的客户端；没有在线客户端时排队，重连后重投（落到 main 发系统通知是【目标】）
浏览器   OhMyAgent ─MCP（运行时 /cap 代理到 main 注册的浏览器能力）→ BrowserService ─Native Messaging→ 扩展/CDP；内嵌浏览器仍由用户操作
上报     runtime 按组织 session_reporting 设置 PUT 含标题及来源的会话快照、POST 已完成轮次，轮次带截断的输入正文与封存时标题；不传模型输出、工具参数或文件内容
只读团队数据（账单、任务历史、资料）：renderer 用短时效 token 直连控制面，与 Web 版同一套数据层
```

品牌使用公开接口 `GET /api/auth/v1/branding`，名称字段为 `{product_name, workspace_name}`，可选 `logo_url` 指向公开 PNG。登录前由 `HostApi.getBranding` 查询；Electron 主进程发起不带凭据的请求，不依赖 runtime。请求禁用 HTTP 缓存，错误状态立即取消响应体。前端按服务器地址保存内存缓存；登录页优先跟随待登录历史账号，否则跟随输入草稿，工作台跟随当前账号。成功结果复用一分钟；失败保留同服务器缓存，不延长新鲜期，首次失败显示默认品牌；默认品牌按界面语言为「百智办公」或 MonkeyAI，服务器产品名留空时同样按语言兜底。返回窗口或网络恢复时重新查询。产品名和团队名用于登录页、侧栏、首页、账号设置和窗口标题。登录页、侧栏、首页、更新页和更新弹窗共用 `entities/branding/BrandLogo`。组件默认读取当前服务器；登录页传入草稿或待登录账号的完整品牌，避免每个页面手动传图片字段。宿主按当前连接地址和部署前缀读取固定 `/api/auth/v1/branding/logo` 路由，只复用 `logo_url` 的版本参数，以兼容私有部署别名。图片沿用无凭据传输及证书策略，禁止重定向和 HTTP 缓存；PNG 类型与签名校验后转为 `logoDataUrl`，界面不直连图片地址，也不扩展 CSP。名称限 64 KiB、图片限 8 MiB，整次查询限五秒；图片失败保留名称，解码失败回退内置图标，删除和更换图片随品牌刷新同步。更新页名称和中英文更新提示同样使用当前品牌。账号头像优先显示个人图片；缺失、加载中或失败时复用 BrandLogo，先回退该账号服务器的 Logo，再回退内置图标。切换账号列表逐行传入服务器，隐私遮蔽个人照片时沿用同一回退。完整入口与边界见 [品牌模块地图](../apps/web/src/entities/branding/guidelines.md)。Runtime 也独立无凭据读取同一接口，将 `workspace_name` 映射为 `team_name` 并构造完整身份说明字符串，通过 `resource_config.identity` 交给引擎；引擎只将原文动态注入主 Agent 及所有子 Agent；创建、恢复、普通输入前和定时同步时刷新，不依赖模型版本，不受子 Agent 省略规则影响，细节见 [资源配置](RESOURCE-CONFIG.md#部署身份的传递与更新)。安装包名称、应用 ID、钥匙串与数据目录不随品牌变化。


模型目录响应由 `GET /api/v1/models` 提供 `{version, model_gateway, models}`。
`models[].id` 用于客户端引用，`models[].model` 用于网关调用（统一成 `上游型号@资源id` 后送入引擎），`display_name` 可重复。
目录里还有对话之外的模型：生图模型是 `kind: 'image'` + 协议 `image_generation`，上下文与最大输出都是 0，供生图这类模式使用；视频模型是 `kind: 'video'` + `video_generation`；服务端还会继续新增类型。它们**都保留在目录里**，设置页按 `kind` 标注（认识的类型有专门文案，没见过的类型用通用文案），但不参与对话——`isChatModel()`（`@monkeyai/protocol/models`）是唯一判定：`kind` 缺省或为 `text` 且协议是对话协议；模型选择器、默认模型、专家默认模型和 `runtimeConfig()` 都只认它。runtime 校验目录时，老服务端不带 `kind` 的 `image_generation` 模型按 `image` 归一；对话模型容量非法、生图模型类型与协议不成对、积分倍率缺失只跳过那一条并记一次日志；只有身份字段缺失或重复、目录缺版本或网关信息才让整份目录作废，不提交新版本。分页核对只看服务端原始行数，跳过的行不会被当成目录变化。
归属使用服务端的 `ownership_type` 和 `user.id`。个人模型创建和编辑通过服务端 API，
`UserModelInput.model_id` 表示上游型号，不能用于替换调用目录中的 `model`。
新增模型时有两处运行时直连上游：列出服务商型号（`_monkeyai/config/models/discover`）与试调用还没保存的草稿（`_monkeyai/config/models/test` 带接入信息）。
两者都只用用户当次填写的密钥，不落盘、不进日志、不跟随跳转，密钥也不出现在回给界面的文字里。试调用已保存的模型（同一方法带 `id`）不直连上游，走网关和网关密钥，与真实对话同一条路径；批量新建仍是逐条调用服务端 API。
字段与本地文件归属详见 [LOCAL-STORAGE.md](LOCAL-STORAGE.md)。

## 6. 内嵌浏览器

【目标】本节描述的是让 agent 驱动浏览器的设计。现状是按会话归属、由用户手动操作的 WebContentsView（`main/browser-host.ts`），有独立 partition 和默认拒绝的权限处理，但没有 MCP、CDP 与域名白名单，运行时看不到它。

外部 Chrome / Edge 控制已通过扩展与 Native Messaging 接入 MCP。使用、实现和验证见 [浏览器控制](BROWSER-CONTROL.md)，设计基线与后续内嵌适配路线见 [技术方案](BROWSER-CONTROL-PLAN.md)。标签页控制绑定账号、Runtime/引擎代次与会话；重启和切换账号后重新接管。可信会话登记与产物查询经能力协议的会话生命周期（`_monkeyai/capability/session`），模型工具只走 MCP。

浏览器是宿主提供的能力，运行时看到的只是一组 MCP 工具：
`browser_navigate` `browser_snapshot`（带引用编号的无障碍树，不返回整页 HTML）`browser_click` `browser_type` `browser_scroll` `browser_wait` `browser_screenshot` `browser_tabs` `browser_download`。

- 实现：每个标签页一个 WebContentsView，CDP 由 main 经 `webContents.debugger` 持有，不开远程调试端口。
- 隔离：独立 session partition，cookie 持久化便于内部系统免重复登录，但和 UI 登录态分开。
- 接管：用户随时可点进去操作（SSO、验证码），接管期间运行时动作挂起。密码输入框工具层拒绝读取。
- 管控：管理端下发域名白名单，在 session 的 webRequest 层拦截，策略引擎再拦一层。
- 布局：视图不在 DOM 里，用 BrowserHost 组件经 ResizeObserver 同步 bounds；弹层盖住时先隐藏视图。第一周封装掉。
- 以后：Web 版由无头 Chromium 容器实现同一组工具，画面经 CDP screencast 推到 UI；运行时零改动。

## 7. 安全模型

- renderer：contextIsolation、sandbox 开，nodeIntegration 关；preload 只暴露一个 HostApi 对象，main 侧 `ipcMain.handle` 统一做 sender 与参数的手写校验；CSP 为 `script-src 'self'`，内联样式与本地开发地址放行。
- 壳：不用 remote、webview 标签、BrowserView。打包产物由 electron-builder 改写 Electron fuses：关 RunAsNode、NODE_OPTIONS 与 `--inspect`，开 asar 完整性校验与 OnlyLoadAppFromAsar；打包脚本读回产物核对，不符即失败。关 RunAsNode 后主进程里的 `child_process.fork` 启动的是完整应用：现代入口识别出被 fork 的实例（带 IPC 通道与 `ELECTRON_RUN_AS_NODE`）就直接退出。
- loopback 服务：运行时的本机 HTTP 面只绑 127.0.0.1，每次启动换连接 token（经 stdin 交给壳，壳经 IPC 只交给主窗口的主 frame），WebSocket 以子协议带 token 并检查 Origin，`/files` 用签名地址；OAuth 回调同样只绑 127.0.0.1，每次登录换 state，错误的回调不打断等待。
- 密钥：数据密钥在宿主密钥库（safeStorage），OAuth token 与网关密钥在运行时的凭据文件（用数据密钥封装）与内存；密钥经 stdin 交给运行时，不走环境变量与命令行参数，运行时拉起引擎与 MCP 探测时剥掉自己的凭据环境变量；不进 renderer、不进模型上下文、不进任何 JSON。`MONKEYAI_RUNTIME_BIN`、`MONKEYAI_OHMYAGENT_BIN` 这类换二进制的覆盖只在未打包的开发版生效。本机 MCP 的 headers 与 env 经 `_monkeyai/config/get` 只回传键名（`maskedKeys`），保存时空值表示保留。
- 内嵌浏览器：禁 file 协议；setPermissionRequestHandler 默认拒绝。
- 更新：客户端只接受 HTTPS 更新源（本机回环允许 http）；未签名的包只有 sha512 校验，没有发布者校验；Win7 兼容版不在客户端核对签名（electron-updater 在 Win7 上跳过），只靠 HTTPS 与更新源的 sha512。Windows 安装器装完后核对 exe 文件版本与 app.asar 哈希等于本次构建，新旧文件混杂时重解一次，仍不符就报错且不启动；更新时安装目录与临时目录不同卷，安装器把旧版卸载程序继承的临时目录换到安装目录所在卷，卸载旧版的改名保持原子；挪过去的路径会超过 MAX_PATH、卷查不到（网络位置）时不换；所有卸载做完、打开应用前还原（[WINDOWS-UPDATE-HARDENING-PLAN.md](WINDOWS-UPDATE-HARDENING-PLAN.md)）。
- 审计：工具调用与审批的原始 RPC 进事件日志。【目标】独立的决策事件；上报只含元数据与用量。

## 8. 技术栈

| 层 | 现状 | 目标（未接入） |
|---|---|---|
| 壳 | Electron 44，electron-vite，electron-builder，electron-updater（generic provider） | @electron/fuses，staged rollout |
| UI | React 19，Vite，Tailwind 4，shadcn，Zustand，react-router 8，i18next，markstream-react + KaTeX + Mermaid，@xterm/xterm | TanStack Query（团队只读数据） |
| 运行时 | Go 1.24（`coder/websocket`、`google/uuid`、`gopkg.in/yaml.v3`），自建 JSON-RPC 与 WebSocket 传输；引擎为 Go 写的 OhMyAgent，经 NDJSON JSON-RPC 驱动，命令沙箱、ripgrep、MCP 客户端都在引擎里 | stdio/CLI 入口（S5） |
| 契约 | `packages/protocol` 里的 TS 类型与手写校验函数，不用 zod | OpenAPI 生成 api-client |
| 控制面 | 服务端另仓（MonkeyCode），经 HTTP JSON 与 ETag 轮询 | 从 OpenAPI 生成类型 |
| 日志 | 主进程写数据目录下 `logs/main.log`（目录 700、文件 600，不进系统日志收集范围），按大小轮转（5 MB，保留 3 份），收集 main、运行时、引擎三个来源；设置页诊断分区可打开日志目录 | renderer 的 console 汇入同一日志；默认只记生命周期与错误、详细日志按需开启 |
| 测试 | Node.js test runner；JSDOM 组件测试；黑盒契约套件 `packages/contract`（假引擎金样，`engine/` 下是真引擎场景）；Go 单测与 `login`/`logout` 子命令的进程内测试；真实引擎的集成测试；原生 Electron 冒烟脚本；PR 与 main 跑全量检查，tag 触发四个平台与架构的构建 | 无 |

## 9. 仓库结构与依赖方向

```
apps/web                 前端：独立的 Vite + React 应用，浏览器里能单独跑；桌面只是它的一个宿主
apps/desktop             Electron 宿主：只有 main 与 preload，没有 React 代码；开发时加载 web 的 dev server，打包时把 web 的产物装进 Resources/web
apps/runtime             Agent 运行时（Go 内核）：serve / login / logout 子命令，scripts/runtime-go.mjs 编进 Resources/bin
apps/design-provider     设计能力进程（TS；Linux 用随包 Node，其他平台用 utilityProcess）：画布、媒体，经能力协议接入运行时
apps/browser-extension   Chrome / Edge 控制扩展（MV3）
apps/browser-native-host 浏览器与 desktop 的本地连接程序（Go）
packages/protocol        ACP 扩展方法的类型、方法表与参数校验：前端与宿主共用；Go 内核的方法表由导出的 methods.json 生成
packages/host-bridge     宿主能力接口（窗口、偏好、浏览器矩形、更新、登录唤起）：前端依赖接口，desktop 的 preload 实现，浏览器版降级实现
packages/capability-kit  能力进程共用的能力连接与 MCP 服务端：main 与 design-provider 使用
packages/contract        对运行时的黑盒契约套件：起 Go 内核进程、经 /acp 测（假引擎），engine/ 下是真引擎的场景；假引擎与起进程的零件也给能力进程的集成测试用
packages/design-expert   内置设计专家包（bundle.json、expert.json、技能与规则）：设计能力经清单交给运行时发布
packages/ui              组件、主题：前端使用
vendor/ohmyagent         引擎子模块（Go），scripts/engine.mjs 编译进安装包
```

【目标】`apps/admin` 管理端、`apps/cli` 运行时的 CLI 宿主、`apps/server` 控制面。

依赖只能向下，横向不许，由 `scripts/check-layers.mjs` 在 CI 里强制：

```
apps/web               → protocol, host-bridge, ui
apps/desktop           → design-provider, host-bridge, protocol, capability-kit
apps/design-provider   → protocol, capability-kit
apps/browser-extension → protocol
apps/runtime           → 无（Go，协议由导出的方法表与清单 schema 约束）
host-bridge, capability-kit, contract → protocol
ui, protocol           → 无
```

前端与 desktop 互不 import；前端永远不知道 Electron 的存在，它看到的宿主只是 `HostApi` 接口。前端内部的六层规则见 [UI-ARCHITECTURE.md](UI-ARCHITECTURE.md) 第 6 节。

## 10. 实施顺序

1. **契约**：protocol、config-schema、事件类型定型；OpenAPI 初版。
2. **运行时 CLI**：在真实目录跑通「装配上下文 → 国产模型 → 文件与 shell 工具 → 审批 → 崩溃恢复」，评测集出基线。
3. **壳与 UI**：supervisor、密钥库、窗口、托盘、会话视图、审批卡片、更新器。
4. **能力与同步**：内嵌浏览器、bootstrap 热应用、定时任务；统计上报一期已接入，正文审计仍待实现。
5. **第二阶段**：Web 与手机经中继连桌面运行时，或运行时以容器宿主上服务端。

## 11. 已知风险

- 国产模型 tool-call 质量参差，Provider 层的修复与降级是持续投入项，必须有评测集。
- WebContentsView 的布局遮挡是工程上最别扭的点，早封装。
- 原生模块（sharp、vectorizer）在用户机器上可能加载失败或崩溃，发版前无法完全保证；隔离方案见 [可靠性架构](RELIABILITY.md)。
- Windows 上命令沙箱只有策略引擎，OS 级隔离要等 WSL 或容器方案。
- 技能包是供应链入口，管理端上传要做静态扫描。
- 运行时崩溃后的本地和解（未闭合工具补失败、会话落 interrupted）是必做项，否则会话永久卡"执行中"。已实现：重启后重做未提交事件，未完成轮次标为中断。

## 12. 现状与目标的差异清单

按文档章节汇总，修改代码或文档时同步更新这里：

| 章节 | 目标 | 现状 |
|---|---|---|
| 0 | 不变量 1：无壳 CLI 完整运行 | Go 二进制不依赖壳，但还没有 stdio/CLI 入口（S5），且必须有服务端 |
| 0 / 3.3 | 不变量 2：策略引擎与决策事件 | 策略在引擎，运行时只转发；无组织策略、无决策事件、模式切换无管控 |
| 2 / 5 | main 作为 ACP client 接住审批与托盘状态 | main 已是 ACP 客户端（能力进程），但只注册能力、收删除广播、发退出登录与重读凭据；审批与托盘状态还没走它，无客户端时审批排队 |
| 2 / 6 | 内嵌 BrowserController + CDP、组织域名策略 | 外部浏览器 MCP 已实现；内嵌浏览器仍由用户操作，外部浏览器在装上扩展后整体可用，边界只有 http(s) |
| 2 / 7 | Zod 校验的 IPC | 手写校验 |
| 3 | Scheduler | 无 |
| 8 | TanStack Query、OpenAPI 生成的 api-client、文件日志 | 未接入 |
| 9 | apps/admin、apps/cli、apps/server | 不存在 |
| 2 / 9 | 独立运行的密钥来源（stdio / 环境变量入口） | Go 内核只有 `serve`（stdin 交钥匙）；`packages/runtime` 已删除，Windows 补签在发布流程核验，CI 有 Windows job，profile 已有单实例锁 |
| 2 | 可选能力故障只影响自身（[可靠性架构](RELIABILITY.md)） | Go runtime 不链接 sharp，main 不加载 sharp；桌面图片 worker 隔离探测和运算，设计进程按需加载。原图恢复不重新生成，旧 CPU 与发行包实机验收待完成，见 [专项方案](SHARP-OPTIONAL-CAPABILITY-PLAN.md) |
| 4.1 | 内嵌浏览器分区 `persist:<accountId>` | 实际为 `persist:monkeyai-browser-<accountId>` 与 `persist:monkeyai-preview-<accountId>` |


### 会话统计上报一期

`internal/reporting` 读取组织设置并使用现有 `controlplane.API` 上传。
设置明确缺失或关闭时，不登记新会话、不采集新轮次。
首次设置尚未返回时，新会话只在本机暂存上下文；确认开启后继续上报，确认关闭或旧服务端不支持设置时清除候选记录。
已有轮次仍完成本地收尾；组织关闭时暂停发送。
设置按 ETag 每五分钟轮询，不依赖积分页面是否打开。

普通新会话由引擎生成 ID 并创建目录，runtime 随后用同一 ID 登记上报。
需要提前拿 ID 的点名能力先调用 `session/generate_id`，同时预分配引擎目录。
`session/create.session_id` 只接受已预分配的 ID，不能传入客户端自行生成的 UUID。

会话调用前保存轮次序号、模型、资源和输入上下文。
引擎资源发现按快照所属的已生效配置核对服务归属；热更新后仍属同一服务的工具可补入当前轮次。
普通、子代理和临时会话共用服务名与模型命名空间映射。
新增身份先尝试持久保存；失败后保留内存重试和本机恢复文件，封存前补齐。
服务归属与开轮资源快照保持不变。
收尾先保存终态、原始日志结束偏移和冻结上下文，再清除进行中标记。
后台生成器只读取这个固定区间；扫描日志不占用引擎事件回调或会话锁。
报告生成后先保存不可变文件，再推进本机生成游标；上传只读取已生成的连续轮次。
会话元数据使用单调 `state_seq`；轮次使用连续 `turn_index`。
两个序号独立增长；一轮对话不要求各发送一次 PUT 和 POST。
统计模式的会话快照包含 `title` 与 `title_source`。
标题表示会话当前名称；每轮报告另带封存时的标题快照，不回写会话名称。
首条输入、Agent 摘要、手动改名和恢复自动标题沿用本机投影结果。
标题或来源变化时推进 `state_seq`，重试读取已持久化的快照。
标题晚于轮次报告到达时仍排队 PUT；相同标题和来源不额外触发 PUT。
关闭会话后改名也会同步；恢复已登记会话时补齐最新元数据。
未登记的历史会话不会因改名或恢复而开始上报。
服务端需先允许统计模式接收并保存标题；PR #1380 的原始实现会拒绝这两个字段。
服务端确认游标先落盘，再删除已确认报告。
同一账号串行轮转会话；每次同步完成后，下一次最早在 2.1 秒后开始。
POST 单批最多 50 轮，使用 gzip；PUT 发送 JSON 会话快照。
上传线程不等待报告构建；优先发送符合条件的会话 PUT，再 POST 已生成的连续轮次。
构建故障、轮次暂停和会话整体暂停分别保存，PUT 与 POST 分别退避。
标题更新成功不清除报告构建故障，但随 PUT 返回的服务端游标越过被拒轮次时会清除轮次标记；首次登记确认仍是 POST 的前提。
归属冲突、组织关闭及服务端清除仍约束整个会话。调用时机见 [实施规格 §3.0](SESSION-REPORTING-SPEC.md#30-接口职责与调用时机当前-go-实现)。
429 遵守 `Retry-After`；宿主或内容冲突暂停对应会话。
410 终止对应会话上报，不重新建立服务端记录。

统计状态位于账号的 `runtime/reporting/<id>/`。
普通会话删除先完成本地报告生成，再删除聊天目录；待传统计独立保留。
退出登录先经宿主专用 `auth/logout/prepare` 停止新输入、收尾并限时排空，再撤销凭据。
暂停会取消在途统计请求，并阻止后续请求；未完成的同步在同账号下次登录后继续。
退出收尾覆盖普通会话与临时 Agent；引擎崩溃也会封存临时 Agent 的轮次。
用户明确选择删除整个账号本机数据时，统计队列也随 profile 删除。

画布临时 Agent 登记为设计会话的子会话。
只在统计目录保留恢复需要的临时日志，不进入普通会话列表。
设计能力从 runtime 获得生图归属头，只用于创建图片任务。
会话统计在后台运行；账号设置不展示统计说明、同步状态或最近成功时间。
`reporting/status` 保留供运行时诊断查询。

当前锁定的 Agent `ca72915` 自动为主模型、标题、小结和 MCP 请求发送会话头；子会话请求同时携带父会话头。
MCP 从调用上下文读取父子会话 ID，客户端无需复制静态会话头到共享连接。
网关可提前建立父子关系，会话登记仍是关系的权威来源；已有历史会话不回填统计报告。
连接器版本汇总和 runtime 版本的历史统计仍取决于服务端契约。
本期不上传执行中报告、模型输出或附件；输入正文（含子代理收到的提示词）随轮次上传并截断到 2000 个码点。
