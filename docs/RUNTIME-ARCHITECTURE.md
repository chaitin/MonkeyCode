# 运行时架构：内核、能力与宿主

状态：S1–S4 已完成，Go 内核已是桌面端的运行时（11.2）。已落地：本机 HTTP 面的 `/acp`、`/files`、`/cap`、`/health`，页面与 main 都经 WebSocket 连 runtime，MessagePort 已删除（3.1）；能力注册表、清单编排、会话生命周期与一次性会话，main 以能力进程身份注册浏览器与渲染能力（4.8）；token 的保管、续期与撤销归 runtime，HostLink 只剩启动时的 `init`/`ready`（7.1）；设计拆成独立进程 `apps/design-provider`，runtime 不再有设计代码与原生图像库（6.1）；黑盒契约套件 `packages/contract`、导出的方法表与清单 schema、移植约定（11.1）；Go 内核 `apps/runtime` 与 main 的接入（11.2）。S5 的收尾项见第 11 节。核对日期：2026-10-08。依据 `feat/runtime-split` 分支、OhMyAgent `5012cc1`。

本文定义 runtime 拆分后的目标架构：内核只做通用的事，产品能力（设计画布、媒体、浏览器、渲染）以统一的能力协议接入，宿主（desktop main）退回到纯宿主。拆分完成后内核用 Go 重写，实施顺序在第 11 节。全部工作在本机完成，不改控制面；远程接入是同一架构的延伸，见第 10 节。

这份文档以现有代码为准：每个新机制都标出它替换的是哪段代码、沿用的是哪个既有模式。各段里的 `runtime/…` 指移植前的 TS 内核 `packages/runtime/src/…`（S5 已删除，对应的 Go 包见第 12 节），`main/…` 指 `apps/desktop/src/main/…`，`web/…` 指 `apps/web/src/…`。

2026-11-16 远程设计实现：runtime 在既有 `/cap` 中按 remote 策略分流。持久命令复用 operation.Service，受理落盘即回应，再调用同注册者私有无状态 MCP。文件复用 `/uploads/{id}`，按用途预留空间；runtime 校验完成槽位后向提供方注入可信引用。Desktop 内部 render 提供字体、页面截图与无保存弹窗的 PPTX 导出。新策略不开放 Agent 服务，旧 remote_read 保持原义。下文早期本机流程未涉及这些新增分流时，以本段及实现文档为准。

原四项后端新增要求已撤回，对应接线和中转标志已移除。职责见[远程设计方案](REMOTE-DESIGN-PLAN.md)，后端仅按[复核与联调契约](REMOTE-DESIGN-RELAY-CONTRACT.md)核对既有能力。

## 1. 原则

1. **runtime 是一个 HTTP 服务。** `/acp` 承载控制请求，文件、能力和终端数据使用独立入口。本机监听 `127.0.0.1`，远程由控制面经已鉴权隧道代理。
2. **能力就是 MCP 服务加一份清单。** 引擎通过 MCP 用能力，界面也通过 MCP 用能力，runtime 只按清单把能力装进会话、把请求代理过去。runtime 不认识画布、媒体或浏览器。
3. **控制请求统一使用 ACP。** 界面、宿主、能力进程按各自权限接入；终端字节流使用独立 WebSocket，权限仍由同一连接身份确定。
4. **身份归 runtime。** 登录、续期、凭据存储在 runtime 二进制里；宿主只在启动时把一把钥匙交给它。
5. **内核不依赖 Node/Electron 原生绑定。** sharp、VTracer、node-pty 不进入 Go 内核。PTY 直接使用平台接口；WinPTY 的 DLL 与 agent 是随 runtime 发行的资源，Desktop 已不再带 node-pty。

## 2. 进程与连接

```
┌─────────────────────────── desktop 机器 ───────────────────────────────┐
│                                                                          │
│  renderer（web）                                                         │
│   ├─ ACP over WebSocket ─────────────────────▶ runtime /acp              │
│   ├─ MCP over HTTP ──────────────────────────▶ runtime /cap/<server>/mcp │
│   ├─ 终端独立 WebSocket ────────────────────▶ runtime /terminal          │
│   └─ 宿主 IPC：窗口、对话框、附件路径、更新、通知 ─▶ main                  │
│                                                                          │
│  main（Electron）                                                        │
│   ├─ 拉起 runtime 子进程；拉起 design-provider（独立进程）           │
│   ├─ ACP 客户端：注册自己的能力，接收 session/deleted                       │
│   └─ 能力：monkeyai_browser（浏览器）、monkeyai-render（隐藏窗口截图）       │
│                                                                          │
│  monkeyai-runtime serve（Go）—— 每个账号一个进程                            │
│   ├─ /acp  /files  /cap  /terminal  /health                              │
│   ├─ 会话、存储、投影、审批、客户端注册表、同步、资源、工作区、计费、反馈      │
│   ├─ 身份：OAuth 续期、凭据文件、网关调用密钥                               │
│   ├─ 能力注册表与会话编排                                                 │
│   └─ stdio ──▶ ohmyagent（子进程）──MCP──▶ 各能力的 MCP 服务               │
│                                                                          │
│  design-provider（TS，独立进程）                                    │
│   ├─ ACP 客户端：注册能力 design                                          │
│   ├─ MCP：monkeyai-canvas（引擎与界面）、monkeyai-media（引擎）             │
│   └─ 画布、媒体、设计目录、模板、评审；按需加载 sharp、VTracer                  │
└──────────────────────────────────────────────────────────────────────────┘
```

| 进程 | 角色 | 由谁拉起 | 崩溃的影响 |
|---|---|---|---|
| main | 宿主；两项能力 | 操作系统 | 整个应用 |
| renderer | 界面 | main | 页面重载 |
| runtime | 内核 | main（`child_process.spawn`，TS 阶段为 `utilityProcess`） | 所有客户端断线重连；main 按现有 `restart-policy.ts` 退避重启 |
| design-provider | 能力 | main（Linux 用随包 Node；其他平台用 `utilityProcess`） | 设计及普通会话中的媒体工具不可用；普通文字对话不依赖该子进程 |
| ohmyagent | 引擎 | runtime | 会话收到明确错误，runtime 按预算重启 |

图片依赖边界（2026-11-13）：main 监督独立图片 worker，PPT 排版校验和备用截图编码不在 main 加载 sharp。启动预检结果冻结后交给设计进程；之后两端各自维护图片状态。能力不可用不影响设计服务注册，原图检查点恢复不重新生成。实现和发行验收见 [sharp 可选图像能力技术方案](SHARP-OPTIONAL-CAPABILITY-PLAN.md)。

连接方向只有两种：客户端连 runtime，引擎连能力的 MCP。main 和 design-provider 既是客户端（向 runtime 注册能力），又是 MCP 服务端（被引擎和界面调用）。

## 3. runtime 的 HTTP 面

```
GET  /acp                      ACP over WebSocket，一帧一条 JSON-RPC
GET  /files/<grant>/<path>     根句柄限制会话目录；Range、MIME；媒体流式交付，非媒体上限 200 MiB
*    /cap/<server>/mcp         反向代理到已注册能力的 MCP 服务
POST /knowledge/mcp           会话知识库范围校验与服务端调用
GET  /health
```

- 只监听 `tcp4` 的 `127.0.0.1`，端口由系统分配。token 是 32 字节随机数（base64url），只在宿主与 runtime 之间传递：TS 阶段由 runtime 生成、经 HostLink 的 `ready` 交给 main；Go 阶段由 main 生成、与数据密钥一起经 stdin 交给 runtime，stdout 状态行 `{"event":"ready","version","port"}` 只带版本与端口。main 经 `host.getRuntimeEndpoint()` 把 `{httpBase, token}` 交给 renderer。
- token 不落盘、不进日志。引擎执行的命令与 runtime 是同一个用户，读得到 token 的进程就能连上 `/acp`、把会话切到完全信任，绕过审批；所以不写 `runtime.json` 这类发现文件。将来要给命令行等本机客户端开口子，另发权限更低的 token。
- WebSocket 握手：token 放在子协议 `monkeyai.token.<t>`，服务端只回选 `monkeyai.v1`；拒绝带非白名单 `Origin` 的握手（只放行 desktop 自己的页面来源和开发时的 dev server）；`Host` 必须是 `127.0.0.1:<port>`。HTTP 请求用 `Authorization: Bearer <t>`。
- `/files` 不接受主 token 出现在 URL 里。需要放进 `<img>` 或预览窗口的地址，先经 `_monkeyai/workspace/link {sessionId, path, ttl}` 换一个带 HMAC 签名和过期时间的 URL。
- `/cap/<server>/mcp` 代理时换成该能力登记的 `headers`，不把 runtime 的 token 透传给能力。
- 本机 token 的连接是特权连接：可以注册能力、调用宿主方法。将来经控制面进来的连接只有用户权限。

替换的代码：`main/runtime.ts` 里的 `MessageChannelMain` 与 `acp:connect`；`runtime/acp/message-port.ts`；`web/services/acp/index.ts` 的 `waitForPort`、`ACP_PORT_MESSAGE`、`ACP_CLOSED_MESSAGE`；`main/preview-http.ts`（由 `/files` 取代）。沿用的模式：`web/services/acp/index.ts` 的 `generation`、`withTimeouts`、`onDisconnect` 保持不变，`portStream` 换成同一套分批读取的 WebSocket 流（见 3.1）。

### 3.1 TS 阶段的落地

四个端点都已实现。代码在 `runtime/http/server.ts`、`runtime/acp/websocket.ts`，连接约定（路径、子协议、`runtimeAcpTarget`）在 `packages/protocol/src/runtime-endpoint.ts`，服务端和页面共用。

- **地址怎么交出去。** TS 阶段 runtime 仍是 `utilityProcess`：HTTP 面起来后经 HostLink 的 `{type:'ready', version, http:{port, token}}` 交给 main；main 校验后经 `runtime:endpoint` IPC（`host.getRuntimeEndpoint()`）交给页面，handle 只接受我们窗口的主 frame，同时自己以能力进程身份连上去。日志里只有端口。`--stdio` 模式没有页面，不起 HTTP 面。
- **三道检查对所有请求生效，不只是握手。** `Host` 必须是 `127.0.0.1:<port>`；带 `Origin` 的必须是 main 在 `init` 里给的 `webOrigin`（打包后 `app://monkeyai`，开发时 dev server 的来源），不带 `Origin` 的视为本机非浏览器客户端；HTTP 请求的 token 只认 `Authorization: Bearer`，握手的 token 只认子协议，子协议里必须同时有 `monkeyai.v1`。检查不过的请求不暴露路径是否存在。
- **帧。** 一帧一条 JSON-RPC 文本消息。上限 256 MiB 只防失控的客户端，要盖住经 ACP 以 data URL 回传的最大画布预览截图（16384² 的 JPEG），超过时 runtime 以 1009 断开连接；runtime 收到解析不了的帧回 `-32700`，不是对象的回 `-32600`，与 SDK 的 `ndJsonStream` 一致；页面收到这样的帧视为通道损坏、断开重连。
- **页面一侧不用 SDK 的 `createWebSocketStream`。** 它在 `experimental` 下；页面还要分清"连不上"与"连上后断开"（重连），读取每批最多 16 条、批间让出浏览器任务（`web/services/acp/channel-stream.ts`）。main 是 Node 环境，直接用 SDK 的 `createWebSocketStream`。
- **连不上怎么办。** HTTP 面起不来就是 runtime 启动失败（进程以 1 退出）；`ready` 里没有可用的 `http` 时 main 也按崩溃处理、强杀重启，两者都走 `restart-policy.ts` 的退避与熔断。页面有地址但握手失败或 10 秒没打开时，先再问一次地址：runtime 刚崩溃时 main 可能还给出旧地址，地址变了就连新的；没变就以 `runtime_unavailable` 失败，控制台留一条 warning，由页面按自己的节奏重连。原计划让 MessagePort 再留一个发布周期作退路，S1 收尾时去掉了：main 自己的会话删除、退出登录都已改走 WebSocket，只给页面留一条 MessagePort 并不能让应用在 WebSocket 不通时照常工作，反而要多维护一套 HostLink 消息。
- **关停。** runtime 收到 SIGTERM 时先停 HTTP 面并直接断开所有 WebSocket（不等关闭握手），再关会话与引擎；Windows 上 `utilityProcess.kill()` 直接结束进程，连接由系统断开。页面随即进入重连，main 起好新进程后经 `runtime:endpoint` 给出新的端口和 token。对端关闭后已经收到的消息照样读完，这期间页面要写的回复直接丢弃。
- **打包。** `ws` 随 runtime 打进 main 的产物。`electron.vite.config.ts` 必须把 `bufferutil`、`utf-8-validate` 设为 external：否则 Vite 把没装的可选依赖换成空对象，ws 以为加载成功，构建产物收到第一帧 32 字节以上的客户端消息就崩。`smoke:resources` 在真实 Electron 里用 `app://monkeyai` 页面经 WebSocket 读会话历史，覆盖这条路径，也验证外来来源的页面被拒。

