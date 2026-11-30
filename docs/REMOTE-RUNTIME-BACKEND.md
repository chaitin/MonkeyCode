# 多设备访问的服务端契约

服务端 PR #1401 已有实现。本地联调已验证 MonkeyAI `2a35ff0a` 的桌面托管和独立 runtime 均可连接 relay `ebcf6961`，读取配置，并在同一代次重建数据通道后再次读取配置。基于服务端 90a658e9 的具体任务见[互通修复清单](REMOTE-RUNTIME-BACKEND-FIXES.md)；客户端进展见[实施计划](REMOTE-RUNTIME-MILESTONES.md#4-接口约定阶段)。本仓测试中转替身不能代替真实服务端联调。本文按设备这一稳定目标约定发现、执行身份、连接授权、中转和会话归属。Desktop 托管与独立 runtime 使用相同设备键；运行方式、账号授权和连接各自表达，不新增第二层执行目标身份。

产品行为见[总体方案](REMOTE-RUNTIME-PLAN.md)，定义见[设备与运行时](DEVICE-RUNTIME-DEFINITIONS.md)，排期与场景见[实施计划](REMOTE-RUNTIME-MILESTONES.md)和[验收场景](REMOTE-RUNTIME-SCENARIOS.md)。字段或行为调整须保持这些文档一致。

## 1. 现状与职责

2026-10-17 客户端设备工作台调整不新增服务端接口。默认同窗口切换与可选独立窗口复用同一设备、连接和票据协议。账号资源管理复用已有账号 API，目标执行配置与资源准备继续由 runtime 提供。下文既有资源读取与写入代理保留兼容契约，不代表应用资源页面必须经过远程执行设备。

服务端团队按[远程终端服务端实施契约](REMOTE-TERMINAL-BACKEND.md)扩展既有代理：在 `monkeyai_runtime.features` 声明布尔位 `terminal_ws: true`，新增 `/proxy/terminal` 数据 WebSocket 路径，按 session:control 验权并支持 monkeyai.terminal.v1 子协议。执行端 runtime 结合后端可用性和连接权限返回 `_meta.terminal`；Web 校验版本、解析配置及预算，只读取 initialize，不直接读取发现文档。设备、票据、授权与数据库结构沿用。

截至 2026-10-18，本仓 runtime 与测试中转已经接线。MonkeyCode 的 `feat/remote-terminal` 工作树在 `0c2f7d16` 上完成代理扩展，真实 PostgreSQL 回归和真实 runtime + Web 客户端跨仓测试通过，覆盖执行、断开保活、续接、接管、尺寸和关闭。本轮未部署 115，不能由这些隔离测试推断线上状态。全量后端测试中的账单统计 404 已在未修改的基线复现，完整套件尚未全绿。

同一跨仓探针已补充满额故障回归：8 条终端流加 7 条 SSE 占满，额外常规请求被限流；候选超时、错误 viewId、连续三次替换及权限收缩后重新占满均通过，中转 race 检查无报告。部署代理、实际双机网络和路由重建仍待验证。

