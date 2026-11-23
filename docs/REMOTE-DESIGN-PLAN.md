<!--
[INPUT]: 依赖本仓 Desktop、Web、runtime、设计提供方及正式中转源码复核。
[OUTPUT]: 说明桌面互连设计的执行归属和持久受理，并给出云电脑设计准入、执行组件与发行验收方案。
[POS]: 远程设计实现地图；后端交接见 REMOTE-DESIGN-RELAY-CONTRACT.md。
[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
-->

# 桌面端远程设计技术方案

状态：2026-11-16 已完成本仓传输收敛。正式后端与引擎子模块未修改。
当前实现复用既有 MCP、上传、操作查询和文件读取。
真实正式中转、Mac/Windows 双向与 Electron 22 真机验收尚未执行。
自动测试通过不等于已验证这些部署环境。

## 1 执行归属

电脑 A 是控制端，电脑 B 是执行端。

| 对象 | 归属 |
|---|---|
| 设计界面、草稿、未确认操作记录 | A |
| 会话、画布、任务、素材和产物 | B |
| 模型调用与生成任务 | B 的设计进程 |
| 字体、页面截图、可编辑 PPTX 生成 | B 的 Desktop 内部 render 能力 |
| 媒体工程编码、图片版 PPTX 打包 | A 的浏览器；需要写回时上传到 B |
| 文件选择、保存对话框、最终下载 | A |
| 票据、权限断言、字节中转 | 现有正式后端 |

独立 headless runtime 不具有 Desktop 渲染宿主时，不能冒充完整桌面设计能力。

## 2 数据路径

```text
A Web
  ├─ ACP：初始化、会话、上传创建/状态/完成、operations/get
  ├─ /cap/monkeyai-design/mcp：读取、观察、选区、持久命令
  └─ HostUploads：Blob 分块暂存 → 原生 /uploads/{id} PUT
            ↓ 既有中转数据通道
B runtime
  ├─ 校验身份、权限、会话、工具策略、请求预算
  ├─ operation.Service：落盘受理 → 立即返回操作记录
  ├─ upload.Service：偏移、摘要、配额与文件生命周期
  └─ 同注册者私有命令 MCP → B design-provider → 工作区资产
```

新实现不注册 `/write/capability`。
远程请求不再使用三个画布专用 `X-MonkeyAI-*` 上传头。
本机旧媒体上传仍使用原提供方二进制路径。
正式中转无需识别设计工具或新增业务实体。

## 3 能力与权限

[design-remote.ts](../packages/protocol/src/design-remote.ts) 明列工具级策略。
工具区分 read、ephemeral、operation。
会话工具声明唯一 session 字段；远程不开放 Agent 服务或私有写服务。
旧 `remote_read` 继续保持原只读含义。

B 的 initialize 返回 `capabilityWrites: { version: 2, maxBytes: 20971520 }`。
A 同时要求 operations 声明 `_monkeyai/capabilities/invoke`。
远程设计写入要求 session:read、session:control、files:read、files:write。
旧 version 1 代表被撤回的专用 HTTP 方案，不能当作 version 2 使用。
票据和 endpoint 不再投影 capabilityWrites，也不要求新的中转发现标志。

MCP 观察别名绑定完整授权代次与提供方。
正常票据轮换可继续观察；权限收窄不能复用旧别名。
observer 由 B 的可信访问上下文产生，不能由 A 指定。

## 4 持久命令

A 先将原请求和 operationId 写入既有 ClientOperations 存储。
网络只提交一次标准 JSON-RPC `tools/call`：

```json
{
  "jsonrpc": "2.0",
  "id": "<operation UUID>",
  "method": "tools/call",
  "params": {
    "name": "canvas_apply",
    "arguments": { "sessionId": "<session>", "operation": {} },
    "_meta": { "monkeyaiOperation": {
      "operationId": "<operation UUID>",
      "expectedRevision": 7
    } }
  }
}
```

runtime 从 URL 与工具策略构造操作参数，不信任客户端的目标或提供方地址。
内部逻辑方法仍为 `_monkeyai/capabilities/invoke`，它用于摘要、记录和结果校验。
该方法不承载远程 ACP 大正文。

B 校验后调用同一个 `operation.Service.AcceptReserved`。
它与 ExecuteReserved 共用受理、去重、执行和预算释放。
响应为 `result.structuredContent.operation`，值是已有 OperationRecord。
accepted/running 表示受理，completed 才表示完成。
重复编号复用记录；同编号不同参数返回冲突。

A 复用原查询循环等待终态，保持当前业务调用的 Promise。
正常轮询间隔为两秒，观察等待最多三十分钟。
受理 HTTP 等待最多二十五秒；丢失回应后查询原编号。
B 的命令执行期限为三十分钟，观察断线不取消已受理任务。
进程重启或结果不明保留 outcome_unknown，不重放副作用。

小业务回执包含 sessionId、server、tool、value。
画布变更另带 revision，完整画布经 canvas_get 补读。
补读成功后 A 才消费回执。补读失败保留已完成记录，恢复入口可查询和定位，后续点击不得重复提交。
查询权限随操作记录保存，提供方下线也不能放宽查询权限。

## 5 一致性与进度

画布与设计状态各有自己的持久 revision。
请求携带用户观察到的版本；上传期间收到新通知不能改写本次编辑版本。
提供方在副作用前校验版本，提交时再次核对。
确定未提交的版本冲突保留可识别原因。
多步骤已产生副作用时，失败保持未知结果。

长生成任务沿既有目标快照合并规则写回。
操作进度带 operationId，同一工具的并发调用不能串用进度。
A 按连接代次丢弃旧连接迟到的结果。
断线保留已协商布局和用户草稿，实际写入仍禁用。

## 6 选区与消息

选区按可信 observer 隔离。
消息显式携带选择的节点，B 在引擎输入前设置本次选区。
选中素材通过 B 的工作区引用返回；远程响应不泄漏 B 的本机绝对路径。
文件引用包含服务器、账号、设备、会话和路径。
聊天附件复制继续使用原队列预算，不能借设计导出用途绕过限制。

## 7 上传与画布消费

远程上传复用 `_monkeyai/uploads/create/status/complete/cancel` 和 `/uploads/{id}` PUT/HEAD。
原生发送器每块获取当前票据，核对偏移、长度和 Upload-State。
浏览器不读取 Upload-State，因此无需修改正式中转 CORS expose。

ClientUploads.uploadBlob 将 Blob 按最多 1 MiB 暂存到已有 UploadSelections。
宿主计算 SHA-256 后复用 UploadTransfer，不接收 renderer 提供的路径、URL 或凭据。
关闭窗口或切换账号终止在途暂存；失败与空闲超时清理未完成文件。
取消导出或断开连接会取消对应原生上传，不影响其他来源。
完成的本机来源沿原恢复机制保存。

| 用途 | 单文件上限 | B 预留额度 |
|---|---:|---:|
| 聊天附件，purpose 缺省 | 64 MiB | 512 MiB |
| design-import | 30 MiB | 与设计导出共用 32 GiB |
| design-export | 16 GiB | 与设计导入共用 32 GiB |

B 按文件大小两倍预留，覆盖完成时的复制峰值。
A 的设计暂存额度为 32 GiB，聊天暂存仍为 512 MiB。
每个 runtime 最多 128 个槽位、8 个活动字节流；槽位保留 24 小时。
用途参与上传幂等校验和重启恢复。未知用途拒绝。
设计用途创建、传输、完成与查询仍校验所需权限。
设计上传完成也立即返回持久操作记录，摘要和发布不占用长 ACP 等待。

命令参数继续使用 uploadId/imageUploadId，不新增一套引用实体。
B 按固定顺序锁定已完成槽位，核对设备、会话、用途和摘要。
B 从已有 DeviceFileRef 构造私有命令元数据中的路径。
控制端不能提交该元数据。
提供方读取这些源文件并复制为自己的画布资产，不把临时槽位路径存成永久素材。
命令完成后 A 取消上传槽位并回收本机来源；结果未知时保留槽位等待查询或 TTL。
清理已消费来源时，连接重建不跳过本机回收。只有完整设备身份相同的新连接可以取消原远程槽位。

16 GiB 是协议预算，尚未实测同等大小的浏览器导出与双机传输。

## 8 文件读取与导出

B 的文件读取、Range、预览与下载复用现有设备文件接口。
A 不能退回本机 HMAC 或本机路径来读取 B 的素材。

字体、截图与可编辑 PPTX 通过 B 已有内部 render 能力执行。
B 生成 PPTX 时不弹 A 无法操作的保存对话框。
A 取得设备文件引用后选择保存位置并流式下载。
图片版 PPTX 与媒体编码继续由 A 浏览器执行。
远程未适配的原生菜单不落到 A 本机执行。

## 9 预算与错误

| 边界 | 预算 |
|---|---:|
| 持久 MCP 命令 | 20 MiB、8 个活动执行名额 |
| 普通远程 MCP JSON | 1 MiB |
| MCP POST 快照 | 64 MiB |
| 私有命令业务回执 | 64 KiB |
| A 每设备待确认设计正文 | 64 MiB |
| 远程上传块 | 1 MiB |
| 本机旧设计上传块 | 512 KiB |

GET 通知流不按累计字节截断。
大请求、超额槽位、权限或身份不符必须明确失败。
未知结果只查询；不自动生成新编号，不自动重复付费调用。

## 10 主要代码

| 边界 | 文件 |
|---|---|
| A 命令与恢复 | services/acp/capability-writes.ts、operations.ts |
| A 图片与媒体写回 | services/design/index.ts、upload-images.ts、media-project-canvas-export.ts |
| A 上传 | services/acp/uploads.ts、Desktop upload-selections.ts、upload-transfer.ts、uploads.ts |
| B MCP 分流与受理 | httpserver/remote_capabilities.go、app/capability_writes.go、operation/service.go |
| B 上传 | app/uploads.go、internal/upload/ |
| B 设计消费 | canvas/command-context.ts、export-uploads.ts、ui-commands.ts |

本机未携带受理元数据的既有 MCP 调用仍走原提供方。
已协商的新本机命令使用同一持久规则。

## 11 后端边界

正式后端不新增设计路由、上传头、长任务服务或发现标志。
后端只需核对部署版本并参加既有接口联调。
详见[后端交接文档](REMOTE-DESIGN-RELAY-CONTRACT.md)。

## 12 验证范围

自动回归覆盖 MCP 大正文、立即受理、结果丢失后的查询、去重、权限与内部身份隔离。
上传回归覆盖分块、摘要、配额、用途、重启恢复、原生字节传输和槽位消费。
中转夹具撤销了旧设计扩展，通过真实 TLS/WebSocket/yamux 转发现有路由。
设计进程回归使用真实工作区文件和内部 MCP。

收敛实现完成时的验证结果（2026-11-16）：

| 检查 | 结果 |
|---|---|
| Web 全量 | 2700 通过 |
| Desktop 全量 | 995 通过，4 跳过 |
| 设计进程全量 | 762 通过，1 跳过 |
| capability-kit MCP | 4 通过 |
| Go app/httpserver/operation/upload/relayfixture/capability 竞态回归 | 通过；最后权限与本机兼容修改另跑 app 定向竞态回归 |
| Web、Desktop、设计进程、capability-kit 类型检查 | 通过 |
| 本次变更的 35 个 TS/MJS 文件 ESLint | 通过 |
| 协议生成校验、契约测试、层级与 Win7 源码检查 | 通过 |
| 本机 darwin/arm64 runtime、Web、Desktop 构建 | 通过 |

Review 修复了本机旧 MCP 调用被拦截、本机新会话通知丢失、PPTX 未登记错误码和大文件取消未传到原生发送器的问题。

这些测试不替代正式服务端、真实双机与发行安装包验收。
升级 A 和 B 后，应验收设计创建、修改、图片/音视频导入、生成、导出、断线恢复和权限撤销。

## 13 实施记录

### 13.1 既有实现保留

保留逐工具授权、CAS、可信选区、进度隔离、B 渲染与文件归属。
保留既有 operation、upload 和宿主传输组件。

### 13.2 本仓收敛完成（2026-11-16）

移除专用写入路由、远程画布二进制头、三十一分钟中转等待和发现标志。
命令改用标准 MCP，长任务沿原操作记录查询。
图片、媒体和工程写回统一进入原上传服务。
用途预算在协议、A 暂存、B 预留、完成与消费各层一致。
正式后端和 vendor/ohmyagent 保持只读。

### 13.3 再次 Review（2026-11-16）

修复两处已复现的问题：

- 命令成功后补读画布失败，原实现提前删除恢复记录。现在补读成功才消费回执；失败保留 completed 记录并显示恢复入口，再次点击不会重提命令。
- 上传完成后连接重建，原清理回调直接退出。现在继续回收本机来源和记录；远程取消只使用完整设备身份相同的连接，其他设备不会收到旧槽位的取消请求。

恢复入口将能力命令显示为“设计操作”。沿用原操作存储、上传槽位和恢复组件，没有新增服务或后端接口。

新增四个回归先复现问题，再验证修复。Web 全量 2704 项通过；原生上传、设计修订、槽位消费与跨进程命令共 23 项通过。Go 六个包的竞态检查、Web 类型检查、本次七个 TS/TSX 文件的 ESLint、层级检查与 Web 构建通过。GEB 头部、成员清单、父级和方案链接检查通过。

本轮仍未执行正式中转上的真实双机与发行安装包验收。

### 13.4 文件消费与界面遗漏复核（2026-11-16）

用户反馈生成图片后显示 `ACP connection closed`。
画布图片仍调用 `workspace/read`，把完整 base64 放进 ACP 应答。
现场图片的 data URL 长度为 8,189,506 字符，约 7.8 MiB。
远程 ACP 出站队列预算为 2 MiB，中转帧上限为 1 MiB。
普通文件预览已有独立文件通道，本轮让设计产物复用该通道。

修复范围：

- 画布图片、HTML 引用素材、幻灯片缩略图和 PPT 导出正文使用 `ClientFiles.preview`。连接恢复后，即使画布版本未变化，也重载失败图片。
- 图片高清预览、音视频、工程素材与导出复用既有 `files:media` 代理。票据留在主进程，消费者释放代理；取消、失败和迟到结果均回收。
- `files:media` 沿用共享 MIME 白名单，允许图片、音频和视频。其他设备、HTML、脚本、样式和字体仍被拒绝。
- 多图预览复用 `RemoteFiles` 已有资源等待队列。保留 8 路并发、队列容量和等待时限，不增加调度组件。
- 远程 HTML/PPT 使用既有受限文件预览。远程窗口不调用本机临时页面发布、会话浏览器导航、租约或可见性接口。
- 侧栏“远程只读”和普通任务“启用设计画布”统一订阅协商结果。旧 runtime 或权限不完整仍禁用设计。
- 远程导出菜单不显示被宿主禁止的“打开文件位置”。本机保存与画布结果定位保持原行为。

正式后端与执行引擎未修改。本轮没有新增服务、上传接口或中转协议。
桌面主进程修改需重启控制端 A 后生效。

现场复核确认截图中的同一路径原图已经显示：2048 × 2048，图片已解码，画布没有加载错误。
这项证据覆盖现有远程生成产物的读取与显示。
完整生成、所有导出格式、权限撤销及发行安装包仍须按第 12 节验收。

验证结果：Web 全量 2715 项通过；文件读取、媒体代理、设备窗口与新增原生媒体链路共 43 项通过。
Web 与 Desktop 类型检查、58 个本轮 TS/TSX/MJS 文件的 ESLint、层级检查通过。
已核对本轮 L3 契约、模块成员和父级链接；根地图仍符合当前结构。
用户已有存储审计文档保持原样，其他并行修改未纳入本轮修复。
HTML 资源与原生预览边界补充回归 61 项通过。Web 与 Desktop 最终构建通过。

## 14 云电脑整图设计（2026-11-20）

### 14.1 修复前的故障位置

首页选中海报后，`useDesignCatalog` 调用 `design_catalog`，经目标 runtime 的 `/cap/monkeyai-design/mcp` 读取案例。若目标没有存活、允许远程访问的同名服务，runtime 在转发前返回 HTTP 403 和 `remote_host_unsupported`。前端错误分类遗漏这个码，页面随即显示“未知原因”、MCP 原文和重试按钮。该请求发生在创建会话和调用图片模型之前。[目录入口](../apps/web/src/features/sessions/DesignTaskPicker.tsx) · [目标查找](../apps/runtime/internal/app/remote_capabilities.go) · [HTTP 返回](../apps/runtime/internal/httpserver/remote_capabilities.go) · [错误分类](../apps/web/src/features/sessions/design-resource-error.ts)

远程入口只检查 `capabilityWrites.version=2`、操作恢复方法和四项权限。runtime 可以在没有设计提供方时声明该协议。本地用这组握手字段得到“可用”，把截图中的完整错误交给现行分类器得到 `unknown`。云电脑宿主启动 standalone 的 `serve --engine-bin`；当时的标准发行只内嵌任务引擎。现有设计进程还需要宿主投递启动消息，并通过能力清单声明对 `render` 的依赖。[客户端准入](../apps/web/src/services/acp/capability-writes.ts) · [协议声明](../apps/runtime/internal/app/capability_writes.go) · [独立发行](../scripts/package-runtime.mjs) · [设计进程入口](../apps/design-provider/src/index.ts) · [能力清单](../apps/design-provider/src/capability.ts)

现场核对取故障设备的 runtime 版本、镜像摘要和同一连接的 `_monkeyai/capabilities/list`。看 `design` 是否登记、公开服务是否包含 `monkeyai-design`、`state/missing` 和 `available/reason`。若提供方在线但目录报错，再核对该次请求与提供方的注册、退出时间。若目录正常而生成失败，再查该会话的图片或视频模型、网关授权及生成回执。截图无法确定具体实例的进程状态或账号模型配置。

### 14.2 先修入口和错误提示

- 远程工作台连接时读取目标能力快照，接收 `_monkeyai/capabilities/changed`，重连时重读。结合目标身份、连接代次与 revision 丢弃迟到结果。目录按 UI 服务和读取权限准入；创作还要核对执行能力、远程写协议和写权限。runtime 在实际创建、切换专家和写入时继续校验。
- 首页分类、设计专家、风格选择、会话画布和发送动作共用该判断。确认缺少服务时暂停目录请求，提示“当前设备未提供设计能力，可切换到已启用设计的设备”。能力恢复后自动刷新。断线保留草稿与历史，暂停新提交。
- 识别嵌套的 `error.code` 及 SDK 包装后的 MCP 错误文本。遇到 `remote_host_unsupported` 先刷新能力，按结果说明当前状态。权限不足时说明缺少的权限。目录超时或暂时不可用时保留重试。只有内置风格确实可用时才给出继续创作的提示。

### 14.3 在云电脑上执行设计

1. 首批交付一条可验收的图片路径。用户能选海报、看案例、选图片模型、生成一张图，并在云端工作区重新打开原图。普通会话的媒体工具也要能使用同一图片模型。模型解析复用现有会话级网关接口，凭据只交给执行端能力进程。[网关接口](../apps/runtime/internal/app/auth.go)
2. Linux 单文件内嵌 Node、与桌面共用的 design-provider、整图专家资源和对应架构的 sharp/libvips。给 standalone 增加宿主适配，沿既有能力注册协议启动进程，经私有进程通道交付回环端点和凭据。复用图片隔离预检。进程崩溃时撤回能力并退避重启；普通对话继续运行。
3. 按执行端实际工具开放功能。当前清单缺少 `render` 会标为 `degraded`。首批海报若用到截图验图，随首批交付云端无头渲染及中文字体；只通过纯图片生成的构建仅开放已测路径。UI、Agent 工具清单、预加载和 runtime 准入保持一致。视频生成单独验证模型受理、恢复和成片读取；网页截图、字体枚举、可编辑 PPTX 各自验收后开放。[注册状态](../apps/runtime/internal/capability/registry.go) · [桌面渲染接口](../apps/desktop/src/main/capabilities/render.ts)
4. 工作区、画布、模型调用和产物归云电脑。控制端复用现有 MCP、持久操作及文件读取。无需新增中转业务 API。存量实例使用现有停机更新切换 runtime 发行物。设计组件随目标二进制切换，工作区仍归原实例。只有该实例已有可用升级路径时才显示升级操作。[云电脑更新契约](CLOUD-COMPUTERS.md)

宿主发行契约只读核对至 MonkeyCode 的 `7a3a7bfe`。该版本接受单一 runtime 文件或约定的四个发行文件。设计资源随单文件签名，在实例内由 serve 准备。[宿主发行文件校验](https://github.com/chaitin/MonkeyCode/blob/7a3a7bfe78bc858b0f42cb12c0cb2d93f98c8f75/monkeyai/engine/internal/lifecycle/runtime.go) · [宿主启动命令](https://github.com/chaitin/MonkeyCode/blob/7a3a7bfe78bc858b0f42cb12c0cb2d93f98c8f75/monkeyai/engine/internal/driver/runtime.go)

### 14.4 验收及放量

| 场景 | 通过条件 |
|---|---|
| 旧云电脑有写协议、无设计提供方 | 首页不发目录 POST；设计入口说明原因，普通对话可发、历史可读。模拟截图回包时不再出现“未知原因”。 |
| 提供方晚注册、退出、恢复或权限收窄 | 入口随目标状态更新；只读权限不能生成；旧连接的回包不能恢复写入。远程 Desktop 仍可正常创作。 |
| 新云电脑选海报并生成 | 真实中转上加载案例、选择会话图片模型、得到真实远端文件；断开重连、关闭控制端再打开，仍能读取同一产物。 |
| 目录超时、模型未配置或图片组件失败 | 分别指明失败环节；提交前已知无法执行时不发付费请求。已受理但回应丢失时查询原操作，不重复生成。 |
| 单文件发行及存量更新 | Linux x64、arm64 分别跑安装、隔离探测及生成。旧环境保留已有会话和工作区；失败回退后普通会话可用。 |

### 14.5 单文件构建与验收

在仓库根目录执行以下命令。将 `x64` 换为 `arm64` 可构建并验收 ARM64 包。

```sh
pnpm package:runtime --development --arch x64
pnpm test:cloud-design --arch x64
```

验收已有发行版本的升级和回退时，给 `test:cloud-design` 追加 `--previous <同架构旧程序>`。验收分别从两个单文件释放配套的 OMA，引擎摘要和长度必须与各自的发行清单一致。

Runtime 工作流每个架构交付一个可执行文件。Desktop 与 Linux 独立 runtime 都从 `@monkeyai/design-provider` 的同一入口构建设计服务，共用目录、画布、媒体与 MCP 命令实现。Desktop 由 Electron 主进程启动，另提供 render；独立 runtime 用随包 Node 启动，按 `image-profile.ts` 开放整图工具并使用图片专家提示。新增图片操作只在共享服务实现一次，工具清单由 TypeScript 对照共享工具名检查，双端分别验证宿主能力。

直接执行 `serve --state-dir … --engine-bin …` 时，runtime 先核验状态根中的设计缓存。缓存与内嵌清单不符时，在私有暂存目录校验各文件后切换。升级和回退复用同一启动流程。基础镜像仍须能运行随包的 Linux Node 和原生图片库。

容器验收使用真实的 Linux runtime、引擎、设计组件及设备中转实现。测试资源目录和模型网关位于容器回环地址。测试经过设备授权、读取海报案例、选择会话图片模型、创建画布与生成。不存在的图片模型返回 failed 与 media_model_not_configured。控制端停止设计子进程，在同一 ACP 连接上收到撤回及恢复通知后再次写入。重连后通过设备文件入口读取原始 PNG。两个架构均已通过。生产资源目录、账号授权和模型服务由实际云电脑灰度验收。

灰度先验证新建实例。记录工作区旧文件，使用实际账号生成海报，确认重连后的原图和模型用量。存量实例按现有流程停机更新 runtime，验证同一账号、会话和文件。回退到已知可用的 runtime 后复查原工作区。

### 14.6 独立设备创建设计任务时的素材依赖

空白画布在执行设备直接创建。图片案例的提示词由控制端带入，创建时只保存模板引用。两种情况都无需访问素材目录。风格、设计系统和网页原型或演示任务的模板包按引用逐项准备。内置风格与系统匹配 ID、版本、摘要和可选发布者后直接读取随包文件。跳过风格可唤醒等待中的任务，清空系统直接更新工作区。准备失败会中止创建，错误包含资源类型、ID 和底层原因。

2026-11-23 的现场日志显示设备注册成功，素材令牌接口返回 HTTP 403，随后匿名公开目录连接超时。旧版在新建画布前统一探测目录，空白任务也会收到 `design_unauthorized`。客户端现将 403 显示为设计权限不足，401 显示为登录失效。若匿名目录也不可达，退避期内重试仍保留签发原因。独立设备读取受保护素材仍依赖服务端授予素材访问权，且令牌签发须核对绑定机器。授权迁移见[账号 AI 资源授权方案](RUNTIME-AI-RESOURCE-ACCESS.md)。