## 4. 能力协议

### 4.1 清单

清单沿用[可靠性架构](RELIABILITY.md)第 5.1 节的能力包格式，加一段 `session` 描述"这种会话要装什么"。以设计能力为例：

```json
{
  "schema_version": 1,
  "kind": "capability",
  "id": "design",
  "version": "1.7.0",
  "provides": {
    "mcp": [
      { "name": "monkeyai-canvas", "url": "http://127.0.0.1:52011/mcp", "headers": { "Authorization": "Bearer …" },
        "agent": true,  "tools": ["canvas_get_document", "canvas_create_html", "…"] },
      { "name": "monkeyai-media",  "url": "http://127.0.0.1:52012/mcp", "headers": { "Authorization": "Bearer …" },
        "agent": true,  "tools": ["media_generate_image", "…"] }
    ],
    "experts": [{ "id": "monkeyai-design", "path": "<Resources>/design-expert" }]
  },
  "requires": { "capabilities": ["render"] },
  "lifecycle": true,
  "session": {
    "auto": false,
    "profiles": {
      "default": {
        "expert": "monkeyai-design",
        "rules": [{ "id": "design-task", "path": "${cwd}/.monkeyai/design/${capability.canvasId}/DESIGN_TASK.md" }],
        "mcp": { "monkeyai-canvas": { "whitelist": ["canvas_get_document", "…"] }, "monkeyai-media": {} },
        "preload_tools": ["mcp__monkeyai-canvas__canvas_get_document", "…"],
        "variants": [{ "when": { "designType": "slide_deck" }, "preload_tools": ["mcp__monkeyai_browser__browser_research"] }]
      },
      "layer-agent": {
        "builtin_tools": { "whitelist": ["Read"] },
        "mcp": { "monkeyai-media": { "whitelist": ["media_extract_layers"] }, "monkeyai-canvas": { "whitelist": ["canvas_create_layer_group"] } },
        "preload_tools": ["mcp__monkeyai-media__media_extract_layers", "mcp__monkeyai-canvas__canvas_create_layer_group"]
      }
    }
  }
}
```

| 字段 | 含义 | 来自现有代码的哪里 |
|---|---|---|
| `provides.mcp[]` | 给引擎和界面的 MCP 服务；`agent: true` 的才注入引擎配置，所有服务都能经 `/cap/<name>/mcp` 被本机客户端调用 | `canvas-mcp.ts` 与 `media-mcp.ts` 的 `configuration()`；`host-resources.ts` 里拼的 `EngineMcpServer` |
| `provides.mcp[].remote_read` | 可选的远程只读声明，默认关闭；不能与 `agent: true` 并用。远程工具必须在清单内，并通过 `session_id` 关联目标已有会话 | 浏览器界面服务；运行时独立验证权限并绑定 MCP 会话 |
| `provides.experts[]` | 附带的专家包，按本机专家处理 | `resource-library.ts:229` 发布内置设计专家 |
| `requires.capabilities` | 依赖的其他能力，缺失时本能力在 `initialize` 里标 `degraded` | `bundle.json` 的 `requires` |
| `lifecycle` | 要不要收会话生命周期请求（4.3 节） | `HostResources.prepare/commit/stop/resume/mode/model/revoke` |
| `session.auto` | 是否装进每个会话（用户可按会话关闭）；否则只装进 `_meta.capabilities` 点名的会话 | 浏览器：`HostResources.decorate` 对所有会话生效，`preferences.enabled['mcp/monkeyai_browser'] ?? true`；设计：`decorateDesignConfig` 只对 `stored.design` 生效 |
| `session.profiles` | 按会话种类给出专家、规则、MCP 白名单、预加载工具、内置工具限制 | `decorateDesignConfig`、`DESIGN_PRELOAD_TOOLS`、`runCanvasLayerAgent` 手拼的 `EngineResourceConfig` |
| `variants[].when` | 按能力负载里的字段选不同预加载 | `withSlideResearchPreload` |

浏览器能力的清单由 main 生成：`provides.mcp = [{ name: 'monkeyai_browser', url: descriptor.endpoint, headers: { Authorization: 'Bearer ' + bearer }, agent: true, tools: BROWSER_TOOL_NAMES }]`，`session.auto: true`，`profiles.default.preload_tools = ['mcp__monkeyai_browser__browser_tabs']`，`lifecycle: true`。渲染能力：`provides.mcp = [{ name: 'monkeyai-render', agent: false, tools: ['render_html'] }]`，没有 `session` 段。

Agent 的工具前缀与服务身份分离：runtime 给画布、浏览器、媒体分别下发 `tool_namespace: monkey_canvas / monkey_browser / monkey_media`。模型清单只显示新前缀，旧 `name`、预加载声明、资源选择键和工作流权限保持稳定；旧完整工具名仍可调用同一工具，不重写历史会话。

### 4.2 注册

能力进程用本机 token 连 `/acp`，先按普通客户端 `initialize`，然后：

```
_monkeyai/capabilities/register   { manifest }              特权；同 id 重复注册即更新，注册表 revision 加一
_monkeyai/capabilities/unregister { id }                    特权；连接断开等同于注销
_monkeyai/capabilities/list       {}                        任何客户端
_monkeyai/capabilities/changed    { capabilities }          runtime → 所有客户端
```

`initialize` 的返回在 `agentCapabilities._meta.capabilities` 里带当前在线能力：`{ design: { version, servers: ['monkeyai-canvas'], state: 'ready' | 'degraded' }, browser: …, render: … }`。界面据此决定显示哪些入口，替代 `web/` 里 19 处 `host.kind === 'electron'` 判断中与 runtime 能力有关的部分。

注册表 revision 进入会话资源的指纹与待应用标记：`session-resources.ts` 现在的 `resourcePendingStamp.host` 与 `fingerprint()` 里的 `hostResources.available` 改为注册表 revision；能力上下线后，已激活的会话经现有的 `session/resources/update` 热更新链路拿到新的 MCP 列表。`hostResources.summary()` 产生的 `browser: { available, reason }` 改为 `capabilities: { [id]: { available, reason } }`，仍随 `_monkeyai/session/resources/changed` 下发。

### 4.3 会话生命周期

声明了 `lifecycle: true` 的能力，在会话状态变化时收到一个请求（超时 5 秒）：

```
_monkeyai/capability/session   runtime → 能力
{ sessionId, cwd, phase: 'preparing' | 'active' | 'stopped' | 'resumed' | 'released',
  mode, model: { id, supportsImages }, enabled, tools: [...],
  capability: <该会话 _meta.capabilities 里给这个能力的负载> }
```

- `preparing` 在引擎创建或恢复实例之前，`active` 在之后；`stopped`/`resumed` 对应会话关闭与重开；`released` 对应删除。
- 这是 `HostResources.prepare/commit/stop/resume/mode/model/revoke` 与 `BrowserSessionRegistration { sessionId, mode, enabled, tools, supportsImages, stopped }` 的通用化：浏览器能力用它决定哪些标签页可以被哪个会话操作；设计能力用 `preparing` 把 `designSessionId` 写进 `design-context.json`，用 `released` 清理按会话缓存。
- 失败处理沿用 `HostResources.send` 的规则：对一个从未启用过的会话，能力没应答就记日志放过；启用过的会话必须得到应答，否则该能力在这个会话里标为不可用。
- 引擎重启时 runtime 对所有会话重发 `preparing`/`active`。浏览器能力现在按 `engineGeneration` 轮换 bearer，改为重启后重新 `register`（注册表 revision 加一，会话热更新拿到新 headers）。

### 4.4 会话编排

`session/new` 的 `_meta.capabilities` 点名要装的能力和各自的负载，例如 `{ design: { canvasId, designType: 'prototype', initialArtifactType, templateRef, styleRef, designSystemRef, mediaModelId } }`；可选 `_meta.capabilities.<id>.profile` 选用非默认 profile。runtime 把它原样存进会话 meta 的 `capabilities` 字段，随 `session/list` 与 `session/state` 的 `_meta` 下发，自己不解释内容。

组装顺序和现在 `session-resources.ts` 的 `activateInEngine` 一致，只是把两次装饰合成一次：

1. `library.configuration(revision, apiKey, expert, preferences, connectors)` 生成基础配置，不变。
2. 对 `session.auto` 为真的能力，以及 `_meta.capabilities` 点名的能力，按选中的 profile：
   - `expert`：若会话没有显式专家，用 profile 的专家。替代 `session-manager.ts:1048` 的 `selectedDesign ? BUILTIN_DESIGN_EXPERT_ID : requestedExpertId`。
   - `rules`：`path` 做 `${cwd}`、`${capability.<字段>}` 插值后追加。替代 `decorateDesignConfig` 里的 `design-task/<sessionId>` 规则。
   - `mcp`：对每个点名的服务，取 `provides.mcp` 里的 `url` 与 `headers`，加 `X-MonkeyAI-Session-ID: <sessionId>` 头，`tool_filter.whitelist` 取 profile 给的白名单与 `preferences.tool_states` 的交集，`enabled` 取 `preferences.enabled['mcp/<name>'] ?? true`。这是 `HostResources.decorate` 的原样推广。
   - `preload_tools`：合并后交给现有的 `selectedPreloadTools` 过滤，只保留所在服务确实在配置里的。
   - `builtin_tools`：profile 给了白名单就取交集。
3. `lifecycle` 能力收 `preparing`，引擎 `createSession`，再收 `active`。

按会话发放地址的 `/mcp/<token>` 不再需要：引擎按配置带 `X-MonkeyAI-Session-ID` 头，能力按头判定会话；界面经 `/cap` 调用时在工具参数里显式给 `session_id`。引擎在这台机器上本来就能读所有工作区，按会话发 token 从来不是安全边界。

### 4.5 一次性会话

`session/new` 带 `_meta.runOnce: true`：不写 transcript，不进 `session/list`，轮次结束后 runtime 自动删除；`session/update` 只发给创建它的连接。带 `parentSessionId` 且未显式传 `thinking` 时，一次性会话继承父会话当前的思考设置，不读取模型的历史偏好。设计能力的自动分层用 `layer-agent` 配置替代 `session-manager.ts` 的 `runCanvasLayerAgent`。消除背景不再开一次性会话；媒体服务优先本地处理已有 Alpha 和规则纯色背景，复杂背景再做一次色键隔离，然后直接写回画布：

```
session/new    { cwd: <父会话 cwd>, _meta: { runOnce: true, mode: 'bypassPermissions', model: <父会话模型>,
                                             capabilities: { design: { ...负载, profile: 'layer-agent' } } } }
session/prompt { 分层提示词 }
```

分层进度由设计能力自己发给界面（它就是执行 `media_extract_layers` 的那个进程），不再经过 runtime 的 `designCanvasMediaProgress`。

### 4.6 界面怎么用能力

界面用 MCP 客户端直接调能力，经 `/cap/<server>/mcp` 代理，用 ACP SDK 之外的第二个 SDK：`@modelcontextprotocol/sdk` 的 `StreamableHTTPClientTransport`，浏览器可用。工具调用替代 ACP 扩展方法，MCP 的通知替代 ACP 通知，长操作用 MCP 自带的进度通知。

| 现在的 ACP 方法或通知 | 之后 |
|---|---|
| `_monkeyai/design/canvas/get` `apply` `selection/set` `html/update` `import-image` | `monkeyai-canvas` 的工具 `canvas_get_document` `canvas_apply` `canvas_set_selection` `canvas_update_html` `canvas_import_image` |
| `_monkeyai/design/canvas/media` `html/image-media` 与 `canvas/media/progress` | 工具 `canvas_media`，进度走 MCP progress |
| `_monkeyai/design/canvas/changed` `jury/changed` | `monkeyai-canvas` 的通知 `notifications/monkeyai/canvas/changed` `…/jury/changed` |
| `_monkeyai/design/catalog` `catalog/detail` | 工具 `design_catalog_list` `design_catalog_detail`，不需要会话 |
| `_monkeyai/session/design/style-decision` | 工具 `design_style_decision` |
| `_monkeyai/session/design/action` 与 `DesignProvider` | 删除：`DesignProvider` 在生产环境没有接入（`runtime/index.ts` 不传它） |
| `_monkeyai/design/canvas/preview/requested` `preview/resolve` | 删除：截图由设计能力调 `monkeyai-render` 完成（第 6 节） |
| 会话 meta 的 `design: DesignTaskState` | 设计能力的 MCP resource `design://session/<id>/state`，变更有通知；runtime 只存创建时的负载 |
| `_monkeyai/session/browser/state` `operation` `artifact` 与 `browser/changed` | `monkeyai_browser` 的工具 `browser_state` `browser_operation` `browser_artifact` 与通知 |

