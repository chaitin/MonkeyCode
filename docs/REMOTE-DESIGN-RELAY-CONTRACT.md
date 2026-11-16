<!--
[INPUT]: 依赖正式 relay 源码、现有 MCP/上传/文件协议及本仓远程设计工作树。
[OUTPUT]: 给出后端新增开发项的复核结论、既有接口验收及本仓前置改造。
[POS]: 远程设计的后端交接文档；撤回旧四项开发要求，记录已实现复用方案与尚未执行的正式联调。
[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
-->

# 远程设计后端需求复核与联调契约

源码复核：2026-11-15；本仓实现更新：2026-11-16。

## 1 交接结论

**本次不向后端提交新增功能开发项。**

已核对的中转源码具备所需的 MCP、上传、文件和控制通道。
本仓可通过复用这些通道完成桌面互连设计。
旧版文档要求的写入路由、上传头、长超时和发现标志，全部撤回。
这些要求由本次实现选择产生，不能视为功能本身的必要条件。

**本仓已完成传输收敛。**
持久命令使用既有 MCP，文件使用既有上传，长任务使用原操作查询。
专用写入路由、画布远程上传头、长超时和中转发现位均已移除。
电脑 A 和 B 均需使用包含本次修改的版本。
正式中转和真实双机验收尚未执行，不能把自动测试写成部署验收。
具体实现见[技术方案](REMOTE-DESIGN-PLAN.md)。

本文中的“后端”指 `MonkeyCode/monkeyai/backend`。
电脑 A 是控制端，电脑 B 是执行端。
B 内置的 Go runtime、设计进程和 Electron 宿主均属于本仓。
它们的改造不属于正式后端开发。

后端团队本轮需要核对部署版本、参加联调，并修复实测发现的既有契约问题。
未发现部署问题时，不需要为远程设计提交后端代码。

## 2 核对依据与范围

正式后端只读基线：

- 仓库提交：`ad169c9b946ea04a1fc19a7abff9815d38116a73`。
- `internal/relay/service.go`：入口注册、发现信息、数据通道。
- `internal/relay/proxy.go`：路由权限、CORS、头部隔离、正文与等待限制。
- `internal/app/app.go`：HTTP 服务装配和服务级期限。

本仓基线为 `ace3a8ffd1380d5702408bd72364a5f821f1e942` 加当前未提交的远程设计改动。
本次核对不代表生产环境已部署这些版本。

| 设计能力所需依赖 | 已有实现与核对结果 | 所属端 |
|---|---|---|
| 设备身份、票据、租约和撤销 | relay 已鉴权并签发访问断言；B 的 [remote.go](../apps/runtime/internal/httpserver/remote.go) 复核 | 后端与 B，复用 |
| 创建任务、切换专家、发送消息 | 现有 ACP；设计准入在 [operations.go](../apps/runtime/internal/app/operations.go)、[methods.go](../apps/runtime/internal/app/methods.go) | B |
| 画布、目录、状态和通知 | 已有 `/cap/{server}/mcp`；[远程 MCP 入口](../apps/runtime/internal/httpserver/remote_capabilities.go) 按提供方策略转发 | B，后端透传 |
| 工具权限与会话归属 | [工具策略](../packages/protocol/src/design-remote.ts) 与 [能力目标查找](../apps/runtime/internal/app/remote_capabilities.go) | B |
| 持久受理、去重和结果查询 | [operation.Service](../apps/runtime/internal/operation/service.go) 与既有 `_monkeyai/operations/get` | B |
| 画布与设计状态并发 | [CanvasStore](../apps/design-provider/src/canvas/store.ts)、[命令上下文](../apps/design-provider/src/canvas/command-context.ts)、[任务状态](../apps/design-provider/src/task/task.ts) | B |
| 文件上传、续传与校验 | [上传 RPC/HTTP](../apps/runtime/internal/app/uploads.go)、[上传服务](../apps/runtime/internal/upload/transfer.go)、[原生发送器](../apps/desktop/src/main/upload-transfer.ts) | A/B，后端透传 |
| 上传结果用于画布 | 上传完成已有 `fileRef`；[画布上传消费](../apps/design-provider/src/canvas/export-uploads.ts) 接受 runtime 核验的完成槽位 | A/B |
| 选区附件和 Agent 输入 | [附件引用](../apps/runtime/internal/app/queue_uploads.go)、[输入选区](../apps/runtime/internal/session/capability_selection.go) | A/B |
| 模型配置、凭据、图片和视频生成 | [设计组合根](../apps/design-provider/src/capability.ts) 调用既有模型接口；[视频适配器](../apps/design-provider/src/media/video-backend.ts) 沿用原任务接口 | B 调用既有后端 |
| 风格、模板和设计资源 | [资源客户端](../apps/design-provider/src/catalog/resource-client.ts) 沿用既有 config/token 和资源源 | B 调用既有服务 |
| 字体、截图和可编辑 PPTX | [内部 render](../apps/desktop/src/main/capabilities/render.ts)、[PPTX 导出器](../apps/desktop/src/main/pptx-export.ts) | B 的 Desktop |
| 媒体工程编码、图片版 PPTX 打包 | [媒体导出](../apps/web/src/features/design-canvas/media-project-export.ts)、[图片版导出](../apps/web/src/features/design-canvas/browser-export-pptx.ts) | A 的浏览器 |
| 预览、Range、续签和下载保存 | [远程文件入口](../apps/runtime/internal/httpserver/remote_files.go)、[客户端文件服务](../apps/web/src/services/acp/files.ts) | B 供文件，A 保存 |

后端不新增设计工具表、画布数据库、上传服务、任务中心或设计渲染服务。
现有模型、积分和设计资源接口继续承担原职责。

## 3 原四项为什么撤回

| 旧要求 | 当前代码为什么依赖它 | 收敛方式；均在本仓实施 |
|---|---|---|
| 新增 `POST /write/capability` | [写入适配器](../apps/web/src/services/acp/capability-writes.ts) 旧实现固定请求新路径 | 写命令复用现有 MCP 的 HTTP 数据路由；B 在转发前调用原持久受理逻辑 |
| 放行三个 `X-MonkeyAI-*` 上传头并修改 CORS | [designUploadChunk](../apps/web/src/services/design/index.ts) 旧实现把本机上传协议直接用于远程 | 远程素材与工程写回接入既有 `/uploads/{id}`；不让中转放行内部头 |
| 新路径等待 31 分钟 | 旧 HTTP 处理器等待工具执行结束才回应 | B 持久受理后及时回应；A 按原操作编号查询，直到拿到最终结果 |
| 新增 `capability_writes_v1` 发现标志 | 旧 A 用该标志判断中转是否实现新路由与上传规则 | 不扩展中转协议后，由 B 的现有初始化能力协商持久调用版本 |

### 3.1 大请求限制在什么位置

中转 `routeScope` 已把 MCP POST 放到数据通道。
中转没有对该路径应用 ACP 的 1 MiB 帧限制。
当前 1 MiB MCP 请求限制来自 B 的 `remoteMCPBodyLimit`。
获准持久工具现已接受 20 MiB 命令预算，普通 MCP 仍为 1 MiB。
不能只改 URL，也不能把大正文转移到 ACP WebSocket。

实现保留持久受理、逐工具权限和版本比较。
普通 MCP 透传本身不提供去重。
远程写工具必须由 B 的 runtime 受理，不能直接绕过 runtime 调提供方。

### 3.2 上传限制在什么位置

通用上传已有完整链路：

`创建槽位 → PUT 分块 → 校验完成 → fileRef → 业务消费`

缺省聊天用途上限为 64 MiB，所有远程上传块上限为 1 MiB。
画布普通素材导入上限为 30 MiB，工程导出上限为 16 GiB。
这些是 A/B 的限制；源码位置见[上传记录](../apps/runtime/internal/upload/records.go)、[上传源](../apps/desktop/src/main/upload-selections.ts)和[画布上传](../apps/design-provider/src/canvas/export-uploads.ts)。

中转对 `/uploads/*` 的 64 MiB 限制作用于**单次 HTTP 请求体**。
它不是整个文件的累计上限。
保持现有分块大小，大工程无需后端新增“大文件接口”。

本仓已接入 Blob 暂存、用途限额、独立配额和画布消费后的清理。
不能只放大一个常量，也不能丢弃现有大工程导出能力。
不能让画布永久引用会被上传槽位清理删除的文件。

现有原生发送器读取 `Upload-State` 响应头。
正式中转尚未把此头列入浏览器的 CORS expose 名单。
当前实现复用宿主发送器，没有新增浏览器直传通道。
这避免把新增 CORS 暴露要求再次交给后端。

### 3.3 长任务限制在什么位置

中转的普通 30 秒限制是 `ResponseHeaderTimeout`。
它约束收到响应头前的等待，不是 B 的任务执行期限。
`operation.Service` 已让已受理任务独立于观察连接执行。

本仓在受理落盘后返回操作记录，并用既有操作查询接续。
查询使用原 operationId，不重发生成或导出命令。
未确认持久受理时，不得把断线或超时伪装为“已受理”。
受理 HTTP 不再等待长命令执行完成。
正常受理到最终结果的等待衔接已实现，复用原 ClientOperations 查询循环。

## 4 后端需要核对的既有接口

以下均为已有接口的联调要求，不是新增开发清单。
路由均相对于 `/api/v1/endpoints/{machineId}/proxy`。

| 路径 | 方法 | 当前中转门禁 | 用途 |
|---|---|---|---|
| `/acp` | GET WebSocket | `session:read` | 握手、会话命令、上传控制、操作查询；B 再按方法鉴权 |
| `/cap/{server}/mcp` | POST / GET / DELETE | `files:read` | 工具调用、通知和 MCP 会话关闭；B 再按工具鉴权 |
| `/uploads/{uploadId}` | PUT / HEAD | `files:write` | 原字节分块和偏移确认 |
| `/files/{grant}/...` | GET / HEAD | `files:read`，另验文件凭据 | 文件、Range、下载和预览素材 |

保留现有 `/cap` 的 `files:read` 门禁。
完整设计编辑本来就要求四项会话/文件权限。
后端无需复制 B 的逐工具权限表。
Agent 服务和内部 render 服务仍不直接向远程开放。

部署核对：

1. 确认线上版本具备上述四类入口及现有数据通道。
2. 确认 MCP 的会话头、协议版本、通知流和 DELETE 可用。
3. 确认原有上传请求头和原始字节可通过。
4. 保留现有来源校验、内部头清除、访问断言重签和撤销。
5. 确认外围代理能传递 20 MiB 内的命令和流式响应。
6. 确认上传按块通过，不把整个工程当作单个请求体。

线上网关配置本次未取得，不能凭源码声称已满足第 5、6 项。
若联调发现代理限制，只针对实测配置修正。
不得据此预先新增上传接口、延长全局超时或关闭鉴权。

不新增发现字段，不修改票据格式，不修改数据库。
既有 `runtime_relay` 等发现能力继续使用。
B 的初始化协商由 B 返回，后端不伪造设计能力。

## 5 联调验收与当前证据

本仓中转夹具已恢复现有后端约束：

- 不声明 capability_writes_v1，不接收 `/write/capability`。
- 所有控制端 `X-MonkeyAI-*` 内部头继续剥离。
- `/cap` 按 files:read 进入数据通道；B 再验证逐工具权限。
- 普通响应头等待三十秒；长任务不要求扩展此期限。
- MCP 大正文与 `/uploads/{id}` 分块经过真实 TLS/WebSocket/yamux。

本仓回归覆盖立即受理、重复编号、结果未知、权限隔离、上传摘要、用途限额与画布消费。
最终测试、类型检查与构建结果见[技术方案第 12 节](REMOTE-DESIGN-PLAN.md#12-验证范围)。
原生发送器测试确认只使用既有 Upload-Session-ID、Upload-Offset 请求头。
B 原生完成响应中的 Upload-State 由 A 主进程读取，不要求浏览器 CORS 公开该头。
16 GiB 只验证预算与预留规则，未实传同等大小文件。

正式部署需完成以下联调：

1. 升级 A、B，确认 B initialize 声明 capabilityWrites version 2 与 operations 支持。
2. 通过现有中转建立连接，创建并修改设计会话。
3. 上传图片、视频和音频，确认 B 工作区资产与 A 预览。
4. 执行超过三十秒的生成或导出，确认受理及时返回且最终查询完成。
5. 中途断线并重连，确认只查询原操作且没有重复节点或付费调用。
6. 下载 B 的产物，验证 Range、权限撤销及账号/设备切换。
7. 验证 Mac/Windows 双向与 Electron 22 安装包。

未完成正式联调，不能声称线上环境已可用。
如实测发现既有接口与已核对源码不符，应记录接口、部署版本和失败证据，再确定后端修复项。
没有这些证据时，不向后端提出新的设计专用接口。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