终端代理还须支持固定参数 `reattach=1`，为重连候选预留名额：每设备常规终端最多 8 条，候选额外 1 条；现有 16 条数据流中，常规请求合计最多 15 条，保留 1 条给候选。中转先验权再分配流，普通路径不能借该参数抢占保留流。旧流关闭后，按终端与数据流计数将候选原子转为常规连接；5 秒内不能转入则关闭。完整转移规则见[满额重连](REMOTE-TERMINAL-PLAN.md#满额时的重连)，不能只放宽 HTTP 连接数而仍让 yamux 满额阻塞重连。

runtime 在 attach 中校验视图代次及旧附着归属，确认替换后拒绝旧连接输入；中转不解释终端帧。新增 terminal/list 与 get、open、close 一起走 ACP，由 runtime 校验 session:control 并返回当前 profile 的活动实例，不增加服务端 REST 接口或终端表。内存终端状态与协议应答也只在 runtime，不进入中转。

基线：MonkeyAI fb2a3c5、本地 MonkeyCode 4588aa41，2026-10-12 核对。后端路径相对 monkeyai/backend；不代表线上部署状态。

| 范围 | 当前基础 | 交付内容 |
| --- | --- | --- |
| 用户身份 | authorize、token、revoke、metadata；Desktop/Mobile client | 安装授权族、设备绑定、权限、撤销；后续独立 runtime client |
| 设备 | 客户端已有设备资料 PUT；本地后端无 endpoint 模块与表 | endpoints 记录、白名单资料更新、执行证明与访问状态 |
| 中转 | 无 bridge 或 ticket 实现 | 双通道、访问断言、租约与代理 |
| 会话 | sessions 表含 device_id，session 模块仅占位 | 认证宿主写入及可选聚合目录，沿用 device_id |
| 网关密钥 | 已有创建、轮换、撤销接口 | 托管保持原语义；独立执行授权限定到本设备 |

服务端负责用户与设备身份、访问策略和路由。执行设备负责会话、工作区、持久受理与引擎。界面偏好、浏览器登录态与原生视图不进入设备目录。

## 2. 接口范围

首期设备访问入口如下。owner 来自认证上下文，URL 中的 machine_id 只负责定位目标。

| 接口功能 | 请求路径 | 用途 |
| --- | --- | --- |
| 设备列表 | GET /api/v1/endpoints | 查询本人设备、运行方式、能力和状态 |
| 设备别名 | PATCH /api/v1/endpoints/{machine_id} | 修改本人设备的 alias，目录通过 display_name 返回别名 |
| 移除远程执行登记 | DELETE /api/v1/endpoints/{machine_id} | 撤销目标远程访问；独立模式同时撤销专用执行授权 |
| 身份证明与上线 | GET /api/v1/endpoint-bridge，升级 WS/WSS | 设备证明、首次登记、控制和数据隧道 |
| 连接授权 | POST /api/v1/endpoints/{machine_id}/connections | 新建或续期控制端到目标设备的连接 |
| 业务代理 | /api/v1/endpoints/{machine_id}/proxy/* | 白名单 ACP、MCP、上传和文件流 |

客户端现有 `PUT /api/v1/endpoints/{machine_id}` 仍随资料上报工作交付，只更新元数据。上线握手可直接创建设备记录，不以该 PUT 已交付为前提。首期另扩展既有 OAuth 授权族、撤销和发现字段；不增加独立登记、challenge 或 renew REST 路由。

设备设置复用既有 PATCH 接口，提交 `{ "alias": "新名称" }`。别名最多 128 UTF-8 字节，拒绝空白和控制字符；改名不要求目标在线。Desktop 经本机宿主能力连接提交，runtime 先核对 server_id 与用户身份，再使用当前账号 OAuth 写入。成功回执须匹配 machine_id、alias 和 display_name；界面随后更新列表，切换菜单下次打开时重读目录。

独立部署阶段增加 `POST /oauth/device/authorization`、`POST /api/auth/v1/device/decision`，以及 /device 验证页、token 的 device grant、client-requests 展示分支。独立授权与 Desktop 首次握手使用同一设备记录。

聚合会话目录单独交付，经 session_index 能力位开放；首期可以直接访问目标 session/list。当前 Desktop 文件读取统一使用设备代理的 files/，同时校验连接 ticket 与文件 grant。

## 3. 通用契约

### 身份与权限

设备键为 `(owner_user_id, machine_id)`，控制面外再加 server_id。Principal 包含 userId、clientId、grantId、scope、audience、撤销版本，以及通过证明绑定后的 machineId。绑定前不能从请求参数填充可信 machineId。

- 每个 Desktop/Mobile 安装持有自己的用户授权族；执行设备的用户凭据不交给控制端。
- 每个发布授权族只绑定一个 owner/machine，刷新保留绑定；不能凭 token 改绑另一安装。
- 托管 runtime 使用本次 Desktop 授权，独立 runtime 使用限定本设备的执行授权。两者的凭据目录和刷新写入者分开。
- 设备绑定、远程发布和连接申请分别校验 scope；设备私钥证明不自动赋予 OAuth 未授予的权限。
- 普通客户端使用 session:read、session:control、files:read、files:write、resources:manage 等业务权限。device:manage 是显式设备管理；本机宿主和能力凭据只在本机使用。
- 身份绑定使用 device:bind，发布使用 device:publish，连接申请使用 device:connect。会话和轮次上报属于登录宿主的基础能力。
- 独立执行授权可以证明本设备、发布服务和上报自己的会话，不能申请控制另一设备的 ticket。
- 旧 token 不自动获得新增权限。其他用户的设备与不存在的设备，对普通查询统一返回 404。
- 本机 Host、Origin 和 token 检查保持；隧道入口单独建立 AccessContext。缺少 Origin、上下文或自报 capability 不能提升为本机身份。
- 远程 owner-client 不可注册能力、读取内部网关凭据或调用本机宿主管理接口。

Desktop 登录使用 client_id=monkeyai-desktop，在 `/oauth/authorize` 的 scope 参数中显式申请以下权限，以空格分隔：

```text
device:bind device:connect device:manage device:publish files:read files:write resources:manage session:control session:read session:report
```

session:report 仅用于兼容仍声明该权限的旧服务端。客户端复用同一次 OAuth 发现请求，取上述固定清单与 scopes_supported 的交集；未知权限不申请，重复项只保留一次。旧服务端未声明这些权限时省略 scope，保留已有登录语义。远程服务端应在发现中列出已实现的权限，并为 Desktop 配置相应的可授权范围；支持声明不代表用户已获授权。

scope 只进入用户确认的新授权请求。授权码兑换、刷新和撤销不追加 scope；已有授权不会因升级客户端或刷新 token 获得新权限。普通客户端或服务端升级不要求重新登录；只有新增权限超出已有授权，或刷新凭据已失效时，才需要重新授权。以服务端实际批准的授权为准。

### 编码与错误

OAuth 接口使用表单编码及 OAuth 错误形状。新增 REST 与隧道消息使用 JSON，字段使用 snake_case；内部 Principal/AccessContext 保留代码类型命名。ACP 沿用现有消息契约。绝对时间为 UTC RFC 3339，相对租约使用 ttl_ms；ID 为 UUID；含 ticket 或 token 的响应设置 Cache-Control: no-store。

业务错误沿用现有形状：

```json
{
  "error": {
    "code": "device_offline",
    "message": "目标执行端离线",
    "references": { "machine_id": "00000000-0000-4000-8000-000000000001" }
  }
}
```

客户端按 code 分支，message 只用于展示。已转发的 ACP 错误保持 JSON-RPC 形状；中转不把 JSON-RPC 错误转换成 HTTP 成功文本。日志不记录 token、ticket、设备码、文件 grant 或业务正文。

## 4. 设备证明与后续独立授权

### 安装身份与首次发布

Desktop 的新账号目录保存独立 machine_id。旧账号目录沿用安装 UUID。设备证明状态按 server/user 保存，由当前数据密钥封装，在证明前落盘。托管模式在 profile 生成执行种子；全新独立安装从受限密钥文件提供固定种子，设备授权申请与后续证明使用同一公钥。Desktop 和随包 runtime 使用当前账号目录对应的同一个设备标识；一个 owner/machine 只有一套执行绑定。

客户端将设备种子和登记版本保存在原 profile 的 `device.enc.json`。封装复用数据密钥的 AES-256-GCM，写入复用原子替换与文件同步。明文内容固定 server_id、owner、machine 和已确认 issuer。首次建文件前核对原凭据所属服务器与账号；无法解密、归属冲突或落盘失败时保留原文件并拒绝确认。设备密钥不随 OAuth token 换发。

同一文件保存远程开关、待同步撤销和本机状态代次。关闭先停止入口，再持久保存关闭状态；待撤销同步完成前不能重新发布。只认证握手可更新登记版本，但不能清除待撤销状态或开启访问。boot_id、活动 epoch 和 restore_revoked 的临时意图不持久保存。

控制通道 hello 包含 tunnel_version、channel_kind、machine_id、execution_public_key、boot_id、display_name、platform、arch、deployment_mode、intent 与 protocols。protocols 仅包含 acp、runtime_api，两个版本数组各有 1–8 项，取值 1–65535，升序且无重复；签名覆盖声明，运行时仅发送本二进制实际支持的版本。macOS 平台名称使用 macos。intent 为 publish 时建立远程执行服务；intent 为 bind_identity 时只确认账号授权与设备的绑定。用户通过本机开关发起 publish；普通远程客户端不能调用该开关。

owner 和 grant_id 来自认证。服务端按 owner/machine 查询设备，验证权限与登记版本，返回绑定整个 hello 的 challenge。设备签名后，事务重新校验并发版本、公钥与授权，再建立绑定。

- 资料记录存在但尚无执行公钥时，只能在证明成功后补齐公钥和授权绑定。
- 公钥已存在时必须一致；不同公钥返回 device_registration_conflict，不允许元数据 PUT 或重登录直接覆盖。
- 授权族尚未绑定设备时绑定本设备；已绑定其他设备则拒绝，不能修改既有授权族的目标。
- intent=publish 时还检查当前 boot/epoch、访问状态和本机显式启用意图，再激活执行路由。
- intent=bind_identity 不改变运行方式、活动执行授权、远程开关或在线租约，不分派业务。首次保存公钥可递增登记版本；仅给新授权族附加已存在的同公钥绑定不恢复远程访问。
- 已撤销远程访问的 publish 需要用户再次开启时的一次 restore_revoked=true 及新证明。后台重连不持久保存该意图。
- 显式开启的临时恢复意图在本次启用过程中保留到控制 ready 校验并落盘。此前的传输失败可重试；确认后立即消费，不等待 ready_ack 或数据附着完成。后续通道失败不得重新恢复已经再次撤销的访问。
- 并发登记版本变化返回 device_registration_changed，重新 hello/proof；旧证明不能用于新版本。
- 数据附着时，若证明、授权、boot 和 lease_epoch 均匹配，relay 可在原握手内等待控制发布就绪，最长 1 秒。收到通知后复核当前路由和授权。超时、路由消失或代次不匹配时沿用 device_registration_changed，运行端重新发布控制连接。服务端在日志 reason 字段记录具体拒绝原因。
- ready 返回 server_id、machine_id、registration_version、grant_version 和 bound=true。publish 另返回 lease_epoch 和公开地址；bind_identity 确认后关闭连接，不进入 yamux。
- 尚未开启执行授权时，bind_identity 的 grant_version 可以为 0。publish 和 data attach 必须大于 0；任何握手都不能回退本机已保存的授权版本。
- 提交后 ready 丢失，按同 owner/machine、公钥和授权族恢复；保存失败不展示成功，路由只按本连接 epoch 收尾。

首次开启、显式恢复、切换活动执行授权或收窄权限时增加 grant_version，旧 ticket 与远程文件 grant 失效。同设备、同授权的合法网络重连只切换 lease_epoch，重新建立访问断言和租约，不将已有 ticket 一律作废。任何发布切换均不得越过仍有效的不同 boot_id 租约。设备资料更新不触碰安全版本。

从 revoked 显式恢复发布时，同时推进 registration_version，区分恢复前后的条件删除。不能只在撤销时增加登记版本，否则持有撤销后版本的迟到 DELETE 仍会命中新发布。

### 远程关闭后的宿主认证

会话登记 `PUT /api/v1/sessions/{id}` 与轮次上传 `POST /api/v1/sessions/{id}/turns` 使用当前登录凭据。
服务端按上报策略、账号和会话宿主验收。执行设备的证明须独立于远程发布权限。
跨账号或跨宿主写入仍须拒绝，已绑定会话不能仅凭请求头改换宿主。

2026-11-18 核对 MonkeyCode `f51a3b75`。当前 `identity/middleware.go` 的独立运行路由和 `endpoint/execution.go` 的宿主认证仍检查 `session:report`。
服务端需在上述两个写入入口移除业务 scope 门槛，并提供与远程业务权限无关的宿主身份校验。
客户端仍保留旧服务端拒收的统计，并按原游标重试。

证明后的 oauth_grants 保存 user、machine、已验证 keyId 和允许的角色。会话上报验证登录身份、宿主及会话归属。服务端应对本人本机的会话登记和轮次上传免除业务 scope。

托管设备关闭远程只改变远程访问状态和版本，不删除设备公钥、host 授权族的机器绑定。换发同族 token 保留绑定。同一 server/user/machine 重新登录取得新授权族时，保留原本机开关；已关闭时使用 bind_identity 恢复绑定，此动作不建立远程入口或替换发布授权。原开关已开启时，关闭旧连接，用新凭据完成 publish 证明并重新核验权限；不附带 restore_revoked，不绕过服务端撤销。服务器仅提供设备绑定、拒绝发布或已撤销远程访问时，客户端可独立完成 bind_identity。显式退出断开当前隧道并撤销登录凭据，保留本机开关和已有待撤销记录。

独立执行授权被撤销后不能用绑定缓存继续上报。设备绑定、授权族、用户状态和上报策略均需校验。旧 token 未证明设备时只适用未升级的兼容上报路径；不得改写已验证设备的会话宿主，需返回 device_identity_required 并保留待传数据。

### 独立执行的设备授权

`POST /oauth/device/authorization` 使用表单编码，提交 client_id=monkeyai-runtime、machine_id、execution_public_key、display_name、platform、arch。客户端为兼容旧服务端也传入 scope。新版服务端将授权绑定到申请中的设备与公钥，并使用固定的执行端能力。[服务端设备授权契约](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/design/remote-runtime-protocol.md#L118)

采用 [OAuth 设备授权流程](https://www.rfc-editor.org/rfc/rfc8628.html#section-3)。成功返回 device_code、user_code、verification_uri、expires_in、interval，可附 verification_uri_complete。默认 600 秒有效、初始 5 秒轮询；32 字节随机 device_code 只存 hash，短码用服务端 HMAC 索引，按来源和 client 限流。

/device 使用现有浏览器登录、SSO 和 CSRF。已有 client-requests 查询增加 purpose=device，按短码展示冻结的设备、账号、公钥指纹、权限和到期时间；不返回 token、device_code 或私钥。登录关联使用独立设备申请字段，不冒用原 authorization_request_id。

`POST /api/auth/v1/device/decision` 接收 request_id 和 decision。用户批准或拒绝整套设备能力，旧字段 approved_scopes 仅供兼容。批准人来自浏览器会话。申请从 pending 进入 approved 或 denied，过期进入 expired，并发回答返回 device_request_resolved。已撤销设备的恢复须明确批准。

`POST /oauth/token` 增加 device_code grant。pending、slow_down、拒绝、过期、重复消费按协议返回。兑换事务锁定申请、确认 owner/device、公钥与权限，签发专用授权族并标 consumed；只有一次成功，提交后响应丢失需重新授权。

成功响应包含 server_id、machine_id 和 grant_id。scope 为兼容字段。执行端验证 /api/v1/me 后原子落盘，控制握手证明后才能发布执行服务；待证明授权不能上报为已上线。取消或落盘失败撤销未采用的凭据，--json 不输出秘密。

设备码 token 响应须包含非空 access_token/refresh_token、Bearer token_type、正整数 expires_in 和上述三个小写 UUID。客户端接受固定授权回执，也接受省略 scope 的回执。身份不匹配时撤销刚取得的 token。发现、验证地址和 token/revoke 端点必须与配置的 server 同源。设备码流程拒绝重定向，使用发现文档声明的设备授权入口。真实服务端联合验收仍待完成。

interval 省略时使用 5 秒，slow_down 每次增加 5 秒；expires_in 和 interval 使用整数秒，设备码有效期客户端最多接受一小时。尚未兑换时取消只停止轮询，待服务端申请记录到期；已经取得 token 后，用户校验、归属校验、保存失败或取消会撤销该 token。兑换网络失败不自动重新申请设备码，也不把未知结果当成成功。

同设备重授权保留安装身份和公钥，替换专用执行授权。同机托管接管沿用原 machine_id、私钥和会话数据，先停止旧执行进程，再经新独立授权证明切换 deployment_mode；解绑原 host_grant_id，但不撤销 Desktop 自身的用户授权。

执行端通过账号资源接口访问模型与知识库，资源模块校验账号的业务权限。网关密钥签发仍校验设备绑定。连接其他设备需要控制端授权。独立发布要求 runtime_relay 与 device_grant，hello 使用 standalone，设备上报 client_type 使用 runtime。

首个用户安装面向 Linux Server，见 [Headless 安装设计](RUNTIME-INSTALLATION-PLAN.md)。安装器以最终运行账号完成现有设备码 login，退出后再由 systemd 启动 serve；安装状态复用本机记录和 status，公开设备回执由安装器生成。自有服务器接入不另增安装配对 REST 接口。客户端发行链路负责完整包，服务端团队仍需验证上述执行授权和上线契约。Desktop 原地接管后续单独验收。

凭据中保存实际 client_id，贯穿登录、刷新和撤销。旧凭据按 desktop client 解释，独立 token 不得使用 desktop clientId 刷新。

## 5. 安装授权与撤销

刷新和撤销继续使用既有 OAuth 端点。为 public client 保存轮换链和授权族，发现已轮换 refresh token 被重放时按族失效；不能仅删除当前 token 行。依据 [OAuth 安全最佳实践](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14)。

客户端刷新使用自己的 client_id；刷新链保持同一个 grantId。首期托管 runtime 与其 Desktop 属于同一安装授权。Desktop logout 会关闭它的出站隧道及它申请的目标连接，其他机器的授权和已受理任务不受影响。后续独立 runtime 与 Mobile 各持独立授权。

| 事件 | 服务端动作 |
| --- | --- |
| Desktop logout | 撤销安装授权族和其目标 ticket，关闭该安装托管 runtime 的隧道；目标机器随后按本机退出流程停止 runtime |
| 移除托管设备的执行登记 | 标记 revoked、递增 grantVersion，关闭该目标的隧道和访问；保留本机 OAuth、网关密钥与已受理任务 |
| 后续 Mobile logout | 只撤销该安装授权族及目标连接 |
| 独立 runtime logout 或移除独立设备的执行登记 | 撤销独立执行端授权、网关密钥与关联访问 |
| 用户禁用 | 拒绝该用户的新访问，停止租约续签并关闭关联中转 |

撤销先持久化，再执行连接关闭与通知。通知失败可重试，持久状态保证旧凭据不会重新放行。网络分区中的本地命令是否已停止，不能由控制面推断；界面区分授权已撤销和远端已确认停止。

### 设备列表接口

`GET /api/v1/endpoints?page=1&page_size=100` 使用 Desktop/Mobile 用户 OAuth，只返回当前 owner 的记录。支持 capability=execute 过滤；控制端选择器同时核对执行能力、访问状态和在线状态。

响应沿用服务端平铺分页格式：items、total、page、page_size，目录版本 version 放在同一级。items 每项包含 machine_id、display_name、platform、arch、execution_supported、remote_access_state、deployment_mode、status、last_seen_at、runtime_version、engine_version、protocols、capability_summary、engine_health；在线时可含 boot_id。独立 runtime 在发布 hello 中携带可选的 runtime_version。该字段仅供版本展示，不参与 v1 设备证明载荷。控制端保留目录返回的版本；旧设备的空值表示未知。

page 从 1 开始，page_size 是每页条数，total 是符合筛选条件的总条数。首版客户端每页读取 100 条，最多 1000 条。version 在一次分页读取期间保持相同；发生变化、重复 machine_id 或出现其他 owner 时拒绝本次目录，不拼接不同快照。protocols 使用 acp、runtime_api 版本数组；缺少共同版本的设备显示不可连接。

目录结构示例（省略不影响连接判定的展示字段）：

```json
{
  "items": [
    {
      "machine_id": "00000000-0000-4000-8000-000000000001",
      "display_name": "Windows 工作电脑",
      "platform": "windows",
      "arch": "amd64",
      "deployment_mode": "desktop_managed",
      "execution_supported": true,
      "remote_access_state": "enabled",
      "status": "offline",
      "protocols": { "acp": [1], "runtime_api": [1] }
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 100,
  "version": 1
}
```

version 为非空字符串或非负 JavaScript 安全整数，由服务端维护目录快照版本。没有符合筛选条件的设备时返回 items=[]、total=0，并保留 page、page_size 和 version；items 和 total 不能省略或为 null。外层不再使用 endpoints/pagination。执行能力、远程开关与协议范围须来自执行登记和能力状态；资料记录的 status=active 和单个 protocol_version 不能替代这些信息。

仅上报资料或仅作为控制端的记录不是可连接执行目标。未启用远程的本机由受信任本机通道访问。status 区分 online、offline、auth_required、draining、updating、incompatible、revoked；由租约和授权推导，不把最后资料上报时间当成在线。

不存在可用执行绑定时不申请票据；协议无交集返回 upgrade_required，暂时离线返回 device_offline。目录过滤不能代替连接和代理入口的逐次归属检查。

### 移除远程执行登记接口

`DELETE /api/v1/endpoints/{machine_id}`，要求 owner 的管理权限。成功返回 204；本人重复删除同一撤销记录仍返回 204，其他用户不可区分记录是否存在。

首次撤销原子增加 registration_version 与 grantVersion，清除待激活绑定，关闭当前隧道并失效目标 ticket 和文件 grant。撤销前的 hello、旧 challenge 和旧 proof 都不能在撤销之后激活登记。

客户端自动同步关闭时，DELETE 携带 `If-Match: "<registration_version>"`。目标已经 revoked 时重复请求仍返回 204；目标已恢复且版本不匹配时返回 412 device_registration_changed，不执行关闭。这样，旧网络请求迟到不会撤销用户重新开启的连接。版本未知或已变化时，客户端先用只认证握手取得当前登记版本，再按用户仍有效的关闭意图重试。

该操作不删除设备资料、已验证公钥、工作区或对话文件。托管模式下保留授权族的机器绑定和上报权限，只移除远程访问，不撤销共享的 Desktop 登录、模型密钥或停止本机任务。后续独立模式按上表撤销专用执行授权；界面按 deployment_mode 明确展示影响。仅有资料且无执行登记时，不因此撤销控制应用登录。

## 6. 接口发现与连接授权

### 扩展已有发现接口

在 `/.well-known/oauth-authorization-server` 保留现有字段，增加 monkeyai_runtime 对象。device_authorization_endpoint 与 device grant 声明仅在服务端独立授权实现后发布。产品扩展如下：

| 字段 | 用途 |
| --- | --- |
| server_id | 稳定控制面实例 UUID |
| bridge_url | 受部署配置约束的 WS/WSS 地址；协议与 issuer 对应 |
| files_origin | 与 issuer 协议一致的 HTTP/HTTPS 签发链接 origin，不含路径或凭据；当前 Desktop 仅用它校验原链接，实际读取走 http_base |
| preview_origin_template | 可选；仅在支持 HTTP 产物隔离时发布，按已授权产物生成独立执行 origin |
| access_signing_keys | 带 kid 的公钥集合，用于执行端验证访问断言 |
| runtime_api、tunnel_versions | 受支持版本范围 |
| features | device_binding、desktop_managed、runtime_relay、device_grant、session_index 等独立能力位；未实现的能力不发布为可用 |

features 的值均为布尔值。终端扩展实施后可增加 `terminal_ws: true`；缺失或 false 时不开放远程终端，也不影响执行端的本机终端。该扩展不使用数字版本位，终端业务版本由 initialize 中的 `_meta.terminal.version` 表达。

在线执行端每分钟重新发现；本机状态页的主动刷新也触发一次合并请求。签名公钥原地更新，未知能力位不触发重连。`terminal_ws`、bridge_url 或 files_origin 变化时，执行端关闭旧访问连接并用原授权重建隧道，控制端沿既有重连流程重新 initialize。该过程不重新登录、不改变远程访问开关，也不结束执行端已有任务或终端。能力撤回后，新连接不再声明该能力。

发现的临时网络故障和 5xx 不主动断开在线隧道，访问租约仍按自己的期限核验。协议不兼容、无效声明或必需能力撤回时先停止访问；若设备已保存开启状态，继续按现有指数退避重新发现，校验通过后用原授权重建隧道。身份改变、凭据失效、权限拒绝或明确撤销仍停止自动恢复。暂停和关闭优先于迟到的发现结果；自动重连不携带新的恢复撤销意图。

客户端沿用用户配置的 server 协议，无需额外开关。HTTP server 使用 HTTP API、WS 隧道和 HTTP 文件地址；HTTPS server 对应 HTTPS、WSS 和 HTTPS。issuer 必须与 server 一致；发现地址协议不匹配时拒绝，不自动换协议重试。发现文档必须不带凭据就能读到：返回 404、跳转、401、403 或登录页之类的非 JSON 响应时，视为服务端未提供扩展。没有保存开启状态时，只显示尚未提供远程访问，不主动重试；已开启的执行端按前段停止访问并退避发现。部署在 SSO 网关之后的服务端需要放行这个路径。网络失败和 5xx 等其他状态码按故障重试；声明了 monkeyai_runtime 但内容不合规才按配置错误处理。代理 http_base 固定为 server 基址加目标设备路径；签发的原始文件链接须匹配 files_origin，归一后的文件地址须匹配 http_base。

公钥直接随该发现响应发布，首期不新增专用公钥端点。只从已确认的 issuer 更新，沿用其 HTTP/HTTPS 协议，不能采纳客户端或资源目录指定的任意地址。新公钥先发布再签发，保留覆盖缓存和有效租约的重叠期。HTTP/WS 不提供传输加密；此选择不改变签名、归属、权限、期限和禁止重定向的校验。

access_signing_keys 最多 8 项，每项为 `{kid, algorithm: "Ed25519", public_key}`。kid 为 1–64 位字母、数字、下划线或短横线；public_key 为 32 字节公钥的规范 base64url。拒绝重复 kid、未知算法或无效公钥。声明 runtime_relay 时必须发布有效公钥；客户端先验证整组，再原子替换。

device_binding 表示只认证握手和设备绑定授权已经可用；runtime_relay 表示远程业务代理已经可用。缺少能力时，客户端保留原本机功能，不调用未实现入口或自动扩大旧 token 权限；未升级的旧设备上报仍按声明的兼容范围运行。

### 连接授权接口：创建或续期连接

`POST /api/v1/endpoints/{machine_id}/connections`，使用 Desktop/Mobile 用户 OAuth。

创建请求包含 supported_protocols，例如 `{"acp":[1],"runtime_api":[1]}`，可通过 scopes 限定访问范围。省略 scopes 时，默认选择登录授权和设备策略共同允许的普通业务权限，包括获准的 resources:manage；device:manage 等设备管理权限不进入业务票据。完整 Desktop 配置视图需要 resources:manage；显式只读连接仍按其请求范围授权。

续期增加 connection_id，省略 supported_protocols 时保留原协商版本。省略 scopes 的续期保留原权限，显式 scopes 只能收窄；增加权限需要建立新连接。服务端检查用户、client、授权族、设备归属和当前策略，不能只核对相同 userId。协议无交集时返回 upgrade_required，不签发不可用连接。

同一入口返回 200：

```json
{
  "connection_id": "00000000-0000-4000-8000-000000000002",
  "machine_id": "00000000-0000-4000-8000-000000000001",
  "http_base": "https://control.example.com/api/v1/endpoints/00000000-0000-4000-8000-000000000001/proxy/",
  "ticket": "opaque-random-ticket",
  "ticket_version": 1,
  "expires_at": "2026-10-12T08:15:00Z",
  "expires_in": 900,
  "server_time": "2026-10-12T08:00:00Z",
  "scopes": ["session:read", "session:control", "files:read", "files:write"],
  "protocol": { "acp": 1, "runtime_api": 1 }
}
```

ticket 使用 32 字节随机值，默认有效期 15 分钟，只存 hash。控制面按自己的时间校验；客户端以 expires_in 安排提前续期，计入请求耗时，不能把目标机器墙钟当作票据有效性依据。绑定 server、user、client grant、设备、connection、scopes 与 grantVersion；不授予控制面账号管理能力。

http_base 从受信任的部署配置生成，不采纳客户端的 publicBase 或任意 Host/转发头。票据失效和权限收窄必须传播到已有代理流，不能只检查建立连接的瞬间。

控制端本机 runtime 会把发现结果中的 files_origin 附加到宿主 DeviceTicket/RuntimeEndpoint，供主进程校验签发接口返回的原始文件链接。实际文件请求统一使用 http_base。files_origin 是客户端内部字段，不要求连接接口再增加一次发现请求或重复返回同一配置。

每次建立远程 ACP 连接前，Web 先取得宿主当前票据，再沿原逻辑连接核验该票据，刷新可信文件域名。已有在途续期先完成，再核验其返回的票据；不能只提交旧 ACP 曾用过的 token。核验失败不回退旧端点，成功后才 initialize 并绑定文件读取器。此流程复用现有票据接口，不扩大权限或增加逻辑连接配额。

首版控制客户端要求 http_base 等于当前服务器基址下的 `/api/v1/endpoints/{machine_id}/proxy/`，并拒绝连接接口的重定向。与请求目标不符的 machine_id、续期返回另一 connection_id、无共同协议、无效权限或不合理剩余寿命均拒绝。runtime 从 expires_in 扣除请求耗时，main 再用单调计时安排续期，不向界面提供 OAuth。

续期规则：

- connectionId 不变，票据原子轮换，ticket_version 单调增加。客户端对同一连接串行续期，不采用迟到的旧版本响应。
- 过期或撤销的 connection 不能通过续期复活；仍有效的用户授权可以另建连接。
- 原票据最多宽限 30 秒且不超过原 expires_at，供轮换中的 HTTP 请求使用。撤销或权限收窄不享受宽限。
- 更新已连接的 runtime 访问租约，避免每 15 分钟强制重建 ACP。
- HTTP 客户端从 credential supplier 读取最新票据；WebSocket 重连使用当前票据。
- runtime 离线返回 503 device_offline，不返回不可路由的连接。Mobile 回到前台后重新确认凭据和目标状态。

普通客户端离开时关闭自己的 ACP/MCP 连接并释放本地 ticket。服务端按断连与到期回收资源；关闭 socket 不等于撤销已签发 ticket，强制失效仍走授权族或 runtime 撤销。

## 7. 执行端主动连接与隧道

### 上线与隧道接口：认证握手

runtime 使用 OAuth Bearer 连接 `/api/v1/endpoint-bridge`。查询参数包含 channel_kind=control 或 data、tunnel_version。Upgrade 前核验用户、client、scope、版本和限流；具体设备与用途在 hello 后确认。

Upgrade 前的拒绝仍使用 REST 错误信封。无效登录返回 HTTP 401 与 error.code=invalid_token；权限不足返回 HTTP 403 与 error.code=permission_denied。客户端保留这两个已知原因，未知正文不作为错误文案透传。发现中的能力位只表示服务端支持，不代表当前 OAuth 授权已包含第 3 节权限；旧登录需通过新授权取得这些权限。

1. 控制 hello 使用第 4 节字段；数据 hello 必须包含 machine_id、boot_id 和当前 lease_epoch，不能执行 bind_identity、发布或恢复。
2. 服务端冻结 hello，读取 owner/machine 登记版本，返回 server_id、owner_user_id、challenge_id、nonce、ttl_ms、server_time、grant_id 和 registration_version。challenge 绑定当前 WebSocket，签发端用单调钟执行 60 秒期限。
3. proof 覆盖规范化 hello 与完整 challenge，包括 server、owner、machine、授权族、公钥、版本、用途、通道、nonce、期限与数据通道 epoch。握手中不能替换字段，各签名用途不可互换。
4. 事务重新核验权限、版本和公钥。bind_identity 只绑定授权族；publish 才检查活动进程并建立执行绑定、分配 epoch；data 只附着同 boot、同活动授权的现有 epoch。
5. ready 返回登记结果；客户端保存并确认后，publish/data 才进入二进制 WS/WSS/yamux。bind_identity 确认后关闭，不返回业务地址或建立访问租约。

失败不覆盖原设备身份。ready 丢失不回滚已提交的设备绑定，只收尾当前 epoch 的临时连接；再次证明恢复同一 owner/machine。旧连接的关闭回调、ready 和心跳不能清除新租约。

publish ready 的 public_addresses 包含 http_base 与 files_base。http_base 为设备代理前缀，files_base 为 `{files_origin}/endpoints/{machine_id}/files/`。它们来自部署配置并绑定 epoch，不能取自业务参数、Origin、Host 或转发头；部署变更需重新协商。

### 设备证明的规范编码

设备证明使用 Ed25519。签名输入为以下固定顺序数组的 UTF-8 JSON；无空白，不对原始 JSON 对象的成员顺序签名：

```text
[
  "monkeyai.endpoint.proof.v1",
  [tunnel_version, channel_kind, intent, machine_id, execution_public_key,
   boot_id, display_name, platform, arch, deployment_mode, lease_epoch, restore_revoked,
   protocols.acp, protocols.runtime_api],
  [server_id, owner_user_id, challenge_id, nonce, ttl_ms, server_time,
   grant_id, registration_version]
]
```

省略的 lease_epoch 编码为 0，省略的 restore_revoked 编码为 false。整数限制在 JavaScript 安全整数范围。UUID 使用小写规范形式；签名前不改写字段。server_time 使用 UTC 的 `Z` 形式，保留原来的小数位。

字符串使用 JSON 标准转义；额外把 `<`、`>`、`&`、U+2028、U+2029 编为小写十六进制 `\uXXXX`，与 Go `encoding/json` 一致。公钥、32 字节 nonce、64 字节签名采用无填充的规范 base64url。拒绝未知或重复握手字段、大小写别名、无效 Unicode、null 和不安全整数。

proof 消息包含 `type=proof`、challenge_id 和 signature。ready_ack 包含 `type=ready_ack`、registration_version，以及 publish/data 的 lease_epoch。本机状态代次已变化或 ready 不能持久保存时不发确认。期限由挑战签发端校验，纯签名验证不能代替期限、授权族和版本核验。

Go 实现在 `internal/tunnel`；TypeScript 编码与 Schema 在 `packages/protocol/src/device-tunnel.ts`。共享向量为 `packages/contract/vectors/device-proof.json`，覆盖 publish、bind_identity、data 及非 ASCII 字符。

### 进程冲突：活跃进程优先

同一 owner/machine 已有尚未失效的控制租约时，不同 boot_id 的 publish 返回 device_process_conflict，不改变路由、epoch 或活动执行绑定。bind_identity 不争抢路由，数据连接只允许附着当前 boot/epoch。客户端停止快速自动争抢，显示冲突；未失效租约内的发布重试不能重新计时或占用身份。

原控制连接明确关闭并完成按 epoch 的租约释放，或 45 秒失联租约到期后，新 boot_id 才可接入。同 boot_id 网络重连可在证明后原子切换 epoch，旧连接随后失效；数据通道不参与控制权竞争。移除/恢复等显式身份操作仍必须走各自授权与版本检查，不能当作后台自动抢占。

记录不同 boot_id 的活动连接与反复冲突，区分重启、重连和疑似克隆。正常 boot_id 变化本身不触发克隆结论；克隆副本应重新登记独立身份。在线租约只限定路由，不能保证停止分区中的旧执行进程。

### 流类型与控制消息

采用控制与数据两条独立 WebSocket/TCP，按 server 协议选择 WS/WSS，每条通道一份 yamux session。逐流窗口不能消除底层 TCP 阻塞、共享发送队列或同一 ACP 流的大消息阻塞。双通道提供独立重建和故障隔离，不代替逐流及总量预算。控制面打开业务 stream，runtime 将其交给专用 HTTP listener，业务继续使用已有 HTTP/WebSocket。

服务端接口约定冻结 stream 类型标识与控制消息接口结构定义，至少覆盖 heartbeat、access_lease_request、access_lease_update、connection_revoked、device_revoked、status 和 draining。心跳及授权消息拥有独立有界发送预算，不能在持有会话锁时等待网络。

控制流保持在隧道内部，不经业务代理接口开放。字节流适配不要求 HTTP/yamux 与 WebSocket 消息一一对应。coder/websocket 的 NetConn 会取消原 ReadLimit，底层 deadline 到期还可能关闭整条连接；需显式验证消息预算、逐流期限与整隧道生命周期，不能直接沿用握手 context。

首版用流的发起方向区分业务与内部控制。控制面打开的流进入执行端业务 listener，Host 固定为 device.internal。runtime 在控制通道反向打开的流进入中转内部 listener，Host 固定为 relay.internal；数据通道不承载这些内部入口。每个 listener 都绑定已认证的 owner、machine、boot、epoch 与活动执行授权，不能从 HTTP 参数重新认领设备。

| 内部路径 | 请求与回应 |
| --- | --- |
| POST /_control/access-lease | 请求为 access_lease_request；成功返回 `{signed}`。已知失效返回 `{revocation}`，供 runtime 立即验签断连；核验暂不可用返回 503 和 `{code}` |
| GET /_control/events | 返回 application/x-ndjson；首条为 ready，之后为 heartbeat、refresh 或 revocation |
| GET /_control/status | 返回 lease_epoch、data_online；确认数据通道完成附着后才报告该通道可用 |

事件每条不超过 64 KiB。refresh 带 connection_id，只触发签名租约重新核验；revocation 带 signed，不接受明文身份头替代。中转每 15 秒发送心跳；runtime 连续 45 秒收不到有效事件时关闭本 epoch 的访问。事件流结束或无法验签时结束整个 endpoint，防止静默漏掉撤销。

通知队列有界。消费者持续不读或队列溢出时关闭控制事件流，不在设备锁内等待网络。控制流不携带 OAuth 或本机 token，也不通过代理公开。普通 ticket 轮换发送 refresh，权限收窄和授权撤销发送签名 revocation；执行端的 20 秒续租作为额外核验。

数据通道重连独立于控制循环。重连期间继续收取撤销、心跳并续租，重试间隔从 100 毫秒退避到最多 5 秒。控制通道或事件流结束时，同时结束数据通道和观察连接；已受理任务由运行时业务生命周期决定，不能由中转取消。

relay 每 15 秒探测控制通道，连续 45 秒没有有效 Pong 时回收路由。runtime 按控制事件判活，仍回应 relay 的 Ping。控制事件流结束或授权撤销时，runtime 取消同代次的数据附着和访问。仅数据通道断开时在原代次重建。发布失败按带抖动的指数退避重试，完整上线后重置等待。

### 访问断言与租约

中转去掉客户端自报的内部身份头，为业务连接签发访问断言。必含 server_id、machine_id、owner_user_id、connection_id、client_grant_id、scopes、grant_version、lease_epoch、issuer、audience、用途和 kid；expires_at 是控制面到期时间，用于控制面校验和诊断。

runtime 验签后仍须关联同 connection_id、授权版本和 epoch 的有效访问租约，才能建立 owner-client AccessContext。不能只验证签名，也不能按 initialize role 或缺少 Origin 授权。绝对期限不直接与目标机器墙钟比较。

#### 签名消息格式

中转通过 `X-MonkeyAI-Access` 传递访问断言。该头只在隧道内部存在，执行端不得转发给能力服务。消息格式为 `base64url(UTF-8 JSON) + "." + base64url(signature)`；signature 使用 Ed25519 签署 ASCII 前缀 `monkeyai.access.signed.v1.` 加第一段原文。各段无填充，编码后总长不超过 16 KiB。验签使用原始载荷字节，不重新排列 JSON 后验签。

断言、租约回应和撤销消息都包含 issuer、audience、kid 和 type。issuer 使用发现接口确认的规范值，audience 固定为 monkeyai-runtime。type 分别为 `monkeyai.access.assertion.v1`、`monkeyai.access.lease.v1`、`monkeyai.access.revocation.v1`；不同用途不可互换。拒绝未知、重复或大小写别名字段，以及 null、无效 Unicode 和不安全整数。

断言与租约回应的 authorization 对象包含 server_id、owner_user_id、machine_id、connection_id、client_grant_id、grant_version、access_version、lease_epoch 和 scopes。scopes 按 ASCII 升序排列且不重复，只包含本版业务权限：session:read、session:control、files:read、files:write、resources:manage。本机能力身份和设备管理权限不进入此对象。

access_version 是同一 connection_id 的权限代次。正常 ticket 轮换只增加 ticket_version；权限变化另增加 access_version。执行端看到更高权限代次的有效断言后立即停止旧代次连接。同一代次不能改变权限集合或授权族。设备 grant_version 或隧道 lease_epoch 不匹配时直接拒绝。

访问断言另带 expires_at。expires_at 与 server_time 均以 UTC Z 字符串序列化，包括数据库读回的时间；不能随服务端进程时区改变格式。执行端在首次授权时，将两者按本次 nonce 对应的签名回应比较，拒绝已过期断言；两者均来自控制面，不使用执行设备墙钟。租约仍以本地请求起点和相对 TTL 限定寿命。

租约请求包含 `type=access_lease_request`、authorization、nonce、lease_seq、boot_id 和 require_fresh。nonce 是 32 字节一次性随机值；lease_seq 是单调递增的安全整数。新的 HTTP/ACP 访问使用 require_fresh=true；既有观察连接的后台续租可以为 false。

签名租约回应包含完整 authorization、nonce、lease_seq、boot_id、ttl_ms、ticket_remaining_ms、auth_age_ms、server_time 和 verification_state。ticket_remaining_ms 不超过 900000，也不超过当前票据实际剩余寿命；auth_age_ms 是距上次权威核验成功的毫秒数，必须小于 180000。ttl_ms 不超过 60000、票据剩余寿命和剩余核验宽限的最小值。

回应必须匹配当前调用等待的 nonce，不能使用另一并发请求的合法回应。runtime 按 connection_id 串行执行首次核验和续租，其他连接独立推进。取消交换时回收 nonce；记录仍受每设备 8 个有效连接、64 个在途交换及 1024 个连接版本记录限制。版本记录达到上限后拒绝新增，不能通过丢弃撤销记录恢复旧权限。

撤销消息包含 server_id、owner_user_id、machine_id、lease_epoch 和 boot_id。连接撤销另带 connection_id、access_version，永久拒绝本 epoch 内不高于该版本的请求；省略这两项表示撤销整个设备隧道的访问。旧 boot/epoch 的通知不能影响新连接。

Go 消息与验证实现在 `internal/access`。独立 Node 签名向量位于 `packages/contract/vectors/access.json`，覆盖断言、正常租约、宽限租约、连接撤销和设备撤销。

相对租约用于首次接入与续租，正常 TTL 为 60 秒、续租间隔 20 秒，距上次成功核验的最长时间为 180 秒：

1. runtime 记录本地单调起点 t0，发送 access_lease_request，包含 connection_id、nonce、lease_seq、boot_id 和 epoch。
2. 控制面核验用户、授权族、connection 与策略，返回签名的 access_lease_update，绑定请求字段、权限、版本、ttl_ms、server_time 与 verification_state（fresh 或 grace）。ttl_ms 不超过 60 秒、原 ticket 剩余寿命和 180 秒未重新核验的最长时间的剩余额度。
3. runtime 只接受匹配本次请求且未消费的回应，拒绝旧 boot/epoch、重放和迟到旧序号；本地截止点为 t0 + ttl_ms，不从收到回应时重新起算。到达时已超期则拒绝。
4. 首次租约建立前不分派业务；续租只更新匹配授权的期限，不扩大权限。收到撤销时保存失效版本并清除待续租请求，旧 nonce 或版本不能恢复连接；没有有效续租或达到宽限硬上限时收尾观察连接，已受理任务独立运行。

### 授权核验失败时的访问规则

采用有界宽限：仅在授权核验暂时失败而中转仍通时，延续已建立且核验通过的连接。max_auth_staleness 固定为 180 秒，从最后一次权威核验成功起算，不是在 60 秒租约到期后再加三分钟。硬截止点为原 ticket 到期与最后核验成功后 180 秒中的较早者。

正常续租保持 60 秒 TTL；故障时可按已验证状态短续租，但不能超过上述硬截止点。失败的查询、命中同一缓存记录或发出一次续租都不能更新最后核验成功时间。缓存缺失、进程重启无法恢复可信核验记录、已知撤销或超期时拒绝授权。

| 故障期间的访问 | 行为 |
| --- | --- |
| 已建立的 ACP/MCP 连接 | 按原 scope 继续既有目标内的读写、创建/发送、审批和取消；不扩大权限 |
| 已核验的在途文件传输 | 受原文件授权与宽限硬截止点共同限制，先到即停止访问 |
| 新 connectionId、已断业务连接重建、ticket 签发/轮换、扩权、登记 | 要求实时核验，失败返回 authorization_state_unavailable，不以旧缓存建立授权 |
| 新文件 grant 或新的独立文件访问 | 仍需该入口的有效核验；不得借宽限签发越过授权边界的新凭据 |

撤销推送立即使已知授权失效，不享受宽限；通知丢失的残留访问受 180 秒和原 ticket 到期共同约束，不能延长到任意剩余 15 分钟。故障界面显示授权核验暂不可用与剩余宽限，任务执行与观察连接关闭仍分开。

控制面可合并查询并按授权族缓存、失效；只有从权威来源成功核验才能推进最后成功核验时间。中转链路本身中断无法靠宽限继续通信。分别注入 30/90/180 秒以上核验故障、撤销丢失、旧回应重放和中转断开；验证恢复、硬截止与任务不重复执行。

### 时间来源、偏差与休眠

| 对象 | 时间依据 | 校验与恢复 |
| --- | --- | --- |
| ticket | 控制面时钟 | 目标墙钟不参与；客户端按剩余寿命安排续期 |
| challenge | 签发端连接内的单调期限 | 单次消费；runtime 回显挑战，不对比两台机器的墙钟 |
| 访问租约 | runtime 本次请求 t0 + 返回 TTL | 防重放、计入在途耗时；进程重启后重新建立 |
| 文件 grant | runtime 根据受信任控制面授时估算的时间 | 校验 issued_at、expires_at、最大寿命与有限偏差 |

server_time 随匹配 nonce 的控制回应返回。runtime 记录请求往返时间、墙钟偏差和授时不确定度，用单调经过时间推进估算，不修改系统时钟。首版最大授时年龄为 120 秒，不确定度上限为 5 秒；无法满足时返回 clock_sync_unavailable，不能无限放宽 grant 期限。

文件 grant 的跨机校验最多允许 5 秒偏差；中转同时限制签发时间不能任意超前、expires_at - issued_at 不超过 5 分钟。runtime 以回应接收时刻为单调起点，估计控制面时间为 server_time + RTT/2，不确定度为 RTT/2 + 1 毫秒。签发窗口保守扣除不确定度，并限制在原票据剩余寿命内。诊断提供 usable、clock_offset_ms、rtt_ms、time_uncertainty_ms 和 time_reference_age_ms；usable 只说明授时质量，不代表当前授权仍有效。

平台休眠时单调钟行为不一致；检测到休眠恢复、进程重启或异常长停顿，暂停远程分派并重新确认租约和授时。墙钟跳变不能重置租约寿命，长延迟的旧回应不能恢复过期授权。

### 代理与网络适配

现有 Go HTTP 客户端使用默认 Transport，代理来自 HTTP_PROXY、HTTPS_PROXY、NO_PROXY；它不自动读取 Desktop 的系统代理或 PAC。远程 bridge 尚未实现，接口约定阶段必须声明 Desktop 与独立 runtime 各自的代理配置来源和支持矩阵。

OAuth/API 与 WS/WSS 复用一致的网络配置策略，不能只有短请求支持代理。覆盖直连、环境变量代理、CONNECT/Upgrade、代理认证及空闲断连；如支持系统代理/PAC，声明解析与刷新责任。日志区分代理拒绝、TLS、认证和中转不可达，并隐藏代理凭据。

## 8. 业务与文件代理

### 业务代理接口的路径范围

| 目标路径 | 通道 | 代理行为 |
| --- | --- | --- |
| /acp | 控制 | 保持 WebSocket 双向消息和 JSON-RPC id，不改写会话业务 |
| /cap/{server}/mcp | 数据 | 保留 POST/GET/DELETE、SSE、session 与协议版本头，按流转发 |
| /read/session | 数据 | 仅 POST；要求 session:read，转发历史、工具全文和只读队列，禁止缓存与自动重试 |
| /read/config | 数据 | 仅 POST；要求 resources:manage，读取配置全集，禁止缓存与自动重试 |
| /read/interaction | 数据 | 仅 POST；要求 session:control，按当前投递读取审批和提问正文，不接受答案 |
| /write/resource | 数据 | 仅 POST；要求 resources:manage 与 session:read，提交带 operationId 的文本资源写入 |
| /uploads/{uploadId} | 数据 | 仅 PUT/HEAD；保留 Upload-Session-ID、Upload-Offset 请求头及 Upload-Offset、Upload-Length、Upload-State 响应头，流式转发 |
| /files/* | 数据 | 校验文件授权，支持 GET/HEAD、Range、状态码和内容类型 |
| /health | 内部 | 探活；不授予用户数据访问权限 |

普通 HTTP 使用 ticket Bearer，客户端 WebSocket 使用约定的 token 子协议。两者都必须命中白名单路由；不能转发到任意 URL，也不能开放本机控制接口。

为带 Origin 的 Desktop/WebView/Web 请求使用固定白名单与 CORS。安装版页面来源为 app://monkeyai；开发环境显式允许实际使用的 localhost/回环地址和端口。不能只允许控制面 PublicURL，也不能反射任意 Origin。原生 Mobile 没有 Origin 也必须通过票据和权限校验。跨用户、跨设备、过期及撤销票据均拒绝。

浏览器 ACP WebSocket 请求携带子协议 `monkeyai.v1` 和 `monkeyai.token.<ticket>`。中转从后者读取目标连接票据，验证后删除该项；执行端只接收并回选 monkeyai.v1。票据不放查询参数、Cookie 或业务正文。该约定与客户端 runtimeAcpTarget 及本仓协议常量一致，不使用另一套 mai-ticket. 前缀。

执行端使用独立 HTTP listener 接受隧道业务。每个新请求先验证断言，再取得 require_fresh 租约；失败不得改用本机 token。向能力或文件回调分派前删除内部身份头与 Authorization。ACP 逐请求检查权限，权限不足返回 permission_denied，不把客户端声明的 role 作为授权来源。

session:read 用于会话与项目读取；session:control 用于任务变更和回答交互；文件接口另校验 files:read/write。账号资源与完整配置视图要求 resources:manage。本机宿主、能力注册、内部网关凭据和账号退出接口均不可代理。尚未适配的本机文件 grant、路径导入及原生接口默认拒绝，须在首期文件与 Desktop 接入交付时补齐对应远程实现。

创建会话前的目录浏览使用既有 ACP 通道中的 `_monkeyai/directories/list`，不新增 REST 入口。执行端同时校验会话控制与文件读取权限，返回带完整设备身份的分页目录；中转不解析或改写操作系统路径。

会话正文使用设备代理前缀下的 `POST /read/session`。这是 runtime 业务路由，不新增控制面资源。请求为 `{method, params}`，接受 `_monkeyai/session/messages`、`_monkeyai/session/tool_output`、`_monkeyai/session/state/get` 及 `_monkeyai/session/queue` 的 get 动作；参数沿用 ACP。队列的其他动作一律拒绝。成功返回 `{target, result}`，target 为完整 DeviceIdentity，result 保持原查询结构；失败返回 `{error}`，保留 JSON-RPC 的 code、message 和 data。中转鉴权错误沿用既有 HTTP 错误结构。

独立运行时可协商 `sessionReminders.version=1`，查询 `_monkeyai/session/reminders`。桌面托管及独立运行时均可协商 `schedules.httpReads=true`，查询计划的 list、calendar、runs、preview 与 attachmentPreviews。计划查询及 ACP 变更均需 session:read、session:control 和 files:read。目标设备保存计划、领取轮次并持久化结果。

runtime 初始化声明 `_meta.sessionReads={version:1,maxBytes:268435456}`。远程客户端声明 `_meta.historyHTTP=true` 后，`session/load` 只恢复观察关系与状态，并返回 `_meta.history.transport=http`；正文由客户端按原游标拉取。未协商时不改变既有回放。本机继续使用 ACP；新版远程客户端缺少该能力时提示读取不可用，不回退大控制帧。

支持队列读取时，runtime 在 sessionReads 中另声明 `queue:true`。远程客户端声明 `_meta.queueHTTP=true` 后，ACP 队列响应为 `{sessionId,eventSeq,queueChanged:true}`；队列状态通知以 queueChanged 代替完整 queue。客户端通过数据通道读取 `{sessionId,queue,eventSeq}`。HTTP 读取不登记观察者、不广播，也不执行队列动作；观察关系仍由 ACP 建立。

客户端合并同会话的在途读取。查询返回后若仍落后于期间收到的修订，再取一次最新快照；已知过时的快照不替换界面。断线和账号切换使旧查询失效。变更确认之后的读取失败只显示队列刷新错误，不能改报发送失败或重放操作。缺少 queue 协商能力时沿用原 ACP 队列格式。

runtime 通过 `sessionReads.refresh=true` 声明超大实时正文可刷新。远程客户端同时声明 historyHTTP、messageSnapshots 和 historyRefresh 后，`session/update` 与 `_monkeyai/session/message` 的参数 JSON 超过 64 KiB 时，改发 `_monkeyai/session/history_changed {sessionId,eventSeq}`。正文已写入原会话投影，客户端通过既有历史页读取；不创建副本文件、不截断正文。预算按编码后的参数计算，帧信封另计。

大用户消息的修订通知另带 messageId、queueMessageId 和 steer。客户端据此保留“立即发送”的定位行为，steer 不触发跳转。普通增量继续使用原格式；未协商连接不改变通知。

`sessionReads.state=1` 声明状态详情读取。远程客户端声明 stateHTTP 后，状态通知的参数超过 64 KiB 时，把 files、tasks、plan、resourceIds、resourcePreferences 从 state 移至 stateDeferred 字段名列表。status、executionId、finish、queueContinues 继续通过控制通知传递。任务变化另带 taskSummary：大、小任务通知都用 `agentsRunning` 标记仍在运行的子代理，用 `processesRunning` 标记仍在运行的后台命令。`settled` 表示已有任务结束。会话列表的 `_meta` 同步两类运行标记。后台命令不阻止轮次完成提醒。客户端对历史、任务摘要和详情使用同一任务修订，同修订以完整清单为准。补读期间只按已知类型展示运行状态。旧运行时省略 `processesRunning` 时，任务清单失效会清除从上一次清单推断的命令标记。

`_monkeyai/session/state/get {sessionId}` 返回 `{sessionId,state,eventSeq,finish:false}`，state 只包含上述五类详情，不包含执行标识与结束状态。此查询要求 session:read，补充完整文件引用，不登记观察者或广播。客户端合并同会话读取，最多追赶三次；按字段比较修订，较新的控制通知或历史页可以覆盖在途详情，迟到响应不能恢复旧字段。详情响应不产生完成提醒。失败保留当前视图并提供重试入口；本机通知格式不变。其它状态字段和交互正文的大帧仍需分别验收。

同会话的历史刷新通知合并。客户端等待当前导航完成后再判断阅读位置：位于最新处时刷新，停留旧历史时只显示新消息标记。快照期间的增量按 eventSeq 衔接，已覆盖的通知不重复读取。读取失败显示原历史加载错误，不无限自动重试。该机制仅覆盖已持久化的正文通知；会话状态、工具进度、交互请求与配置仍需单独审计大帧预算。

客户端的历史回放缓冲按条数及 UTF-8 JSON 字节计量：单会话 512 条、2 MiB；窗口合计 2048 条、8 MiB。超限后记录被移出事件的最大 eventSeq，不能用较旧页面替换当前视图。同一 eventSeq 的多条增量由该修订的完整快照一起覆盖。缺少有效序号的丢失无法证明覆盖，必须重试加载。一次加载最多三次查询，保持原游标和方向；仍追不上时显示 history_sync_overflow，不取消任务、不重放变更、不关闭控制连接。账号切换、删除视图及加载结束释放缓冲；编码临时对象、会话视图和 HTTP 正文不属于这项预算。

通道入口校验 session:read。会话正文及旧提醒只需此权限。计划查询另校验上述权限。请求最多 64 KiB，读入限时 15 秒；每个 runtime 同时最多四次正文查询与传输，单次 JSON 响应最多 256 MiB。查询与传输使用两分钟 context；同步文件读取不能强制中断，名额等查询实际返回后释放。历史沿用存储层分页，不能截断单条消息。查询与编码会占用内存，该上限不是进程总内存上限。中转流式转发，保留 400、403、413、429，禁止 Cookie、重定向和缓存。访问撤销或客户端断线取消传输；客户端按连接代次拒绝迟到响应。

配置全集通过 `POST /read/config` 读取，请求为 `{method:"_monkeyai/config/get",params:{}}`。此入口独立校验 resources:manage，会话读取权限不能代替。成功响应同样为 `{target,result}`。配置与会话正文共享上述四个并发名额、大小和期限预算，配置过载使用 config_read_busy。

`configReads.resources=1` 另声明以下资源查询：`_monkeyai/config/models/get`、`_monkeyai/resources/get`、`_monkeyai/resources/experts/details`，以及 `_monkeyai/resources/skills/` 下的 content、tags、packages、manifest。params、结果正文与 ETag 沿用 ACP 契约，两个入口共用参数校验和查询实现。客户端缺少该协商时拒绝远程读取，不退回大 ACP 响应。

桌面远程工作台通过控制端账号代理读取专家头像、连接器图标、专家详情、资源编辑详情、个人模型详情、技能清单及资源标签。图片版本提示仅传给控制端，以核对两个工作台的目录。设备配置快照和技能包状态仍走目标设备的数据通道。配置变更通知与写入回执可共用满足回执修订的快照。

资源正文查询可以沿用原有的按需包下载与目录缓存，不改变会话选择或默认开关。config/sync、显式 prepare/retry、资源写入及 MCP 测试不在 HTTP 查询白名单中。单项资源保存的请求和业务结果仍走 ACP，相关大帧预算另行验收。

正文读取可能在返回响应头前准备缓存。中转对 /read/config 与 /read/session 的上游响应头等待设为 150 秒，覆盖鉴权、请求读入与查询阶段；客户端及 runtime 的实际读取仍使用各自的两分钟期限。客户端取消或租约失效应立即结束代理，不能等头部期限届满。

runtime 通过 interactionReads={version:1,maxBytes:268435456} 声明交互正文读取。远程客户端同时声明 interactionReplies 与 interactionHTTP 后，审批及提问使用 `_monkeyai/session/interaction/request` 请求投递引用：`{sessionId,requestId,interactionVersion,deliveryId,kind}`。kind 为 permission 或 question；deliveryId 每次实际投递独立生成，重连保留交互版本并更换投递标识。本机及未协商客户端保留原请求格式。

客户端通过 `POST /read/interaction` 发送 `{method:"_monkeyai/session/interaction/get",params:引用}`。成功结果为引用字段及 params 原正文，外层仍带完整 target。runtime 核对待决版本、实际投递、连接存活、当前观察权限，以及连接标识、授权族、权限版本、设备和租约纪元。另一连接、关闭投递或已结束交互不能读取旧引用；引用本身不能代替访问票据。客户端还核对正文中的会话、版本和回答方法。

交互正文另预留两个并发名额，不与历史及配置的四个名额竞争。大小、读入和查询期限沿用共享读取约定，中转头部等待同为 150 秒。界面按会话排队，仅加载当前交互；正文未就绪时不能回答，读取失败提供显式重试。取消先于正文到达时丢弃迟到结果，取消通知的短期版本记录最多 1024 项。

回答仍使用现有 operationId 持久受理与首答仲裁。引用请求的兼容响应仅表示客户端放弃等待，不能解释为用户拒绝。正文读取、断线和取消显示均不生成答案；首答成功后其它投递收到取消通知。交互答案的大小限制与资源写入大负载另行验收。

runtime 通过 `_meta.configReads={version:1,maxBytes:268435456}` 声明能力。远程客户端声明 `_meta.configHTTP=true` 后，原本携带配置全集的 ACP 回执改为 `{_meta:{configRead:{version:1,viewRevision:N}}}`；嵌套回执只替换 config 字段，result、results 等变更结果保留。客户端随后读取至少达到 N 的配置视图。viewRevision 表示当前 runtime 的视图生成顺序，不表示控制面目录已同步成功；目录同步状态仍从配置视图读取。

已确认设置变更的视图读取失败单独展示，不能重放变更，也不能丢弃批量结果。按当前偏好计算的新变更，必须先补齐最新视图，避免用旧基线覆盖已保存值。config/sync 是目录刷新流程，缺少新视图时仍向调用方报告读取失败。账号切换及重连清除原视图的修订下限。未协商客户端保留原 ACP 格式；新版远程客户端缺少读取能力时提示升级。

文本资源写入通过数据通道 `POST /write/resource`。入口同时要求 resources:manage 和 session:read；前者允许资源变更，后者允许查询持久操作。请求为 `{method,params}`，params 必须携带 `_meta.operationId`。仅接收 `_monkeyai/resources/save` 的 rule、skill、expert，以及 `_monkeyai/resources/skills/create`。连接器凭据与本机路径导入不进入此入口。

initialize 的 `_meta.resourceWrites` 返回 `{version:1,maxBytes:67108864,kinds:["rule","skill","expert"]}`，operations.methods 同时声明上述方法。请求 JSON 最多 64 MiB；runtime 在读取正文前取得两个写入名额之一，读取限时 30 秒。名额由已受理任务持有到执行结束，观察连接断开不能提前释放。任务执行限时三分钟，回执写出限时 15 秒。中转等待上游响应头最多 225 秒；客户端等待最多三分钟，超时后只查询操作结果。

创建或修改个人资源前，控制端通过账号代理读取 `GET /api/v1/settings/member_resource_policy`。移动端直接使用账号令牌查询。六类资源的策略只在设置页面内存中保留。执行设备的远程资源写入仍以控制面回执为准。 桌面账号代理拒绝 HTTP 重定向。专家 ZIP 的本机预检与提交接受 `reuseOnly`（`skill`、`rule`）。含依赖的包在首笔写入前重新查询策略，绑定本次核对的复用 ID。

资源正式生效时返回 `{target,result:{kind,resourceId,etag}}`。控制面返回 202 时，持久操作完成并返回 `{target,result:{kind,resourceId,approval_id}}`。审核中的内容不进入运行目录。不返回完整资源正文。更新原样传递编辑器的 ETag；412 冲突保存为 failed，同一 operationId 返回原失败。已经尝试向资源服务器写入但未取得确定结果时，保存 outcome_unknown，不自动重新创建。明确拒绝的 4xx 除 408 外保存为 failed。尚未发出变更的本机校验失败也保存为 failed。

`_monkeyai/operations/get` 查询资源写入时额外要求 resources:manage。资源服务器正文不写入 runtime 操作记录；控制端先持久保存参数再提交，同一设备保留的资源操作记录合计最多 64 MiB。成功回执确认后，设置页单独刷新配置；刷新失败不能转成保存失败或触发重发。连接器凭据不进入该本机持久记录。

MCP 保留 session、协议版本和事件恢复头。断线后由客户端重取能力状态；代理不得自动重放 POST、RPC 写操作或上传完成操作。

当前远程 MCP 仅开放本机能力清单显式声明的只读界面服务。中转以 `session:read` 准入，执行端另检查 `files:read`、服务声明、工具白名单及业务会话。MCP 会话头由执行端转换为绑定访问连接的别名，中转按不透明值转发，不能替换成另一连接的值。执行端拒绝跨连接复用，能力撤回与授权失效关闭既有流。

上传槽位的创建、查询、取消和完成经 ACP `_monkeyai/uploads/*` 进行，不增加控制面 REST 入口。完成请求携带 `_meta.operationId`。文件字节只走数据通道，PUT 单块最多 1 MiB、单文件最多 64 MiB；代理保留 204、409、410、413、429 状态和偏移头。带 Origin 的入口须允许上传请求头，并通过 CORS 暴露上述响应头。代理不能缓存 HEAD 结果，也不能自行重试块请求。

旧消息附件复用经既有 `_monkeyai/session/queue` 发送 `{name, fileRef}`，不增加中转或 REST 入口。runtime 通过 `uploads.fileReferences` 声明能力，独立核对同设备、同会话和文件读写权限，在执行端复制。此请求沿用消息 operationId；中转不能把 fileRef 改写为文件路径，也不能重放变更。

### 文件授权、公开地址与执行 origin

当前 Desktop 文件传输入口为 `{http_base}files/{grant}/{path...}`，即 `/api/v1/endpoints/{machine_id}/proxy/files/{grant}/{path...}`。请求通过 Authorization: Bearer 携带当前连接 ticket。服务端同时校验 ticket 与文件 grant，并核对二者的账号、连接、权限版本和文件范围，然后复用数据通道转发。

runtime 仍根据 ready 的 files_base 签发 `{files_origin}/endpoints/{machine_id}/files/{grant}/{path...}`，保持已部署执行端与客户端的签发协议兼容。当前 Web 与 main 校验原链接后，只向宿主确认的 http_base 请求文件；files_origin 不作为实际传输目的地。旧独立文件入口保留给旧客户端，当前 Desktop 不访问或回退到该入口。

文件 grant 不能扩大为 ACP/MCP 权限。解析出的 owner/machine/keyId 只能用于查找候选公钥；验签并确认路径一致后才成为可信设备身份，不能仅按 machine_id 查公钥或选路由。代理基址与签发基址均来自受信任部署配置，文件链接不能覆盖宿主确认的代理基址。

当前本机 grant 使用进程随机 HMAC 密钥，签 sessionId 与到期时间，默认 12 小时，重启失效。远程已实现版本化 Ed25519 grant。首版只授权一个精确文件，支持 resource 和 download；共享文件 origin 不执行活动文档。HTTP 隔离执行预览的 artifact_id 与 preview_origin 扩展尚未实现，Desktop 仍按产物自定义 origin 接入。两种格式不混用：远程入口不接受本机 grant，本机已有链接语义保持不变。

#### 首版文件凭据格式

编码为 `fg1.<无填充 base64url 载荷>.<无填充 base64url 签名>`。载荷最多 8 KiB，整个 grant 最多 12 KiB。签名输入为 `monkeyai.file-grant.v1`、一个换行字节和规范 JSON 载荷，使用设备执行私钥 Ed25519 签名。key_id 为设备原始公钥的 SHA-256，以无填充 base64url 编码。

载荷按以下顺序编码：type、version、key_id、authorization、session_id、path、purpose、issued_at、expires_at。type 固定为 monkeyai.file-grant.v1，version 为 1。authorization 使用访问断言的完整固定结构和字段顺序；它绑定 connection、client grant、设备和权限代次，不把其中的其他 scopes 扩大为文件凭据可调用的业务。

issued_at 与 expires_at 是 JavaScript 安全整数范围内的 Unix 毫秒。path 使用未编码的工作区相对路径，仅精确匹配。purpose 取 resource 或 download。只允许 GET/HEAD；没有目录通配、写权限或 ACP/MCP 权限。HTML 相对资源由 Desktop 在产物目录范围内分别申请文件链接，不签发整个会话目录的权限。

JSON 无空白，字段顺序固定，字符串转义沿用设备证明的 Go JSON 规则。拒绝字段别名、未知或重复字段、null、不安全整数和非规范编码。公钥查找可以使用未验证的 owner/machine/key_id，但验签前不能选执行路由。验签后再比对当前设备 grant_version、lease_epoch、connection_id、client_grant_id、access_version 和完整 scopes；新文件访问必须实时核验，不采用授权宽限。

独立 Node 签名样例位于 `packages/contract/vectors/file-grants.json`。Go 的 `internal/filegrant` 与本仓中转替身按该样例验证；生产服务端仍须实现本节逻辑。文件 URL 含 bearer 凭据，访问日志必须遮盖 grant 段，不能记录完整 URL。

grant 默认 5 分钟。中转校验签名、当前活动执行绑定及授权族、撤销版本、方法、范围和时间；runtime 再校验真实工作区、符号链接、类型与大小。单文件精确授权，HTML 产物的相对资源限于已授权产物目录；偏差规则见第 7 节。

中转为文件请求签发同一连接的访问断言，并转发到数据通道 `/files/{grant}/{path}`。runtime 在实时租约通过后独立核对设备签名、精确路径和时间，再通过工作区根句柄打开文件；不能验完路径后按另一个绝对路径重新打开。Cookie、OAuth、连接 ticket 和客户端自报身份头不向执行端透传；执行端的 Set-Cookie 不交给控制端。

字节入口保留现有 200 MiB 文件上限，支持 GET、HEAD 和单段 Range。HTML、SVG、脚本在共享传输域名上按 attachment 与 application/octet-stream 返回，并附 sandbox、no-referrer 和 nosniff。该响应是下载数据，不是 HTTP 执行预览。

文件响应保留 Content-Length、Last-Modified 与 ETag。runtime 使用大小与修改时间生成弱 ETag，Desktop Office 在 HEAD、GET 和下载后的 HEAD 中核对它；中转不得去掉或自行改写指纹。指纹不代替设备签名，也不提供文件内容未被恶意更改的保证。

当前 Desktop 实际在 `monkeyai-preview://hash(accountId, sessionId, path)` 执行 HTML，账号 partition 持久化，同一文件保留 localStorage。持久 partition 不等于共享 origin，改成内存 partition 也不会自动隔离同一 origin。

远程 Desktop 保留产物级自定义 origin，并将 server_id、user_id、machine_id 纳入作用域；宿主只读取获准的 HTML 与资源，不把远端路径直接映射成本机文件。保持现有同产物存储行为，不能用取消持久化代替隔离。

HTTP 直接执行 HTML 等活动内容时，必须按授权产物分配隔离 origin，或使用明确禁止存储的 opaque-origin 沙箱。仅按设备或会话分域不能达到当前产物级隔离。共享文件 origin 不执行多个不可信 HTML 应用；未建立执行隔离的活动文档按下载交付。artifact-host 映射、grant 范围和请求 Host 必须一致，不能在产物 A 的域名下服务产物 B。

执行 origin 不共享登录 cookie。兄弟子域仍需验证父域 Domain cookie 等共享渠道，不能仅按域名不同就宣布存储隔离完成；使用浏览器可执行的分区或沙箱策略，并保留已约定的存储行为。CSP、no-referrer、nosniff 不代替存储隔离。路径只解码一次；目标离线返回 unavailable，不重定向本机路径。HTTP 产物 origin 的路由、证书、存储与资源加载一起验收。

### 链接生命周期

历史和 UI 缓存保存 DeviceFileRef，临时 URL 不能充当持久文件标识。workspace/link 返回 URL、expires_at 和 expires_in，Desktop/Mobile 按可见资源提前刷新，并合并同 fileRef 的并发签发请求。

确认链接到期或因 runtime 重启失效后，允许重新签发并重试读取一次；权限撤销、目标离线和文件删除分别展示，不无限刷新。HTML 宿主通过稳定的产物 origin 解析资源并更新内部下载地址，不能每五分钟重载整个页面、丢弃未保存交互状态或改变存储隔离键。

客户端按 HTTP 410/file_grant_expired 区分可续签失效。签名及设备绑定仍合法但 lease_epoch 已改变时，也返回 410。授权族、权限代次或设备撤销返回 403，离线或无法实时核验返回 503，不能伪装成可无限重试的链接到期。

## 9. 预算、错误与诊断

| 预算 | 首版默认或交付要求 |
| --- | --- |
| 授权和连接管理请求、证明握手消息 | 64 KiB；读取时执行上限，拒绝后不继续解析或分配 |
| device request（服务端独立授权） | 600 秒；轮询初始 5 秒 |
| 实例证明 challenge | 签发端单调期限 60 秒，绑定单连接且只消费一次 |
| 在线心跳 | 15 秒；45 秒失联 |
| 连接 ticket | 15 分钟；轮换宽限最多 30 秒 |
| runtime 访问租约 | TTL 60 秒、20 秒续租；授权核验故障最多容忍从最后成功核验起 180 秒，不越过原 ticket 期限 |
| 时钟参数 | 接口约定阶段固化授时年龄、不确定度与 grant 偏差；max_auth_staleness 已确定为 180 秒 |
| 每设备 客户端连接 | 8 个，Desktop/Mobile 合计 |
| yamux 并发流 | 双通道初始预算为控制 64、数据 16；接口约定阶段用负载验收细化总量与逐流限额 |
| 应用中转队列 | 每设备合计最多 16 MiB；另计 yamux 窗口、TLS、HTTP 和编码缓冲 |
| 远程 ACP 消息 | 建议初始上限 1 MiB，在接口约定阶段定稿；文件传输与预览支持大内容独立读取后启用 |
| 文件 grant | 5 分钟 |
| 上传文件 | runtime 现阶段产品限额 64 MiB；代理保持流式读取 |

以上为产品参数，不是协议标准的通用要求。队列同时限制条目数与字节数，不能先无限创建 goroutine 再等待发送锁。业务取消和授权续租在慢读测试中必须仍可执行。

| 状态 | 业务错误码示例 | 客户端行为 |
| --- | --- | --- |
| 400 | invalid_request、invalid_scope | 修正输入，不重放原请求 |
| 401 | grant_expired、connection_expired | 通过身份层刷新或重新登录 |
| 403 | permission_denied、device_revoked、device_identity_required | 停止无效重试；需要设备证明时保留待传数据并通过身份层恢复绑定 |
| 404 | device_not_found | 不泄露其他用户的记录 |
| 409 | upgrade_required、connection_conflict、device_registration_conflict、device_registration_changed、device_process_conflict、device_request_resolved | 刷新版本、登记或授权状态后决定下一步 |
| 429 | device_connection_limit、relay_overloaded | 尊重 Retry-After，使用带抖动退避 |
| 503 | device_offline、device_draining、clock_sync_unavailable、authorization_state_unavailable | 展示具体原因，不自动改为本机执行 |

OAuth 错误继续遵循其独立形状。代理已经开始流式响应后不能再拼接 JSON 错误，需关闭对应流，让客户端按 operationId 或读取状态恢复。

日志至少包含 serverId、userId、machineId、bootId、connectionId、operationId、sessionId、方法/路由模板、状态码、耗时及字节数。记录队列深度、发送等待、重连、租约续签失败、auth_state_age_ms、时钟偏差、竞争 boot_id、代理失败和慢连接关闭原因。使用路由模板，过滤短码查询和文件 grant 所在路径段；凭据与业务正文不采集。

## 10. 会话目录与网关扩展

当前基线只有 sessions 表，尚无已接入的会话路由。服务端会话目录按[上报规格](SESSION-REPORTING-SPEC.md) 接入 PUT /api/v1/sessions/{id} 及本人摘要查询，查询支持 machine_id 过滤和分页。

sessions.device_id 沿用执行安装含义；owner 与 device_id 从认证的设备授权族取得。原 X-MAI-Machine-ID 可以保留为一致性检查，冲突必须拒绝，不能覆盖 Principal。input.origin 从已认证的控制端上下文记录来源；未确认来源设备时保留未知，不把目标设备冒充来源，也不能因此改变宿主。

未绑定会话只能由认证宿主逐条认领。旧行已带 device_id 时必须匹配；属于其他设备返回 session_host_conflict，不能因用户相同就改宿主。历史统计继续按原序号补传；只有实时在线摘要才要求活动 boot/epoch。

会话登记与轮次上传使用登录凭据，按组织上报策略执行。托管和独立执行端均可在远程关闭时发送。首次绑定或重登录的只认证握手见第 4 节；已验证设备的写入不降级到自报 machine_id。旧客户端需要升级时保留报告并给出 device_identity_required。

session_index 在服务端目录验收后启用。未启用时按目标 session/list 查询，只展示客户端已有的离线缓存。组织策略禁止会话元数据上传时不启用聚合目录；中转不默认保存正文。

首期模型和 MCP 网关密钥沿用目标 Desktop 语义。独立服务的网关密钥绑定 owner/machine 和专用执行授权，只允许操作本设备的密钥，专用授权撤销时失效。关闭托管远程访问不撤销本机网关密钥。

### 10.1 独立运行会话上报补齐（2026-10-22）

用户在 115 实测发现独立设备的会话 PUT 返回 `400 invalid_state: client.type 无效`。已读取 MonkeyCode 最新 main `8cba98fbb5b0746331d97999ac9c9ad96da258d9` 核对，接口校验和数据库约束均缺少 `runtime`。这是源码核对基线，不把它当作线上部署版本。

`client.type` 描述执行宿主。独立运行填写 `runtime`，Desktop 托管填写 `desktop`；从哪种控制端发起输入由 `input.origin` 表达。接口仍为 `PUT /api/v1/sessions/{sessionId}`，不新增接口，也不扩大独立 OAuth 的权限。

服务端团队需要完成以下修改；路径相对 MonkeyCode 仓库根：

| 位置 | 修改要求 |
| --- | --- |
| `monkeyai/backend/internal/session/agent.go` | `validateSessionInput` 的 client.type 枚举加入 runtime；机器、用户和授权族继续校验。上报 scope 的新契约见第 4 节 |
| `monkeyai/backend/migrations/` | 新增增量迁移，放宽 sessions_client_type_check，保留 desktop/web/extension/mobile/unknown 并加入 runtime；只改 Go 校验仍会被数据库拒绝 |
| `monkeyai/backend/internal/stats/reporting_filter.go` | client_type 筛选接受 runtime；统计按真实宿主归类 |
| `monkeyai/backend/api/agent.yaml`、`api/admin.yaml` | 同步请求体与筛选参数枚举，更新生成结果 |
| `monkeyai/admin/src/components/client-distribution-cards.tsx`、`pages/client-analysis-page.tsx` | 分布和筛选加入 runtime，显示为“独立运行”；汇总包含该类会话 |

验证必须经过真实路由和数据库：有效独立授权完成设备证明后，提交 client.type=runtime 的会话 PUT 成功；相同宿主幂等重放、后续轮次 POST 与 runtime 筛选成功；其他设备或用户不能认领该会话，任意未知 type 仍被拒绝；原 Desktop 上报保持兼容。已有 invalid_state 本地报告保留，后端修复后按退避重试或重启 runtime 补传，不删除历史来规避错误。

同一批日志中的初始 403 是另一问题：OAuth 兑换完成时，授权族的设备私钥证明尚未完成。客户端已修正顺序，在校验并持久化控制 ready 后才放行业务请求；只认证绑定与发布绑定均适用，不等待数据通道附着。后端继续拒绝未绑定授权的 API key 创建与设备写入，不通过放宽鉴权解决时序问题。

## 11. 数据模型与迁移

| 数据 | 字段或结构 | 关键约束 |
| --- | --- | --- |
| endpoints | owner、machine、显示资料、执行公钥、部署方式、远程状态、活动授权、登记与访问版本 | owner/machine 主键；资料写入不触碰执行安全字段；不增加独立执行目标 ID |
| oauth_grants | client、owner、权限、受众、设备绑定、公钥版本、撤销状态 | 一个发布授权族只绑定一个设备；bind_identity 不改活动路由 |
| oauth_tokens | grant、轮换链、权限和受众 | 绑定随同族刷新保留；重放按族撤销 |
| device_connections | owner、machine、boot、epoch、租约和中转节点 | 首期活动连接在单节点内存，epoch 持久化；扩容时共享完整设备键路由 |
| device_client_connections | 控制端 grant、目标 owner/machine、ticket hash、版本、期限、权限 | 续期保持目标和权限上限；旧票据宽限有界 |
| sessions | 沿用 device_id，增加宿主修订和最后上报时间 | 主键及旧归属不改；逐会话认证认领，不新增另一份宿主 ID |
| oauth_device_requests | 独立授权的设备、公钥、权限、code hash、短码 HMAC 和状态 | 申请冻结、限流、过期与一次兑换 |
| oauth_login_states | device purpose 与申请关联 | 登录和 SSO 回同一设备申请，不混用原请求 ID |
| api_keys | 独立执行 owner/machine 与 grant 归属 | 托管本机语义保留，独立授权撤销按绑定传播 |

当前后端无 endpoints 表，需增量 migration 创建，不能按已有表加列。设备 PUT、身份绑定与首次 publish 复用同一记录，按唯一约束解决并发；纯资料记录不能成为授权依据。

先发布兼容旧客户端的服务端，再启用设备证明与远程功能。旧 token 缺少新权限时不自动升级；已验证设备的报告不可被旧自报身份覆盖。所有迁移增量执行，不修改已经发布的 initial migration。

会话和轮次的历史版本不从当前设备资料回填。中转重启后没有有效控制连接的记录按离线展示，数据库残留 lease 不能直接成为路由。

## 12. 服务端交付与联调验收

| 服务端工作 | 必须交付 | 必须通过 |
| --- | --- | --- |
| 服务端接口约定 | 按已确认行为约定的五类入口、握手、时间和地址校验样例、Go 替身与错误消息结构 | 两仓样例一致，原客户端兼容，替身可独立构建 |
| 服务端身份与登记 | Desktop 授权族、上线与隧道接口首次登记握手、设备列表接口、移除远程执行登记接口 | 首次设备证明、ready 丢失、并发登记、实例/公钥冲突、撤销竞态及 logout |
| 服务端连接与中转 | 票据、双通道、代理、180 秒故障上限、隔离文件与预览入口、诊断 | 旧 epoch、90 秒故障续接、180 秒硬截止、实例优先、时钟与慢流 |
| 服务端会话目录（单独交付） | 宿主认领、摘要上报、本人查询、session_index 能力位 | 不串宿主、旧修订不覆盖、离线 stale、禁止元数据上报策略 |
| 服务端独立授权 | 设备授权申请和确认接口、设备确认页、device grant、专用 runtime 授权与旧身份接管 | 并发兑换、拒绝/过期、丢响应、无 Desktop 登录与托管升级 |

首期联调至少包含两个用户、两个 Desktop 托管执行端、两个 Desktop 客户端，另用第三个客户端验证多观察者。覆盖旧会话、多端首答竞争、丢响应、控制面重启、目标退出、双通道独立故障，以及租约故障上界和预览存储隔离。独立部署阶段再加入独立 Headless，移动端接入阶段再加入 Mobile 模拟器与真机；不把后续平台作为首期阻塞依赖。

中转替身由 MonkeyAI 本仓构建 Go 进程，TypeScript 测试程序负责启动与场景；替身与生产实现共享固定协议校验样例，仍需真实 MonkeyCode 联调。

身份、设备接入和会话业务分别在各自目录实现。共享路由、go.mod、OpenAPI 和 migration 由集成任务合并；sqlc 产物通过生成命令更新。交付时附接口样例、迁移记录、测试命令和结果，不以代码合入代替跨仓验收。