`packages/protocol/src/methods.ts` 删掉上述 16 条，方法表回到"全部由 runtime 实现"，`methods.test.ts` 的一致性断言不用改。`web/entities/design-canvas/store.ts` 里对 `connect()` 与 `M.designCanvas*` 的调用换成 MCP 客户端，store 的状态模型不动。

### 4.7 新建设计会话的流程

```
renderer                       design-provider（MCP）              runtime
  │ design_catalog_list ───────▶│                                     │
  │ design_init {cwd, selection}▶│ 建 .monkeyai/design/<canvasId>/     │
  │ ◀─ {canvasId, localDesignPath}│ 写 canvas.json、DESIGN_TASK.md      │
  │ session/new {cwd, _meta.capabilities.design: {canvasId, …}} ──────▶│ 按清单组装
  │                              │◀─ capability/session preparing ─────│
  │                              │ 补写 design-context.json 的 sessionId│
  │                              │                                     │──▶ 引擎 createSession
  │                              │◀─ capability/session active ────────│
  │ ◀──────────────────────────────────────────────── session/new 结果 ─│
```

`design_init` 承担现在 `prepareDesignTemplate` 与 `initializeDesignTask` 的全部工作，只是不再需要 `engine.prepareSession()` 预生成会话 id：`DESIGN_TASK.md` 本来就不含会话 id，`design-context.json` 里的 `designSessionId` 在 `preparing` 时补写。画布选区作为附件、画布节点作为上下文：界面向 `monkeyai-canvas` 要 `canvas_selected_sources`，拿到工作区相对路径后拼成 `file://` 交给现有的 `_monkeyai/session/queue`；替代 `session-manager.ts:1425` 与 `canvasNodeReferences`。

### 4.8 TS 阶段的落地

代码在 `runtime/capabilities/`（`registry.ts` 注册表，`sessions.ts` 编排与生命周期，取代 `server/host-resources.ts`）、`runtime/http/capability-proxy.ts`（`/cap`）、`main/capabilities/`（main 作为能力进程）与 `main/browser/capability.ts`（浏览器清单）。与上文的出入：

- **生命周期多了 `creating`、`closed` 与 `stopped` 字段。** 阶段是 `creating | preparing | active | stopped | resumed | closed | released`（`creating` 见 6.1）；`closed` 是会话关闭（不删记录），`released` 是删除。请求里带 `stopped`（本轮已取消）与 `servers: { <服务名>: { enabled, tools } }`，模式或模型变化按当前阶段重发。收放规则沿用 `HostResources`：`preparing` 只收窄；从未打开过访问的会话，能力不应答只记日志；打开过的必须得到应答，否则失败关闭。
- **引擎重启走 `_monkeyai/capability/reset`。** runtime 清掉所有会话的访问记录，请求每个 lifecycle 能力；能力换凭据、重新 `register` 后应答，runtime 等到应答才装配会话。没应答的能力标 `capability_unresponsive`，重新注册即恢复。
- **界面专用的服务单列。** 浏览器能力给界面的工具（`browser_state`、`browser_operation`、`browser_artifact`）与通知 `notifications/monkeyai/browser/changed` 放在 `monkeyai_browser_ui`（`agent: false`，有 MCP 会话、能经 SSE 推通知），不和引擎的 `monkeyai_browser` 混在一起：引擎那条是无会话的，界面那条要会话和通知。
- **能力进程在 `initialize` 声明 `_meta.role = 'capability'`。** 审批与提问不投给它；它照样收广播（main 订阅 `_monkeyai/session/deleted`）。
- **会话头只给点名的能力。** `X-MonkeyAI-Session-ID` 只加在 `_meta.capabilities` 点名的能力的服务上；`auto` 能力（浏览器）照旧从工具调用的 `_meta` 取会话，免得每个新会话多一次热更新。点名能力的会话在 `session/new` 时先经 `session/generate_id` 拿到 ID。
- **设置页与资源快照。** `hostCapabilities.browser` 改为 `capabilities: { [id]: { available, reason?, servers, auto } }`；`_monkeyai/capabilities/list` 与 `changed` 也带 `available`、`reason`。原因码是 `capability_unavailable`、`engine_not_started`、`mcp_name_conflict`、`capability_unresponsive`。
- **渲染能力。** `main/capabilities/render.ts` 注册 `monkeyai-render`（`agent: false`，没有 `session` 段），工具 `render_html { session_id, path, html, width, height } → { data_url }`，只经 `/cap` 给界面和之后的 design-provider 用。它是无会话的回环 MCP 服务（`startLoopbackMcp`）：每次请求核对随机 bearer，拒绝带 `Origin` 的请求，浏览器页面不能绕过 runtime 直连。
- **`/files`。** grant 是 `会话 ID.过期时间.签名`，签名密钥每个进程启动时随机生成，runtime 重启后旧地址全部失效；有效期默认 12 小时、最长 24 小时。文件通过同一工作区 `os.Root` 预检和打开；`Root.Lstat` 从句柄取得身份，避免 Windows 的延迟路径查询。打开后核对身份与最新大小，拒绝被替换的文件；末端符号链接拒绝，父级链接遵循 Root 的根内相对链接规则。只认已知的媒体、网页与文档类型；媒体流式交付，非媒体上限 200 MiB。HTML 带禁止联网、提交表单与嵌套的 CSP（它与 runtime 的 API 同源）。`workspace/publish` 发布的页面只放内存，单页 2 MiB、每个进程最多 64 页，会话删除时一并丢掉。
- **一次性会话。** `_meta.runOnce` 要求 `_meta.model` 和一个真实存在的目录，默认免审批（没有人能应答），只装 `_meta.capabilities` 点名的能力、不装 `auto` 能力与账号资源；增量只发给创建它的连接，连接断开时没跑完的一并取消删除（`server/one-shot.ts`）。

## 5. 宿主（main）

**桌面客户端只执行当前账号的定时方案。** 从 A 切到 B 时，宿主先停止 A 的运行时，确认退出后才启动 B。A 不会退出登录，方案和记录保留在原账号目录。正在执行的任务可能中断。

重启客户端只启动当前账号，不扫描其他账号的方案。切回原账号时复用其数据目录，错过的排期按原有离线规则处理；已经领取但结果不确定的任务不会重新派发。

当前账号进程意外退出后，桌面会自行重试，不依赖页面重连。切走后不再重试该账号。

桌面记录子进程 PID。启动后 20 秒仍在等待 ready 时，桌面独立记录一次等待时长和距上次收到 stderr 的时长。若尚未收到 stderr，记录 `stderr=none`。退出日志保留退出码与信号。

前台到 90 秒仍未就绪才回收原进程，确认退出后按当前账号的退避策略重试。切号时立即请求旧进程退出，3 秒仍未退出则强杀，再等最多 3 秒返回连接结果。超时不等于已退出：即使旧进程尚未报告就绪，也必须等到真实退出才启动新账号。工作台等新账号连接成功才允许操作。

runtime 向 stderr 记录 init、账号锁、证书配置及本机 HTTP 握手进度。服务初始化分别记录 PTY 后端选择与探测、VT 检查、RPC 注册、后台上报、资源编目和远程设备服务。进入证书配置后，若仍未就绪，runtime 在第 5 秒和第 30 秒分别采样。启动栈仅记录函数名和行号。

| 现在 | 之后 |
|---|---|
| `runtime.ts`：`utilityProcess.fork`、`MessageChannelMain`、HostLink 消息分发 | 只剩拉起 `monkeyai-runtime serve`、读 stdout 状态行、`restart-policy.ts` 的退避与熔断、`getRuntimeEndpoint` IPC ✅（二进制位置见 `runtime-bin.ts`：打包后 `Resources/bin/`，开发时 `resources/bin/<os>-<arch>/`，`MONKEYAI_RUNTIME_BIN` 可覆盖） |
| HostLink：`init`、`token`、`gateway/save`、`browser/request`、`browser/changed`、`session/deleted`、`logout` | `init` 变成启动时经 stdin 给的一行 `{serverUrl, userId, deviceName, dataKey, token, clientVersion, platform, webOrigin}`（`token` 是本机 HTTP 面的；ready 行带 `version` 与 `port`）；其余都没有了 ✅。停止时关 stdin（runtime 视同宿主离开）并发 SIGTERM，10 秒不退强杀 |
| `browser/setup.ts` 的 `activateBrowserRuntime`、`handleBrowserHostRequest`、`setBrowserRuntimeNotifier` | main 作为 ACP 客户端 `register` 浏览器能力；`BrowserService.register/revokeSession/resetEngine` 由 `capability/session` 驱动；`state/operation/artifact` 变成 MCP 工具 |
| `html-preview-host.ts` 的 `render()` | 作为能力 `monkeyai-render` 的工具 `render_html { html, width, height }` 暴露；隐藏窗口的实现不变 |
| `workspace-host.ts` 的 `sessionWorkspace()` 读 `meta.json` | 向 runtime 请求 `_monkeyai/session/workspace { sessionId } → { cwd }` |
| `preview-http.ts` | 删除；演示文稿预览经 `_monkeyai/workspace/publish { sessionId, path, content }` 拿到 `/files` 下的签名地址 |
| `accounts.ts`、`oauth.ts`、`credentials.ts` | `accounts.json` 只留账号索引；登录改为运行 `monkeyai-runtime login`（`runtime-cli.ts`）；凭据由 runtime 保管（第 7 节）✅：`oauth.ts`、`oauth-page.ts` 删除，`credentials.ts` 只剩数据密钥的 safeStorage 封装 |
| `setSessionDeletedListener` | main 的 ACP 客户端订阅 `_monkeyai/session/deleted` |
| 终端 | Web 入口使用目标 runtime 的 ACP 与独立 WebSocket；旧宿主 IPC 和 Node 绑定已删除，发行验证待完成 |
| 内嵌浏览器视图、HTML 预览视图、附件路径、原生对话框 | 不变，仍是宿主 IPC |

main 的 ACP 客户端用 ACP SDK 的 `createWebSocketStream`（Electron 主进程自带 WebSocket），连接建立后 `initialize`，再注册两项能力；runtime 重启后重做。

## 6. 设计能力（design-provider）

`apps/design-provider`，现有文件整体搬入：`runtime/media/*`、`server/design-canvas.ts`、`server/canvas-mcp.ts`、`server/design-catalog.ts`、`server/design-task.ts`、`server/design-template.ts`、`server/design-preview.ts`、`store/design-canvas.ts`、`store/media.ts`、`builtin/design-expert-resource.ts`、两份目录 JSON。共 3,409 行生产代码、约 1,900 行测试，runtime 里的 `sharp` 与 `@neplex/vectorizer` 全部随之离开。

要改的接缝：

| 现在依赖 runtime 内部的点 | 之后 |
|---|---|
| `DesignCanvasService` 与 `MediaArtifactStore` 从 `SessionStore` 取 `cwd` 和 `design` | 从 `capability/session` 的 `cwd` 与 `capability` 负载取，按会话缓存 |
| `MediaService.resolveModel` 从 `ConfigSync` 取图片模型、网关地址和调用密钥 | 特权方法 `_monkeyai/gateway/image-model → { baseUrl, apiKey, model }`；密钥只给本机特权连接 |
| `MediaMcpServer` 的 `userPrompt` 回调读会话存储里的用户消息 | 现有 `_monkeyai/session/messages` |
| `DesignPreviewCoordinator` 广播截图请求，客户端读文件、内联资源、调 `host.htmlPreview.render` | 设计能力自己读文件、内联资源与内置字体（`web/entities/design-canvas/html-artifact.ts` 与 `composite-preview.ts` 搬过来），调 `monkeyai-render` 的 `render_html`。先答先得的竞态随之消失 |
| `runCanvasLayerAgent` | 4.5 节的一次性会话 |
| `canvas-mcp.ts`、`media-mcp.ts` 手写的 streamable HTTP | 换 `@modelcontextprotocol/sdk` 的服务端，才有给界面的通知与进度 |

进程由 main 在应用启动时拉起。Linux 使用随包 Node 24.22.0，其他平台使用 `utilityProcess`；`{httpBase, token}` 经 `postMessage` 传入，不走环境变量。sharp 通过 imageProcessing 按需加载；预检不通过时返回结构化能力错误，详见 [sharp 可选图像能力技术方案](SHARP-OPTIONAL-CAPABILITY-PLAN.md)。runtime 重启后它重新连接并重新注册。将来服务器上的 runtime 若要设计能力，同一份代码随 Node 一起部署，或者改写。

### 6.1 TS 阶段的落地

代码在 `apps/design-provider`：`capability.ts`（清单、生命周期、四个 MCP 服务（含私有命令服务））、`sessions.ts`（会话上下文）、`ui.ts`（界面工具）、`layers.ts`（自动分层）、`preview/`（截图）、`canvas/`、`media/`、`catalog/`、`task/`。能力进程共用的连接与 MCP 服务端在 `packages/capability-kit`（main 的浏览器与渲染能力也用它）。main 侧是 `main/design-provider.ts`。与上文的出入：

- **新会话不走 `design_init`，走生命周期的 `creating` 阶段。** 界面只发一次 `session/new { _meta.capabilities.design: <选择> }`。runtime 拿到会话 ID、建好默认工作区之后、引擎建会话之前，请求点名它的 lifecycle 能力 `phase: 'creating'`（最多等 120 秒）；设计能力在这里校验选择、下载并校验模板、建画布、写 `design-context.json` 与 `DESIGN_TASK.md`，应答 `{ payload: { canvasId, localDesignPath } }`，runtime 浅合并进会话负载后再装配引擎配置（任务说明是规则 `${cwd}/${capability.localDesignPath}/DESIGN_TASK.md`）。这样普通对话的默认工作区也能直接建设计会话，`designSessionId` 从一开始就是真会话 ID。能力报错时原因原样带回（如“模板版本已变化”）；点名的能力不在线时 `session/new` 以 `capability_unavailable` 失败，不建出缺能力的会话。
- **runtime 补的通用支持。** 清单 `provides.experts` 由 `ResourceLibrary` 从能力给的本机目录读出、校验（专家包要求的工具与服务必须是这项能力提供的）并发布；能力下线（崩溃、重启中）期间沿用它最近一次在线时的专家包，用它的会话照常能对话，只是没有这项能力的工具，能力自己注销才撤下（runtime 重启后要等能力重新注册，这个空档里设计会话发消息会报专家不可用）；profile 的 `expert` 压过会话自己选的专家；新增 profile 字段 `restrict_servers`（会话里别的服务若开放了 `match` 的全部工具就只留 `whitelist`，设计会话据此收窄 OhMyDesign 连接器）；点名了清单里没有的 profile 什么都不装，新建会话时以 `unknown_capability_profile` 拒绝；能力规则的版本是文件内容的摘要（引擎按 path+version 记规则并核对内容，`DESIGN_TASK.md` 在选完风格后会改写，版本不跟着变引擎就把它丢了）；预加载只保留配置里真开放的工具；能力换了进程重新注册时，生命周期从头补发给新进程；建会话在 `creating` 之后失败（别的能力拒绝、引擎建不了）时，准备过的能力收到 `released`；本次新建的默认工作区在引擎还没碰过它时连能力写进去的文件一起删，引擎写过文件就保留、只删空目录。
- **界面服务叫 `monkeyai-design`。** 引擎用的 `monkeyai-canvas`、`monkeyai-media` 无会话，按 `X-MonkeyAI-Session-ID` 区分会话；界面用的单独一个服务，有会话、应答走 SSE。工具与原来的 ACP 方法一一对应、参数同形：`design_catalog`、`design_catalog_detail`、`design_state`、`design_style_decision`、`canvas_get`、`canvas_apply`、`canvas_select`、`canvas_selected_sources`、`canvas_import_image`、`canvas_update_html`、`canvas_html_image_media`、`canvas_media`。通知是 `notifications/monkeyai/canvas/changed`、`…/canvas/jury`、`…/design/state`；分层进度是 `canvas_media` 的 MCP progress（`message` 为阶段名）。界面的能力客户端只在 MCP 会话失效时重发请求，执行过的改动不重试；订阅连不上按退避重试。旧客户端断开到新客户端连上之间推来的通知收不到：每换上一个新客户端，能力客户端就告诉订阅者补读（`web/services/capabilities` 的 `resync`），设计会话页面据此重新读画布（`canvas_get`，读的同时已经到了更新的就不覆盖）与 `design_state`，再把界面的选区经 `canvas_select` 交回设计能力。
- **设计状态。** runtime 只存创建时的负载；风格选择写在画布目录的 `design-context.json`，界面打开设计会话时要一次 `design_state`，变更经通知推送。没有用 MCP resource：现有界面要的就是一份 `DesignTaskState`。`DesignProvider`（OhMyDesign Host API）与 `_monkeyai/session/design/action` 删除，生产环境本来就没接。
- **画布选区附件。** 发消息时界面向设计能力要 `canvas_selected_sources`（`{ name, uri, canvasNodeId }`），作为普通附件交给 `_monkeyai/session/queue`；`QueueInputAttachment` 多了 `canvasNodeId`。runtime 对消息里的画布节点引用只校验形状。
- **截图。** 设计能力读画布文件、内联资源（`hydrateHtmlAssets` 挪到 `@monkeyai/protocol/html-artifact`，界面和它共用；合成预览搬进 `preview/composite.ts`），经 runtime 的 `/cap/monkeyai-render/mcp` 调渲染能力。`host.htmlPreview.render` 与 `_monkeyai/design/canvas/preview/*` 删除。
- **一次性会话的工具调用。** 分层 Agent 的会话头是一次性会话自己的 ID，设计能力把它映射回主会话：读写主会话的画布，画布改动按主会话通知界面，媒体进度交给发起分层的那次界面调用。
- **其他。** `_monkeyai/gateway/image-model` 只对 `_meta.role = capability` 的连接开放（带 Origin 的页面连接不能自称能力进程，`initialize` 以 `capability_role_not_allowed` 拒绝，网关密钥到不了 renderer）；`_monkeyai/session/workspace` 多返回 `model`、`supportsImages` 与 `capabilities`，能力进程重启后凭它找回会话上下文（自动分层据此拒绝不能看图的模型）。旧版本存在 `meta.design` 的设计会话，读取时迁成 `capabilities.design`。sharp 在收到宿主预检通过且需要像素操作时加载。首次检测合并到同一 Promise，图片状态独立于整个设计服务的就绪状态。设计能力崩溃后 main 按和 runtime 一样的策略重启（1 秒起、最长 30 秒退避，连续 5 次起不来就熔断，一分钟后再试）；它的输出在日志里标为 `design`。引擎重启换凭据后，旧凭据再认 30 秒，界面经 `/cap` 的调用在 runtime 换上新清单前不会被拒。
- **能力进程重启后的已知限制。** 进程里的东西会丢：画布选区（界面的通知流接回新进程后自动交回）、Logo 模板去重记录（退回模型给的 `exclude_ids`）、正在跑的自动分层（一次性会话还在引擎里跑，但它的工具调用在新进程里找不到主会话而失败，界面那次调用已经报错）。引擎侧，正在跑的设计会话里预加载的画布与媒体工具会退成"需要 ToolSearch/ToolLoad 才能用"：引擎断开重连一个 MCP 服务后不再提升预加载工具，runtime 也没有在 `session/resources/update` 里补发预加载列表的字段；新会话不受影响。渲染截图按 `/cap` 调用时刻的当前账号归属预览分区，切换账号的瞬间可能落到另一个账号的分区。

引擎媒体工具把每次 MCP 调用的取消信号绑定到独立的 MediaService。上传、提交、轮询和下载共用该信号，保存产物前再次检查；不会把信号写到共享服务上。Go 引擎取消 HTTP 请求后，回环 MCP 服务关闭该请求并触发取消。同会话的其他工具调用继续使用自己的信号。

这只终止本地请求等待和取消后尚未开始的保存。外部网关已经受理的生成任务可能继续；已开始的文件写入和原生图像计算不承诺回滚或立即结束。

## 7. 身份

runtime 提供 `login`、`serve`、`logout`、`status` 和 `version`。下表描述既有 Desktop 与 `--profile-dir` 回环登录；无 Desktop 的 `--state-dir` 模式见第 7.2 节。

产品 CA 的公共证书唯一存放于 `apps/runtime/internal/serverhttp/ca.crt`，随 runtime 二进制嵌入。`login` 依据登录输入绑定服务端完整 HTTPS 源；托管 `serve` 读取宿主 init，独立启动读取已保存账号；`logout` 依据已保存凭据或安装账号限定来源。产品 CA 不加入默认根池，仅同源请求启用兼容；其他主机、端口、第三方模型与资源沿用系统验证。服务端证书仍校验链、有效期和用途，仅产品 CA 可兼容名称不匹配。浏览器授权成功只代表授权码回到回环端口；token 兑换和用户查询仍由 runtime 验证，证书失败返回 `certificate_untrusted`。

桌面宿主请求逐跳核对完整来源；同源使用不可变服务器网络分区，其他来源使用系统验证分区。本机和设备工作台在 `certificate-error` 中核对 HTTPS/WSS 完整来源，仅未知根或名称不匹配才调用 `monkeyai-runtime verify-certificate` 离线验链。该子命令仅使用内置 CA，省略名称匹配，远端链不能新增信任根。切换服务端时暂停兼容并关闭旧连接，保留 IndexedDB 和 localStorage；迟到验证不能恢复旧信任。工作台不使用会缓存信任结果的分区级覆盖。浏览器与更新不安装兼容回调。子命令超时或验证失败保留拒绝结果。

模型与普通 MCP 请求由 OhMyAgent 直接发起。runtime 通过 stdio JSON-RPC 原样发送模型 `base_url`、MCP `url` 和请求头，不为它们创建出站代理、探测证书或改写 SSE。创建与恢复使用 `session/create`，资源更新使用 `session/resources/update`；MCP 配置位于 `params.resource_config.mcp_config.servers`。

会话知识库使用独立 `knowledge_base_ids`，缺省或空数组不启用。执行端 `/knowledge/mcp` 验证独立会话凭据，并从服务端 tools/list 发现顶层 kb_id/kb_ids 范围规则。调用前检查选库；列表和标签通过同一 gateway 的 kb_get 实时读取所选集合，依赖未启用或请求失败时不回退 OAuth REST。工具执行统一使用 GatewayKey；OAuth 详情查询只供选库预检。创建库不自动扩大范围。正文插图与原件导入在模型侧使用 source_path，runtime 按绑定的会话工作目录校验并读取文件，在执行端编码 Base64 后调用同名上游工具。普通调用及服务端回执由 HTTP 代理转发到配置地址，不新增后端入口。未知范围工具与未知协议方法拒绝执行；符合既有范围约定的新工具无需增加 runtime 业务名单。工作目录或配置变化、停用或关闭取消旧调用并撤销凭据。入口保留 Host/Origin 检查，不接受宿主总 token；代理禁止重定向和业务重试，本地请求最多 64 MiB。出站请求与响应可容纳 100 MiB 原件的标准 Base64 和 64 KiB 信封。范围契约、传输限制、REST 路由适配及验收边界见 [知识库 MCP 代理与范围约定](KNOWLEDGE-MCP-PROXY.md)。

`engine.ModelConfig` 和 `engine.MCPServer` 支持 `tls_insecure_skip_verify`，`false` 时不序列化。`serverhttp` 仅记录选定服务端已完成请求的产品 CA 验证结果。模型目录与服务端连接器只为同源地址自动下发 `true`；证书过期、调用方拒绝证书或换成其他 CA 时撤销记录。旧连接此后返回的响应不能恢复旧记录。取消、超时与网络故障不提供新证书，不撤销已有记录。不新增探测请求，不持久化记录。本机 MCP 只使用用户的显式配置；连接测试默认不继承服务端 CA，与 OMA 独立进程一致，编辑保存保留开关。

控制面、模型与 MCP 网关共用 HTTPS 源时，目录同步请求提供上述验证依据。不同主机或端口不继承兼容；尚未被 runtime 验证的独立网关保持标准校验。锁定 OMA 已支持模型与每台 MCP 服务的独立开关。私有 HTTPS 的 HTTP、SSE、回退、工具调用和取消已通过真实引擎集成回归，契约见 [MCP insecure 要求](OHMYAGENT-MCP-INSECURE-REQUIREMENTS.md)。

runtime 的 CA 信任不会传入 agent。引擎 insecure 会跳过后续连接的证书链和名称校验；runtime 的先前验证不能保证引擎连接时服务器没有换证，也不约束引擎的重定向。插件或 stdio MCP 子进程的独立请求使用各自的 TLS 配置。

Go 在选定 HTTPS 来源的同一次握手中先用产品 CA 离线验链。若未通过，再用原信任根按服务器名验证。使用 IP 访问时，系统信任路径仍核对 IP SAN。连接复用直接发送 HTTP 请求，新连接重新验链。跨来源跳转沿用系统信任。HTTPS 代理按代理自身名称与原信任根验链，CONNECT 由 net/http 执行。自定义 TLS 验证回调能读取已验证的链。选定来源的 HTTP 响应中，Go 的原生 `TLS.VerifiedChains` 字段可以为空。

桌面登录命令记录 `verify_start`、`verify_done` 和 `authorize_sent` 的 `login_elapsed_ms`。验链完成时另记信任路径、成功状态及验链耗时。OAuth 发现日志的 `elapsed_ms` 是本次 HTTP 请求及文档读取耗时。请求中途取消或超时也记录耗时。桌面主进程的 `[auth] authorize delivered elapsed_ms` 从登录请求入队前计时，截止到授权链接经 IPC 发给页面，包含子进程启动耗时。

`monkeyai-runtime certificates` 导出相同的公共 CA。桌面通过 init 交付 CA，通过 runtime 消息交付当前服务端地址。设计进程只为该完整来源创建带产品 CA 的 Undici 连接池；第三方目录、Logo 预览、媒体和跨来源跳转保留 Node 默认信任。切换服务端或断开时销毁旧池。OpenSSL 验证链、有效期与用途，名称兼容仅限产品 CA 直接签发的叶证书。没有账号级证书开关，也不修改系统信任库。

鸿蒙的 `/etc/resolv.conf` 位于系统分区，内容是出厂预置的公共 DNS，应用改不了也刷新不了；runtime 与 ohmyagent 都是纯 Go 解析器（关闭 CGO），只读这个文件，因此解析不了内网域名，而 Chromium 走 netmanager 的实时配置照常可用。桌面主进程因此在拉起子进程前组装两级解析环境，两者都随环境变量下发：

- `MONKEYAI_DNS_SERVER`（根本解法）：`netdns.node` 用 `OH_NetConn_GetConnectionProperties` 的 `dnsList` 读出系统实际在用的 DNS 服务器（需要 `ohos.permission.GET_NETWORK_INFO`），子进程据此替换 `net.DefaultResolver` 的上游。`Resolver.Dial` 只能换拨号器、不能换地址，所以这层忽略回调收到的地址直连宿主给的服务器；两个程序里的 `http.Transport` 都没设 `Resolver`，改默认值一次覆盖所有既有与新增的客户端——模型网关、MCP 等任意域名都因此能解析。
- `MONKEYAI_SERVER_ADDRS`（兜底）：`host=ip[,ip][;host=ip…]`，用 Chromium 的解析器（`session.resolveHost`，node:dns 兜底）先解析服务端主机名，按 60 秒缓存、IPv4 优先。DNS 服务器连不通时至少服务端那一台还能连上；runtime 只对表内那一台主机改写拨号目标，TLS 的服务器名仍来自请求 URL，证书校验与来源固定都不受影响。

任一层取不到就只是少一个变量，子进程行为与之前一致；`netdns.node` 的原生返回码（`201` 表示缺权限）与解析器来源都进日志。登录发现的 DNS 失败日志里 `override=` 标出第二层是否生效，`nameservers=` 显示 `/etc/resolv.conf` 的旧值，便于区分「设备解析不了」与「兜底没启用」。

外部浏览器的授权与证书信任由用户自行处理，不纳入本功能的实现与验收。服务端需要换用该 CA 签发的服务器证书，旧的独立自签名证书不会因此受信。当前内置根的 pathlen 为 0，服务器证书必须由该根直接签发；客户端允许这类证书的 SAN 与实际地址不匹配。多个部署共用证书及私钥时，证书无法区分具体部署。轮换根证书时先发布包含新旧根的客户端，再换服务端证书；当前内置资源只有一份 CA，扩展为多根时需同步桌面与设计进程的 PEM 解析。

| | desktop 托管 | 旧直接 CLI（--profile-dir） |
|---|---|---|
| 数据密钥 | main 生成、safeStorage 保管（`accounts.ts` 的 `getDataKey`），启动 `serve`/`logout` 时随 init 行、`login` 时随 save 行经 stdin 一次性给出 | 同样经 stdin 的 init 行给；不属于 --state-dir 安装模式 |
| 登录 | main 运行 `monkeyai-runtime login --server <url> --no-browser --lang <zh-CN\|en-US>`，写完 stdin 的 init 行（`{"type":"init"}`，这时还不知道登录的是谁，不给目录和密钥）后一直拿着 stdin（关闭即取消）：runtime 起回环回调，stdout 打出 `{"event":"authorize","url":…}`，main 用系统浏览器打开；授权完成后打出 `{"event":"user","user":…}`，main 据此定下 profile 目录（新账号按用户 ID 建，旧账号复用）与数据密钥，写一行 `{"type":"save","profileDir":…,"dataKey":…}`，runtime 落盘后打出 `{"event":"done","user":…}`；失败打出 `{"event":"error","reason":…}`（退出码 0/1/2，`reason` 只有错误码）。save 行之前取消会撤销已拿到的 token；save 行写出之后只剩本机落盘，不再打断。`--user <id>` 限定登录的必须是这个用户，登成别人就以 `user_mismatch` 失败并撤销新 token（desktop 不传它：登录的是谁就切到谁，账号按用户 ID 对回） | 同一条命令带 `--profile-dir <dir>`：init 行里给 dataKey，授权完直接落盘，不等 save；不带 `--no-browser` 时 runtime 自己打开系统浏览器，或照 stdout 的地址粘贴 |
| 凭据 | `<profile>/credentials.enc.json`：用数据密钥封装的 refresh token、access token、网关调用密钥；格式沿用 `runtime/crypto.ts` 的 AES-256-GCM 信封 | 同左 |
| 续期 | `serve` 在 access token 到期前 5 分钟刷新 | 同左 |
| 退出 | `_monkeyai/auth/logout`：撤销网关密钥（`internal/sync` 的 `RevokeKey`）与 token，删除凭据文件；main 再更新账号索引 | `monkeyai-runtime logout --profile-dir <dir> [--server <url>]`，stdin 的 init 行给密钥 |

现有 Desktop 和 `--profile-dir` CLI 沿用 PKCE 回环回调和已有授权端点，公开客户端仍是 `monkeyai-desktop`。二期独立授权模块见第 7.2 节。发现响应声明 scopes_supported 时，runtime 在新登录中显式申请本版 Desktop 所需且受支持的权限，清单见[远程访问授权](REMOTE-RUNTIME-BACKEND.md#身份与权限)。旧服务端未声明这些权限时保留默认授权；刷新旧 token 不扩大范围。main 不再持有 token；renderer 仍只拿本机连接 token。

新登录在打开浏览器前完成权限发现。直接 404 或有效文档未声明权限时保留兼容；同源跳转返回有效文档也可继续。网络、正文传输中断、408、429 和 5xx 最多尝试三次。重试等待可取消，并遵守不超过五秒的 Retry-After；等待超限则直接报错。响应必须是完整且不超过 64 KiB 的单份 JSON。其他错误、跳转后的 404 和无效端点或权限声明均返回 `oauth_discovery_failed`，不发起授权或改写凭据。证书校验失败返回 `certificate_untrusted`，不进行网络重试。日志记录状态、原因、申请的已知权限和 token 响应中的已知权限，不记录凭据或服务端任意文本。已有凭据的刷新与撤销继续保留约定端点回退。

安装包声明 `monkeyai` 系统协议。macOS/Windows 开发版使用独立的 `monkeyai-dev`。主实例在启动时注册所属协议，并在 ready 前监听 macOS 的 `open-url`；Windows/Linux 复用 `second-instance` 恢复窗口。冷启动由正常启动流程创建窗口。

协议可用时，desktop 为登录子命令增加 `--desktop-return <url>`。地址只允许 `monkeyai://open` 或 `monkeyai-dev://open`。回调页显示“授权完成”，尝试一次对应链接，并提供“打开 MonkeyAI”按钮及浏览器确认提示。用户取消提示后仍可点击按钮重试。链接只恢复窗口，不携带 code、state 或 token。OAuth 继续使用原有回环回调；登录完成仍以凭据保存及宿主账号索引更新为准。

macOS 的 `pnpm dev` 先复制 Electron 到工程内的 `.cache/dev-electron/`，添加开发协议声明和当前工程入口，再签名、注册并启动。可执行文件仍名为 Electron，因此 `app.isPackaged` 保持 false；账号名称、数据目录与热重载行为保持不变。该缓存不进入安装包。Windows 开发协议携带工程路径；Linux 开发版未配置独立 `.desktop` 入口，保留无协议时的窗口恢复行为。开发版不覆盖安装版的系统协议。独立 CLI 默认不提供桌面链接。回调错误页也不触发唤起；页面清除地址栏查询参数，并禁止缓存和 Referer 传递。

### 7.1 落地

登录在 Go 内核的 `internal/identity`：`login.go` 执行授权码流程，`login_page.go` 渲染回调页，`discovery.go` 发现端点与权限并区分新登录和已有凭据的失败策略，`oauth.go` 发送 token 请求，`credentials.go` 封装凭据文件，`identity.go` 协调并发刷新、重新登录和退出。main 这边是 `runtime-cli.ts`（拉起 `login`/`logout` 子命令、按事件行推进）与 `accounts.ts`（账号索引、profile、数据密钥）。TS 阶段 main 自己登录、再经 `init.credentials` 交接的做法已经退役：`auth.json` 只剩登录态、用户、服务器与数据密钥。旧版本暂存在里面的 token 与网关密钥在升级后第一次拉起 runtime 时经 `init.credentials` 交接给它（它封进 `credentials.enc.json`），runtime 就绪后 main 才从 `auth.json` 去掉，没就绪就留到下次；账号一直算登录着，不用重新登录。

- **登录。** 第 7 节表里的流程：main 在 `user` 事件之后才知道登录的是谁，这时按 `resolveAccountId` 定下账号（新账号的 profile 按用户 ID 建），已有账号换了地址就先停掉它的运行时（它连着旧地址），再把 profile 目录与数据密钥写成 save 行；runtime 落盘时保留同一台服务器上同一个用户的网关密钥，被顶掉的旧 token 顺手撤销。`done` 之后 main 改写 `auth.json`、更新账号索引。已注册系统协议的桌面实例由浏览器确认返回；协议不可用时直接恢复窗口。失败只有错误码：取消与超时是共享的 `login_cancelled`/`login_timeout`，其余由 main 按语言换成可读文案。runtime 报的 `reason`：`cancelled`、`timeout`、`invalid_server`、`network_error`、`oauth_discovery_failed`、`listen_failed`、`invalid_authorize_endpoint`、`missing_code`、`access_denied` 等服务端给的 OAuth 错误码、`invalid_token_response`、`http_<状态码>`、`me_<状态码>`、`invalid_user`、`user_mismatch`、`missing_profile_dir`、`profile_dir_unavailable`、`credentials_write_failed`、`login_failed`；协议本身不对时 `invalid_init`、`missing_data_key`、`invalid_save`（退出码 2）。main 自己补的：`runtime_unavailable`、`runtime_exited`、`runtime_killed`、`invalid_authorize_url`、`invalid_user`。
- **重新登录。** 同一地址重新登录、runtime 就绪时，main 经能力连接调 `_monkeyai/auth/credentials {server}`（只给 `_meta.role = capability` 的连接；`server` 必须是 runtime 正在用的服务器）让它重读凭据文件并入（`Identity.Reload`），立即恢复会话上报和设备核验，目录在后台刷新；正在跑的任务继续执行；runtime 没起来或没就绪就不管它——`serve` 在内存里没有 token 而要用 token 时会自己看一眼文件（login 可能刚写了新的一套），续期前也先重读。带 `tokens`/`gatewayKey` 的交接形式保留给独立运行与迁移。并入时两套 token 都在就留到期晚的那套，同一台服务器上已有的网关密钥保留，换了服务器的丢弃；凭据文件记着属于哪台服务器和哪个用户（`userId`），和 `init` 不一致的一律不用。
- **续期。** 每次要用 access token 时，离到期不足 5 分钟就先换新，并发的请求只换一次并共享结果与错误。调用方取消或超时只结束自己的等待；共享续期继续完成，发现与 token 请求各自有 15 秒 HTTP 超时，避免取消一个页面影响其他请求或丢掉已轮换的凭据。网络波动、限流或服务端故障时保留凭据：旧 token 未被 401 拒绝且还有 30 秒以上就继续用，否则控制面返回 `Status 0 / token_refresh_failed`，提示检查网络或稍后重试，不误报重新登录。refresh token 被明确拒绝（`invalid_grant`）才丢掉 token，控制面请求以 401 提示重新登录，已有网关密钥保留。网络恢复后的自动续期仍以 refresh token 有效为前提；若服务端已轮换但响应丢失，旧凭据再次被拒时仍需要重新登录。续期期间退出了登录，换来的新 token 也撤销。控制面以 401 拒掉 access token 时（服务端撤销了，或重新登录换了一套而 runtime 还没重读），runtime 把它当作已到期：先看文件、再续期一次，换到了就把那个请求重发一次；换来的一分钟内又被拒就不再换，401 报给客户端提示重新登录。OAuth 端点只缓存服务器明确答复过的发现结果，网络不通时退回的约定路径下次再问。日志只记错误码，不记 token 或服务端的错误描述。
- **退出。** main 的 `auth:logout` 先经自己的能力连接调 `_monkeyai/auth/logout`（最多等 10 秒）：runtime 用还有效的 access token 撤销网关密钥，删掉凭据文件，再撤销 refresh token 与 access token。runtime 没能确认（没起来、还在启动或退避中、超时）时，main 先停掉它（也取消退避中的重启，免得它起来后把凭据又写回去），再把数据密钥经 stdin 交给 `monkeyai-runtime logout --profile-dir <dir> --server <url>`：access token 快到期先续一次，用它删网关密钥，撤销两个 token，最后删文件（这个 profile 还有 serve 在跑、`runtime.lock` 被占时它报 `runtime_running` 退出，不抢）；main 再兜底删文件、改写 `auth.json`、更新账号索引。runtime 自己退出登录时若发现文件里还有一套 login 写的、它没采用的 token，也一并撤销。移除账号同样撤销 runtime 保管的凭据，再删本地数据。
- **serve、login、logout 经凭据锁协调。** 三个进程可以同时活着（serve 跑着时 login 写新凭据，退出登录时 logout 子命令替没起来的 serve 收尾），各自都是"读一眼文件、决定、写或删"。改写凭据文件前都拿 profile 里的 `credentials.lock`（`internal/filelock`，操作系统持有，进程没了即释放），锁内只做本机文件读写，网络请求都在锁外：serve 续期在锁外换 token，锁内再看文件，login 写了另一套就以文件为准、撤销续出来的那套；建网关密钥时同样先看文件，密钥加在 login 刚写的 token 上；login 在锁内读旧文件（保留同一用户的网关密钥）再写；logout 子命令先撤销，最后在锁内核对文件还是开头读的那份才删，期间一次新登录写进来的凭据留着。等锁最多 5 秒，失败即停止凭据事务，不绕过锁写入。serve 的启动、重读和 `Reload` 同样短暂持锁，以免 Windows 上读取文件阻止并发原子替换。main 这边，会写或删凭据文件的账号操作（登录、切到要重新登录的账号、退出、移除账号）在 `accounts.ts` 里排成一队：退出最后兜底删文件时，不会删掉一次并发登录刚写的凭据；排队中的登录被后来的操作取代就直接作废，不打开浏览器。
- **HostLink 没有了。** 启动是 stdin 的 init 行与 stdout 的 ready 状态行；会话删除由 main 的能力连接收 `_monkeyai/session/deleted` 广播。

### 7.2 二期独立授权与运行

`identity.AuthorizeDevice` 使用 `monkeyai-runtime`，按 [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628#section-3) 申请设备码并轮询。服务端必须声明设备授权入口、设备码 grant、device_grant 和所需 scopes；客户端核对 issuer，所有授权端点和用户验证地址必须与所选服务器同源，不跟随重定向。HTTP/HTTPS 沿用用户配置。

调用方提供安装 machine_id、执行公钥、设备资料和本次必需 scopes。展示回调只包含 userCode、verificationUri、可选完整验证地址、有效期和轮询间隔。兑换码和 token 保留在包内，不输出或持久保存。interval 缺省 5 秒；slow_down 每次增加 5 秒。设备码有效期有一小时上限，拒绝、过期、取消及网络失败结束本次流程，不自动申请新码或重放未知兑换结果。

成功回执须匹配 server_id、machine_id，带合法 grant_id，再以 access token 验证 `/api/v1/me`。回执中的 scope 仅作兼容记录，可省略。返回的 Session 尚未落盘；调用方保存成功后才能宣布授权完成，保存失败调用 Discard 撤销新 token。独立授权与 Desktop 凭据记录实际 clientId，旧文件缺省 Desktop；刷新与撤销使用所属 client，不共享凭据文件，授权族改变不继承原网关密钥。

`cmd/monkeyai-runtime` 已接通 `login --device-code --state-dir`、独立 `serve`、`status` 和 `logout`。`internal/installation` 保存机器标识、受限文件密钥来源和账号目录映射。独立模式的 OAuth 凭据放在 auth 目录，执行数据放在 data 目录，App 显式选择 RuntimeClientID 和 standalone 发布。设备授权申请与隧道证明使用同一安装执行公钥。

两种 serve 共用 App、回环 HTTP 与有界收尾。托管入口监听 stdin EOF；独立入口只由信号退出。安装锁阻止同时启动、登录或退出，执行目录另持有数据锁。status 核对进程锁和快照新鲜度，不能用 ready 或遗留快照宣称在线。

Linux 新增 bundledengine 与 deployment：前者校验并释放内嵌 OMA，后者选定已有日常用户，记录 systemd/manual 并串行调用既有授权命令；无 systemd 时由 run 前台启动，不创建系统账号。设备页从签名清单生成命令，下载路径不由 renderer 指定。隔离 Linux 已验证 systemd 安装、真实引擎、服务重启和卸载重装；manual 验证、正式发行与真实后端进度见 [STANDALONE-RUNTIME.md](STANDALONE-RUNTIME.md)。

上述步骤是开发联调。用户安装按 [Linux Server 安装设计](RUNTIME-INSTALLATION-PLAN.md)交付：安装器以选定的日常用户完成 login；systemd 模式随后启动服务，manual 模式返回绝对 run 入口，由操作者前台启动同一账号下的 serve。包级校验在启动前完成，运行与在线状态复用 status；保留 App 现有发布时机，不引入等待授权的服务宿主或本机管理协议。Desktop 原地接管另行交付。

## 8. 存储与数据归属

| 数据 | 主人 | 位置 | 变化 |
|---|---|---|---|
| 会话、投影、队列、草稿、偏好、项目 | runtime | `profiles/<账号>/runtime/`，格式不变 | 会话 meta 新增 `capabilities` 字段，去掉 `design` |
| 凭据 | runtime | `profiles/<账号>/credentials.enc.json` | 已落地；记着服务器与用户；main 的 `auth.json` 只留数据密钥与登录态，token 不经 main 的手（7.1） |
| 单实例锁 | runtime | `profiles/<账号>/runtime/runtime.lock` | S5；本机服务的地址与 token 不落盘（第 3 节） |
| 账号索引 | main | `accounts.json` | 不再含凭据 |
| 画布、资产、媒体产物、设计任务、评审 | design-provider | 工作区 `.monkeyai/design/`、`.monkeyai/media/` | 不变 |
| 浏览器记录与配对 | main | `profiles/<账号>/browser/` | 不变 |

`events.jsonl` 仍是唯一权威；`replay.jsonl` 升版本号可从原始事件重建，这是 Go 重写时的兜底。

## 9. 安全与故障

- 本机 HTTP 面：token、Origin、Host 三道校验；token 只在宿主与 runtime 之间传递，不落盘、不进日志；`/files` 用签名地址；`/cap` 不透传 runtime token；能力注册只接受本机连接。
- 密钥：托管数据密钥只经父子进程的 stdin 传递；独立数据密钥来自服务账号可读的受限文件；网关调用密钥只在 runtime 与它信任的本机特权连接之间流动，不进 renderer，不进引擎环境（沿用 `child-env.ts` 的过滤）。
- 故障边界：能力崩溃只表现为 `capabilities/changed` 里的状态与会话资源快照里的 `available: false`，对话不受影响；这正是[可靠性架构](RELIABILITY.md)第 4 节要求的"边界即故障边界"。引擎与 runtime 的监督策略不变。
- 能力依赖：`requires.capabilities` 缺失时该能力标 `degraded`，设计能力在没有 `render` 时截图工具返回不可用，agent 跳过视觉检查。

## 10. 远程接入怎么接

远程接入设计见[多设备会话与远程执行方案](REMOTE-RUNTIME-PLAN.md)。用户选择设备，runtime 在该设备上提供执行能力；Desktop 与其随包 runtime 共用安装身份。目标由 server/user/machine 定位，会话和工作区保留在原执行机器。

首期由在线 Desktop 托管 runtime 主动连接中转，同账号另一 Desktop 可查看、创建和继续旧会话。一个设备工作台固定一个执行设备。2026-10-21 起，侧栏选择其他设备默认在独立窗口打开；Desktop 以独立工作台页面绑定设备，同一页面可在不同窗口显示。控制端断线不取消已受理任务；目标 Desktop 真正退出会停止托管执行。独立前台运行与 Linux 安装已接通，安装按固定的 systemd/manual 模式托管或前台运行；其他平台的系统服务与 Mobile 后续交付。

账号资源、授权、分享与积分继续复用控制端本机 runtime 的服务端代理，不随执行设备切换。设备工作台读取目标会话、配置和资源就绪状态。主进程核验工作台来源与设备，端点、票据、文件引用及异步结果保持原作用域。

终端迁移已在当前工作树接线：PTY 的创建和生命周期归执行设备 runtime，界面负责输入和显示。旧 Desktop node-pty 与 IPC 已删除。终端增加独立数据协议；窗口布局调整本身不新增服务端协议。

[远程终端技术方案](REMOTE-TERMINAL-PLAN.md)定义正在实施的迁移：runtime 统一持有 Unix PTY、ConPTY 或 WinPTY，沿用设备票据和租约，并通过内存终端状态持续回答协议查询。VT 通过 Goja 执行锁定的 xterm 内核，客户端协商同一解析配置。创建、删除和退出共用准入约束，活动列表返回当前 profile 的占用实例。测试中转、本机升级路由和远程 ACP 白名单已接线，正式中转的隔离跨仓及校准链路并发回归通过；Windows、正式环境满载故障与最终包仍待验收。迁移不依赖 Agent 引擎的条件取消，也不移除 Win7 所需资源。

现有 ACP、MCP 与文件接口作为业务基础复用。客户端已实现设备身份与文件引用类型、Go 设备证明和双通道传输基础。runtime 在启动和重新登录时从已确认的 issuer 发现能力，按需执行只认证握手；设备种子与登记版本由原 profile 数据密钥封装，退出时取消在途绑定。只认证不建立业务隧道，旧服务器保持原本机行为。

访问断言与相对租约组件已进入 internal/access。独立远程 HTTP 入口要求签名与实时租约，App.ConnectRemote 校验目标及逐请求权限；本机角色在读取第一帧前登记。远程连接不能声明 capability，只有控制权限的远程观察者能接收审批。消息和公钥格式见服务端契约。

internal/remote 的 endpoint 已连接双 WSS/yamux 和反向控制 HTTP。控制流负责租约交换、心跳及撤销通知；数据重建不阻塞控制续租。Go 中转替身已签发真实访问断言，集成测试经此链路读取并修改 App 的原会话。

internal/remote 的 Service 已接入 App 生命周期，协调开关、条件撤销、控制断线重连和公钥刷新。宿主专用方法 `_monkeyai/device/remote/status`、`set`、`power` 分别提供状态、启停和休眠恢复。Desktop 设置经 main 调用，界面不取得长期凭据；账号、窗口或进程变化后丢弃迟到回应。托管运行时在退出登录前断开旧连接并保留开关。退出、凭据交接与重读串行。同一设备身份重登后用新凭据重验，凭据暂不可读时可在设备设置重试。休眠期间的刷新或重登会等到唤醒。已关闭时仅恢复身份，已开启时重新发布。发布被拒后身份绑定可独立重试。服务端已撤销时由用户显式恢复，恢复遇到网络故障仍保留重试入口。

控制端的设备目录与票据使用本机能力专用方法 `_monkeyai/devices/list` 和 `connect`。main 固定窗口目标并供给短期票据，普通轮换不更换 MCP 会话。远程窗口隔离浏览器分区，关闭窗口释放观察连接；尚未适配的原生 IPC 不允许落到本机执行。

internal/operation 已提供持久受理、并发去重与查询。普通 `session/new` 携带 `_meta.operationId` 时，任务使用 runtime 生命周期，先持久登记预分配会话 ID 再调用引擎。`_monkeyai/operations/get` 返回当前目标上的原结果或未知状态；同 ID 的参数冲突被拒绝。初始化只向身份已确认的连接声明已支持的方法，旧连接省略 operationId 时保持原调用行为。

队列 add、sendNow 已复用持久受理，记录稳定消息 ID 与简短回执。入队完成和模型执行完成分别表达；出队后重试不会重新加入消息，发送确认丢失不重放。成功应答读取当前队列。原队列调度位于 session/queue_dispatch.go，编辑和列表变更仍在 queue.go。上传引用接入前，远程队列附件与 prompt 中的 file URI 被拒绝，不能按执行端本机路径导入。

Web 根据可信端点目标和 initialize 的操作能力声明启用远程操作记录。提交先写入设备分区的 IndexedDB；重连查询原标识，不重放变更。界面消费后清理记录，创建中断时保留首次输入并提供草稿恢复。恢复组件校验执行目标、会话和消息标识，不能把另一目标的回应当作原操作结果。

审批与提问现在向会话控制端扇出，父会话观察者也可回答子会话交互。store/interactions 先保存交互，再持久受理首个答案。远程界面通过 `_monkeyai/session/interaction/answer` 提交版本化回答，answerId 同时作为操作标识；其他提示被撤回，确认丢失不再提交。旧 JSON-RPC response 仍可用。界面离开用 abandoned 标记放弃等待，多个请求按会话排队展示。

session/manager.go 只保留组装与会话索引。引擎事件、状态同步、配置、历史、生命周期、输入调度和技能准备已分拆到同包文件；职责和入口见该目录 guidelines.md。

单会话和批量删除也已接入持久操作，成功和部分失败结果保留到会话目录之外。带标识的删除不吞掉引擎或请求的默认工作区清理失败，重复操作返回原结果。客户端的恢复面板可以确认删除结果，已删除会话不再提供打开入口。

条件取消通过 `_meta.executionId` 绑定观察到的执行。runtime 使用引擎 cancelExecution 能力，传入 expected_execution_id；引擎在锁内匹配并取消，返回 matched/stopped。开发扩展与真实二进制验证见 [条件取消记录](research/CANCEL-EXECUTION-2026-10-13.md)。锁定引擎尚未更新；没有执行标识时远程界面拒绝降级取消。

会话、上传、文件读取、预览和多端交互已有实现；历史联调与验收边界见 REMOTE-RUNTIME-TESTING.md。新增工作台布局仍需真实 Mac/Win 验收。Headless 已有受限文件密钥和 Linux 单文件安装，systemd 托管与 manual 前台共用身份及执行协议；各模式验收、正式发布和真实后端进度见安装方案。设计、浏览器和交互终端按实际部署能力开放。

## 11. 实施顺序

每步结束时产品都可发布。

| 阶段 | 内容 | 完成标准 | 工程周 |
|---|---|---|---|
| S1 HTTP 面与能力协议（TS）✅ | `/acp` `/files` `/cap` `/health`、状态行；renderer 改 WebSocket；能力注册表、清单编排、`capability/session`、`runOnce`；main 改为客户端并注册浏览器与渲染能力；HostLink 只剩 `init`；token 续期进 runtime | MessagePort、`acp:connect`、`preview-http`、`HostResources` 删除，`sessionWorkspace()` 改为向 runtime 请求；desktop 全功能回归 | 4–5 |
| S2 设计拆出（TS）✅ | 建 `apps/design-provider`；设计代码搬入并改第 6 节的接缝；界面改用 MCP 调画布；`methods.ts` 删 16 条 | `packages/runtime` 无 sharp、vectorizer、设计 import；杀掉 design-provider 时对话不受影响 | 3–4 |
| S3 契约与金样 ✅ | 导出方法表与清单 schema；协议与存储金样；黑盒契约 harness（起子进程、经 `/acp` 测、接 `fake-engine.ts` 与统一的控制面替身）；清掉移植隐患（`localeCompare`、时间戳、UTF-16 截断） | 契约套件对 TS 内核全绿 | 2 |
| S4 Go 内核 ✅ | 按第 12 节移植，遵守 11.1 的移植约定；`login`/`serve`/`logout`；main 改 `child_process` 拉起并删掉 OAuth 与凭据代码 | 契约套件对 Go 全绿；投影对拍一致；存储双向往返通过 | 8–11 |
| S5 收尾 | Go runtime 进安装包 ✅（`pnpm package` 随目标交叉编译并校验）；Windows 子程序签名 ✅（electron-builder 复制 extraResources 时经签名钩子签名，发布流程用 `Get-AuthenticodeSignature` 核验）；Windows CI ✅（Go 单测与桌面端测试在 windows-latest 上跑）；能力进程的集成测试改起 Go 内核 ✅；profile 单实例锁 ✅（`runtime.lock`，操作系统持有）；`packages/runtime` 删除 ✅（`fake-engine.ts` 搬进契约包，真引擎的集成场景改在契约包 `engine/` 下对 Go 内核跑）；独立运行的密钥来源 | Go 成为默认 ✅；`packages/runtime` 删除 ✅ | 2 |

合计 19–24 工程周。S3 可与 S1、S2 并行。S1 与 S2 期间新增的 runtime 方法必须同时补契约测试。

### 11.1 S3 的落地

**契约套件** `packages/contract` 把 runtime 当黑盒：`src/launch.ts` 像宿主那样起 Go 内核（spawn `monkeyai-runtime serve`，init 行经 stdin 交钥匙与 token，`ready` 状态行从 stdout 拿回端口；移植期间它还能 fork TS 内核，TS 内核删除后只剩这一种）。引擎缺省是 `src/fake-engine.ts`，经一个包装脚本交给 `--engine-bin`，`engineBin` 选项换成真引擎；控制面替身（`src/control-plane.ts`）在回环地址上给一个带网关的模型、空的规则/技能/专家/连接器、能建能轮换能删的网关密钥、能续期能撤销的 OAuth，并记下每个请求。客户端（`src/wire.ts`）不用 ACP SDK，直接在 `/acp` 的 WebSocket 上收发 JSON-RPC 并记下每一帧，能发畸形消息、看到原始错误对象。`scripts/check-layers.mjs` 只允许它依赖 `@monkeyai/protocol`。

场景与金样（`goldens/*.json`，`UPDATE_GOLDENS=1` 时改写，没有金样直接失败）：

| 场景 | 覆盖 |
|---|---|
| `handshake` | 本机 HTTP 面的鉴权、Host 与 Origin 检查、各端点状态码；`initialize`；未知方法、畸形帧；没有账号时建会话的原因 |
| `sessions` | 新建、对话、列表、历史、大纲、改名、置顶、换模式、关闭；另一个客户端载入回放、续聊、删除，删除广播 |
| `turns` | 逐项审批的放行与拒绝、引擎提问、取消、引擎出错收尾、待发送队列 |
| `capabilities` | 注册与清单校验、`creating` 负载合并、各阶段生命周期请求、`session/workspace`、`/cap` 代理转发与剥离的请求头、装进引擎的服务与规则、注销 |
| `files` | 工作区文件的签名地址、发布的页面与 CSP、类型白名单、越界与伪造 |
| `identity` | 交来的 token 封进凭据文件、到期前续期、建网关密钥；退出登录先撤网关密钥再撤两个 token；秘密不进日志、不以明文落盘 |
| `run-once` | 一次性会话只跑一轮、只发给创建者、不进列表 |
| `conformance` | 方法表里每个客户端方法对空参数与非对象参数的应答（成功或拒绝原因），能力专用方法 |
| `storage` | 会话目录的 `meta.json`、`events.jsonl`、`replay.jsonl`；同一 profile 重启后读回一致 |
| `fixture-profile` | `fixtures/profile-v1` 是 S3 时写下的 profile，冻结不重生成：列表、历史、大纲、项目、草稿必须原样读出，事件日志不被改动 |
| `workspace` | 工作区列目录、读文件（文本、二进制、缺失、越界）、模糊搜索（会话或首页文件夹）、git 改动与 diff（只认 `changes` 给出的路径） |
| `running` | 轮次进行中由另一个客户端 `session/load`：回放后接着收实时事件，取消后状态为 `interrupted`；`runtime/restart` 后能力收到 `capability/reset`、重新注册的清单（新的请求头）装进之后的会话 |
| `resources` | 控制面的规则、技能（包按 sha256 下载校验，坏的只跳过自己）、专家（清单、依赖的技能与必需连接器）、连接器（经网关，密钥只进引擎配置）与本机导入的规则、技能；默认选择与会话内改动；必选规则关不掉；引擎看到的 `resource_config` 与 `resources/resolve` 请求 |
| `projector` | 把假引擎的事件种类走一遍（文本、放行与拒绝、提问、批次小结、前台与后台子代理、后台命令、出错、取消、改名、置顶、换模式）：三份文件的金样；删掉 `replay.jsonl` 重建的历史与退出前一致，事件日志一行不多；`fixtures/projector-v1` 是这样一份没有 replay 缓存的冻结事件日志，投影必须读出同一份历史 |

金样只比契约，不比实现细节。归一化（`src/normalize.ts`、`src/harness.ts`）：UUID 按首次出现编号成 `<id:N>`；严格的 ISO 时刻换成 `<time>`，毫秒时间戳换成 `<ms>`（别的时间写法原样留下，对不上就是格式变了）；临时目录、端口、token、版本号换成占位符；游标不透明；错误只比 `code` 与 `data.reason`；紧挨着的相同通知算一条；条数随时序变的通知（`config/changed`、`session/resources/changed`、技能包与能力变化）不入金样；OAuth 元数据发现请求、`meta.json` 的字节偏移不入金样。队列这类 runtime 自己发起、与引擎事件交错的场景按流比较（`channels()`）：每条流内的先后要一致，`eventSeq` 与由它派生的消息 id 不比。

**导出的契约文件**（`pnpm --filter @monkeyai/contract export` 生成，测试核对没有过期）：

- `generated/methods.json`：`_monkeyai/*` 方法表，来自 `methodContract()`。每个校验器都带描述，`shape()` 的逐字段规则自动导出，手写的校验器用 `described()` 写明形状之外查什么；没有描述的方法让导出直接失败。
- `generated/capability-manifest.schema.json`：清单的 JSON Schema（draft-07），与 `parseCapabilityManifest` 写在同一个文件里维护；测试用 ajv 与解析器对同一批样例对拍，schema 表达不了的跨字段约束（服务名重复、profile 引用未声明或界面专用的服务、白名单越出服务的工具）单列。

#### 移植约定

写进磁盘或交给客户端的结果要与语言无关，TS 内核已按下面改好，Go 内核照做；`packages/protocol/src/text.ts` 是定义，`packages/contract/vectors/text.json` 是两边共用的测试向量。

1. **长度与截断按码点。** `truncateCodePoints`、`tailCodePoints`、`codePointLength`：会话标题 60、手动改名 120、大纲正文 200、工具输出预览 64000（`outputLength` 是码点数）、MCP 工具描述、上游错误摘要。可见文字的上限（项目名、画布节点标题、清单里的版本与路径、工作区搜索词）也按码点计；JSON 体积、文件字节这类体积上限只是护栏，边界不入契约。
2. **排序按码点。** `compareCodePoints`（与 UTF-8 字节序一致），给人看的名字用 `compareNames`：只折叠 ASCII 大小写，再按原文码点序（完整的 Unicode 小写各语言不一致）。技能包版本是按路径码点序摘要的；以前按 `localeCompare` 算版本号的本机技能，加载时内容核对一致就以新版本号重新发布，旧目录没有会话再用时回收。
3. **空白按 JS 的 `\s`。** `WHITESPACE` 把字符集写全（含全角空格与 BOM，不含 U+0085），`collapseWhitespace` 折叠并去首尾。
4. **时刻统一格式。** 落盘与协议里的时刻都是 UTC 毫秒精度的 `YYYY-MM-DDTHH:mm:ss.sssZ`，消息的 `at` 等是毫秒整数；只有这种格式才能按字符串排序。读入时接受任意 RFC 3339。

S3 期间契约套件抓到并修掉的问题：runtime 入口对 `/files` 的转发在 `serve()` 应答后又写一次响应头，任何 `/files` 请求都会让 runtime 崩溃；`_monkeyai/resources/preferences/set` 缺字段时报内部错误，改为按方法表拒绝（`missing_enabled` 等）。

金样里有意保留、别的实现也必须一致的实现细节：`session/update` 的 `eventSeq` 与由它派生的消息 id（`u-turn-N`、`a-turn-N`）——它们写进 `replay.jsonl` 并被客户端当作消息身份，Go 内核要按同样的事件编号产生；只有队列这类并发场景（`channels()`）不比它们。

S3 之后的整体审查（见提交记录）补了：runtime 保管的凭据在它没法应答退出登录时由 main 撤销、同一账号重新登录改为交接不重启（7.1）；能力下线期间专家包保留、删除会话不被能力拖住、建会话失败时的清理（6.1）；界面的能力客户端只在会话失效或连接断开时换掉、取消订阅不关客户端；渲染截图有 20 秒期限与并发上限；设计能力进程重启的熔断。契约套件对应补了 `_monkeyai/auth/credentials` 的场景与设计能力进程重启的测试。

S4 开工前把套件补到能当移植的验收：`workspace`、`running`、`resources`、`projector` 四组场景（见上表）；控制面替身能按场景给资源目录、技能包与专家清单（`src/control-plane.ts` 的 `resources`）；**格式冻结**——`meta.json` 的 `schema_version: 1`、`replay_version: 11` 与 `replay.jsonl` 每行的 `version: 11` 由 `storage` 场景显式断言，S4 期间不改，要改先加新的冻结 fixture。投影对拍就是 `projector` 场景：Go 内核读 `fixtures/projector-v1` 的事件日志必须得到 `goldens/projector-v1.json`，自己写出的三份文件必须对上 `goldens/projector-storage.json`。设计能力进程的测试（`apps/design-provider/test/harness.ts`）与桌面端的能力进程测试（`apps/desktop/scripts/browser-capability.test.mjs`）借契约包的 `launchRuntime` 与 `startControlPlane` 起 Go 内核，同样是黑盒；控制面替身可带图片模型（`imageModel`）并指定文本模型收不收图片（`supportsVision`），设计能力经 `_monkeyai/gateway/image-model` 拿到的就是它给的网关密钥。

Go 阶段：在 `src/launch.ts` 加一种启动方式（stdin 交钥匙、stdout 状态行），场景与金样不动；`packages/runtime` 删除时 `fake-engine.ts` 搬进契约包（`parent-port-shim.ts` 随 TS 内核一起退役）。TS 内核里依赖真引擎的集成测试（ToolSearch/ToolLoad 与能力工具、能力带来的专家包与本机专家、附件与图片）改写成契约包 `engine/` 下对 Go 内核的黑盒场景（`pnpm contract:engine`），桌面端的 `browser-agent.test.mjs` 同样改为经 Go 内核跑真引擎。

### 11.2 S4 的落地

Go 内核在 `apps/runtime`（模块 `github.com/chaitin/MonkeyAI/runtime`，只依赖 `coder/websocket`、`google/uuid` 与 `gopkg.in/yaml.v3`），包的划分如下（第 12 节表里的名字是设计时的叫法）：`cmd/monkeyai-runtime`、`internal/host`、`internal/httpserver`、`internal/jsonrpc`、`internal/app`（方法登记与设置页视图，方法表由 `scripts/gen-go-methods.mjs` 从 `generated/methods.json` 生成为 `methods_table.go`）、`internal/session`（会话、资源协调、能力装配）、`internal/capability`（注册表与清单）、`internal/sync`（模型目录、账号资源目录、技能包）、`internal/controlplane`、`internal/identity`、`internal/engine`、`internal/store`、`internal/workspace`、`internal/discovery`（模型发现与 MCP 探测）、`internal/billing`、`internal/models`（引擎能力表与模型目录）、`internal/text` 与 `internal/wtf8`（文本与代理码元）、`internal/filelock` 与 `internal/profilelock`（文件锁与 profile 单实例锁）。

构建与验收：`pnpm runtime:go`（`scripts/runtime-go.mjs`）把二进制编到 `apps/desktop/resources/bin/<os>-<arch>/monkeyai-runtime`，与引擎同目录，版本号取 desktop 的 `package.json`；`pnpm dev` 先编它，`pnpm package` 按目标交叉编译并校验产物里带着它。`pnpm contract` 让契约套件对 Go 内核跑（二进制路径可由 `MONKEYAI_RUNTIME_BIN` 覆盖），`pnpm contract:engine` 跑 `engine/` 下真引擎的场景。26 个场景对 Go 全绿，包括投影对拍（`projector`）与存储格式冻结（`storage`）；`pnpm test:runtime-go` 核对方法表并跑 `go vet` 与 Go 自己的单元测试。CI 两样都跑。

移植里值得记下的决定：

- **代理码元。** JS 流式切片会把 emoji 切成一对落单的代理项；Go 内核用 `internal/wtf8` 把 `\uD800–\uDFFF` 映射到私用区哨兵码点，相邻的高低对再合回真实码点，写盘与发给客户端时还原成 `\uXXXX`，字节与 TS 一致。
- **键序。** 引擎看到的连接器目录指纹要与 TS 的 `JSON.stringify` 同一串字节，而 Go 的 map 没有键序：解析结果里保留服务端 `tools` 的原文（`internal/sync` 的 `RawToolsKey`），发给客户端前去掉。专家包里的 `expert.json` 同样按 TS 的键序写出，两边算出同一个包版本。
- **锁。** `session.Manager.mu` 只保护内存状态，从不跨引擎调用或客户端请求持有；能力的生命周期请求、技能包下载与目录刷新都在锁外跑，需要的会话字段先在锁内取一份快照（`sessionView`）。
- **能力专家包。** `provides.experts` 指向的目录由 `internal/session/capabilityexperts.go` 读出并校验，发布进 `experts/team/local/<id>/<version>`，格式与 TS 完全一致。
- **新建会话使用一份总预算。** `session/creation.go` 为普通与单轮创建设置 150 秒截止时间；资源准备最多 120 秒，能力生命周期和引擎初始化继续使用剩余时间。普通请求继承调用方更早的截止时间；带 operationId 的已受理创建继承 runtime 生命周期，控制连接结束不取消创建。失败回收使用独立的 10 秒 context，避免已取消的创建任务阻止释放；总等待早于前端 ACP 的 180 秒。创建任务到期后不得发布新会话，迟到的引擎实例仍由适配器回收。
- **引擎 RPC 的写入也在超时与取消之内。** 新建与恢复的单次 `session/create` 最多 120 秒；新建时还受上述总截止时间限制。资源更新与查询为 30 秒，取消等控制请求为 5 秒。引擎不读 stdin、管道写满时写会一直阻塞：写在单独的 goroutine 里做，调用方等不到就按超时或取消返回，等写锁的后续请求同样如此；堵住的那次写之后仍会完整写完，不会留下半行。超时或取消放弃的 `session/create` 都登记迟到回复处理：引擎迟一步建好的实例由 runtime 销毁，不留下无人跟踪的实例。
- **待发送列表的落盘失败如实报告。** 增、删、改、移动在写不进磁盘时向调用方报错，被替换的附件只在存上之后才回收。队列消息的发送占位（`dispatchingId`）必须先落盘才发给引擎，存不上就不发：发送后的出队或引擎回显后的出队没存上时，占位还在文件里，这条显示为"发送结果待确认"、队列被它挡住，不会在队首被再取出来发一遍；发送后出队失败也不自动续发下一条。自动暂停（取消、出错、待确认）写不进去时在内存里记着（`queueHeld`），队列照样停住、快照照样显示已暂停，直到用户点继续。
- **引擎 RPC 的回复与放弃原子交接。** 回复到达与调用方放弃（超时、取消）在同一把锁里分出归属：条目还在等待表里就由放弃的一方处置（要接迟到回复的交给 onLate），已经交付就由调用方照常取走、按成功返回，回复不会两头落空。
- **会话记录只写变了的字段。** 会话记录与管理器里的实例是同一个对象；`Store.SetState` 只写真正变了的字段，ID、cwd 这类不变的字段不被重写，管理器在锁外（调引擎前后）读它们不与状态写入竞争；会变的字段在锁内取好再用。`pnpm contract:race` 让起真运行时的测试对 `-race` 编的运行时跑，CI 里有这一步。
- **恢复的专家会话激活前就知道专家。** 会话从磁盘恢复（运行时重启、关闭后再打开）时按记着的专家从资源库装上，激活前的 "/技能" 点名、资源面板与资源修改的校验都按它来；激活时再按资源库取一次。
- **显式技能调用（"/名字"）。** 与 TS 内核一致：专家固定的技能直接认，别的按会话的启用偏好在本机资源库与服务端目录里找，没启用、不可直接使用、同名启用了多个都报错；发送前以引擎的 `skill/list` 与资源快照为准等它就绪（最多 20 秒），期间选择或版本变了就让用户重选。不是技能名的斜杠文本照常当普通消息。

桌面端的接入（第 5、7 节）：`runtime.ts` 用 `child_process.spawn` 拉起 `monkeyai-runtime serve`，init 行经 stdin、ready 状态行从 stdout 读，停止时关 stdin；`runtime-cli.ts` 驱动 `login`/`logout` 子命令；`oauth.ts`、`oauth-page.ts`、`runtime-debug.ts`（Node inspector）删除，`credentials.ts` 只剩数据密钥；`apps/desktop` 不再依赖 `@monkeyai/runtime`，`smoke:resources` 改为拉起 Go 二进制。旧版本 main 存在 `auth.json` 里的凭据经 `init.credentials` 交给 runtime；`ready` 行带 `"credentials":"saved"|"unsaved"`，说明它有没有写进 `credentials.enc.json`，main 只在 `saved` 时删掉旧副本，没写进去就留到下次拉起再交。Windows 的 `Resources/bin` 子程序由 `after-pack.cjs` 在 afterPack 里补签，发布流程在配了证书时用 `Get-AuthenticodeSignature` 核验每个 exe；CI 另有 Windows job 跑 Go 单测与桌面端测试；设计能力与浏览器能力的集成测试都已改为起 Go 内核。`serve` 起步先拿 profile 里的 `runtime.lock`（unix 用 flock，Windows 用独占的共享模式打开；锁由操作系统持有，进程没了就释放，不怕 PID 复用），被占用时 stdout 报 `profile_locked` 退出，宿主按退避重试。留给 S5 的只剩独立运行的密钥来源。

## 12. 与现有代码的对应

| 现在 | 之后 | 去向 |
|---|---|---|
| `runtime/index.ts`、`host.ts` | `cmd/monkeyai-runtime`、`internal/host`（stdin 钥匙、stdout 状态行） | Go 内核 |
| `runtime/runtime.ts`、`acp/*` | `internal/app`、`internal/jsonrpc`（JSON-RPC 核心、WebSocket 传输；出口把 nil 切片补成 `[]`） | Go 内核 |
| 新增 | `internal/httpserver`（四个端点、鉴权、签名地址、`/cap` 代理）、`internal/capability`（注册表、清单；编排与生命周期在 `internal/session`）、`internal/identity`（OAuth、凭据文件、网关密钥） | Go 内核 |
| `engines/*` | `internal/engine` | Go 内核 |
| `server/session-manager.ts`、`live-session.ts`、`engine-events.ts`、`approvals.ts`、`client-registry.ts` | `internal/session` | Go 内核 |
| `server/session-resources.ts`、`sync/*` | `internal/session`（资源协调）、`internal/sync` | Go 内核 |
| `server/api.ts`、`billing-client.ts`、`feedback-client.ts`、`resource-client.ts`、`model-discovery.ts`、`mcp-probe.ts` | `internal/controlplane`、`internal/billing`、`internal/discovery`（模型发现与 MCP 探测） | Go 内核 |
| `store/*`（设计与媒体除外） | `internal/store`、`internal/workspace` | Go 内核 |
| `server/host-resources.ts` | 删除，由清单编排取代 | — |
| `server/design-*.ts`、`canvas-mcp.ts`、`media/*`、`store/design-canvas.ts`、`store/media.ts`、`builtin/design-expert-resource.ts` | `apps/design-provider` | 保留 TS |
| `main/runtime.ts` 的通道部分、`preview-http.ts` | 删除 ✅ | — |
| `workspace-host.ts` 的 `sessionWorkspace()` | 改为向 runtime 请求 `_monkeyai/session/workspace` | main |
| `main/accounts.ts`（凭据部分）、`oauth.ts`、`credentials.ts` | 删除 ✅；Go 的 `internal/identity`，main 只剩 `runtime-cli.ts` 拉子命令，`credentials.ts` 只剩数据密钥的 safeStorage 封装 | — |
| `main/browser/setup.ts`、`html-preview-host.ts` | 改为能力注册与 MCP 工具 | main |
| `web/services/acp/index.ts` 端口部分、`entities/design-canvas/store.ts` 的 ACP 调用、`renderCanvasPreview` | WebSocket 流、MCP 客户端、删除 | web |
| `packages/protocol/src/methods.ts` 的 16 条设计方法 | 删除；新增 `capabilities/*`、`capability/session`、`workspace/link`、`workspace/publish`、`session/workspace`、`gateway/image-model`、`auth/*` | protocol |
| `packages/host-bridge` 的 `connectAcp`、`login`、`htmlPreview.render`、`htmlPreview.publish` | `getRuntimeEndpoint`；`login` 改为触发 `monkeyai-runtime login`；两个 render/publish 删除 | host-bridge |

`scripts/check-layers.mjs` 加两条：运行时（当时的 `packages/runtime`）不得 import 设计与媒体代码；`apps/design-provider` 只依赖 `packages/protocol`。

## 13. 需要决策

1. **界面是否直接说 MCP。** 推荐直接说：能力只有一种接口，runtime 不做方法转发。备选是让 runtime 转发这 16 个方法，界面代码几乎不改，代价是 runtime 多一层路由、能力要同时实现 ACP 客户端与 MCP 服务端。
2. **design-provider 的启动时机。** 推荐随应用启动、sharp 懒加载；备选是首次打开设计会话时启动。
3. **ACP 的 Go 实现。** 推荐自建核心、从官方 schema 生成类型；备选社区 SDK。
4. **TS runtime 的下线时间。** 推荐 Go 成为默认后两个版本。

## 14. 落地时要同步的文档

- [ARCHITECTURE.md](ARCHITECTURE.md)：第 2 节进程模型、第 3 节运行时内部、第 5 节登录与会话数据流、第 6 节浏览器（改为能力）、第 7 节安全模型、第 9 节仓库结构、第 12 节差异清单。
- [RELIABILITY.md](RELIABILITY.md)：第 5 节能力模型以第 4 节的协议落地；第 11 节决策 1、2 定案。
- [DESIGN-CANVAS-ARCHITECTURE.md](DESIGN-CANVAS-ARCHITECTURE.md)：第 3 节的 Runtime 一栏改为 design-provider，第 4.6 节 Local Canvas MCP 增加给界面的工具。
- [BROWSER-CONTROL.md](BROWSER-CONTROL.md)：HostLink 登记改为能力协议。
- [LOCAL-STORAGE.md](LOCAL-STORAGE.md)：`runtime.lock`、`credentials.enc.json`、会话 meta 的 `capabilities`。
- [BUILDING.md](BUILDING.md)：Go runtime 与 design-provider 的构建与本地开发方式。
