# 远程设备与会话控制调研（源项目：monkeyai-desktop）

本文调研 `../monkeyai-desktop` 中与 **用户登录 / 设备注册 / 远程设备连接 / 远程设备上会话控制** 相关的全部实现，供当前 RN 跨端项目（`monkeyai-app`）接入同一套后端与协议时参考。

调研基线：`/data/dev/projects/ct/inno/monkeyai-desktop`（Monorepo，pnpm workspace）。文中路径均相对该仓库根目录。

> 术语约定：
> - **控制面 / 服务端** = MonkeyCode 后端（下文 REST 接口、OAuth、中转）。
> - **runtime** = Go 二进制 `monkeyai-runtime`，跑在执行设备上，持有 OAuth 凭据、会话数据、终端、工作区。
> - **Desktop main** = Electron 主进程，负责账号索引、数据密钥、窗口/分区、票据续期。
> - **控制端** = 发起远程连接的一方（桌面端另一个窗口，将来是移动端）。
> - **执行设备** = 被连接的一方（托管 runtime 或独立 runtime）。

---

## 0. 结论先行

### 0.1 全链路分五层

```
① OAuth 登录（PKCE + 回环回调）        → credentials.enc.json（token 只存在 runtime）
② 设备身份（Ed25519 密钥 + machine_id）→ device.enc.json（设备私钥只在执行设备）
③ 隧道上线（WS + hello/challenge/proof/ready）→ 控制通道 + 数据通道（各一条 yamux）
④ 控制端取票（POST /connections）      → DeviceTicket / RuntimeEndpoint
⑤ 业务复用 ACP over WS + HTTP 数据面   → 会话、终端、文件、上传、MCP
```

### 0.2 移动端必须自己实现的四件事

| 能力 | 是否需要移动端本地 runtime | 说明 |
|---|---|---|
| 登录 | 需要（或移植等价逻辑） | token 不能进 UI 层；服务端只认 `client_id=monkeyai-desktop` 或未来的独立 client |
| 设备注册（作为执行设备） | 需要 | 需要 Ed25519 私钥 + `monkeyai.endpoint.proof.v1` 签名 |
| 远程设备连接（作为控制端） | 需要（票据由 runtime 的认证代理签发） | `POST /endpoints/{machine_id}/connections` 用 OAuth Bearer |
| 远程会话控制 | **不需要** | 拿到 `RuntimeEndpoint` 后直接用 ACP over WS + HTTP |

### 0.3 关键设计约束（照做，别自己发明）

1. **token 与设备私钥不进界面进程**。桌面端把它们放在 Go runtime 里，main 只保管数据密钥（`auth.json` + safeStorage）。
2. **`machine_id` 是地址不是凭据**。服务端只从证明过的授权族取可信 machine_id。
3. **业务权限只有 5 个**：`session:read`、`session:control`、`files:read`、`files:write`、`resources:manage`。设备管理权限（`device:*`）不进业务票据。
4. **所有 ACP 帧上限 1 MiB**，握手帧 64 KiB。
5. **远程写操作要带 `_meta.operationId`**（UUID）。`session/cancel`、`session/delete`、`_monkeyai/sessions/delete`、`_monkeyai/session/queue`、`_monkeyai/session/interaction/answer`、`_monkeyai/uploads/complete` 在远程必须是操作信封，否则无法幂等重试与定位结果；`session/new` 不带则退化为非幂等路径，重试会产生重复会话。

---

## 1. 系统组件与源码位置

### 1.1 仓库结构（只列相关部分）

```
apps/runtime/                      Go 运行时（产品本体）
  cmd/monkeyai-runtime/main.go     子命令：serve / login / logout
  internal/identity/               OAuth 凭据、PKCE 登录、刷新、撤销
  internal/controlplane/           控制面 HTTP 客户端（发现、设备目录、票据、撤销）
  internal/tunnel/                 隧道握手、证明、yamux 流、控制通道
  internal/remote/                 设备状态、绑定、发布端点、租约观察
  internal/access/                 访问断言、租约、撤销、时钟
  internal/filegrant/              文件授权签名
  internal/httpserver/             隧道内 HTTP/ACP 路由与 scope 校验
  internal/app/                    ACP 方法表、远程方法白名单
  internal/device/                 设备身份/目标/文件引用的严格解析
  internal/relayfixture/           中转替身（测试用，可当参考实现读）

apps/desktop/src/main/             Electron 主进程
  runtime.ts                       runtime 监督 + RuntimeEndpoint 供给 + 设备作用域校验
  accounts.ts / credentials.ts     账号索引、数据密钥封装
  runtime-cli.ts                   login / logout 子进程协议
  device-connections.ts            票据申请与续期（按设备串行）
  device-directory.ts              devices:* IPC 与远程页面通道白名单
  device-session.ts                设备分区（persist partition）与迁移
  device-windows.ts / device-workbench(es).ts  工作台绑定与窗口

apps/web/src/services/             前端
  acp/index.ts                     ACP 连接、initialize 能力协商、换票重试
  acp/session-reads.ts             /read/session 大正文读取
  host/runtime-fetch.ts            每次请求取最新票据

packages/protocol/src/             TS 侧共享契约（与 Go 一一对应）
  devices.ts device-directory.ts device-tunnel.ts runtime-endpoint.ts
  remote-service.ts methods.ts sessions.ts terminal.ts interactions.ts errors.ts
```

### 1.2 权威文档（源项目 docs/）

| 文档 | 内容 |
|---|---|
| `docs/ARCHITECTURE.md` | 六条不变量、多设备职责表 |
| `docs/REMOTE-RUNTIME-BACKEND.md` | **服务端接口契约全文**（发现、握手、票据、租约、撤销） |
| `docs/DEVICE-RUNTIME-DEFINITIONS.md` | 设备/运行时/工作台对象定义、标识作用域、生命周期 |
| `docs/REMOTE-RUNTIME-PLAN.md` | 产品行为与场景 |
| `docs/RUNTIME-ARCHITECTURE.md` | runtime 内部分层（第 7 节 = 身份） |
| `docs/REMOTE-TERMINAL-PLAN.md` | 终端协议细节 |

---

## 2. 用户登录

### 2.1 流程（OAuth 2.0 授权码 + PKCE，公开客户端）

源码：`apps/runtime/internal/identity/login.go`、`oauth.go`、`login_page.go`、`identity.go`、`credentials.go`；`apps/desktop/src/main/runtime-cli.ts`、`accounts.ts`、`credentials.ts`。

```
main (Electron)                          runtime (login 子命令)               服务端
    │ spawn runtime login --server ... --no-browser  │                            │
    ├─────────────── stdin: {"type":"init"} ─────────►                            │
    │                                                │ 监听 127.0.0.1:<随机端口>/oauth/callback
    │ ◄──── stdout: {"event":"authorize","url"} ─────┤                            │
    ├─ 打开系统浏览器（用户交互） ───────────────────────────────────────────────► /oauth/authorize
    │                                                │                            │ 用户登录 + 授权
    │                                                │ ◄── 302 ?code&state ───────┤
    │                                                ├─ 校验 state（login_page.go）│
    │                                                ├─ POST /oauth/token (code + code_verifier)
    │                                                ├─ GET  /api/v1/me ──────────►
    │ ◄──── stdout: {"event":"user", user} ──────────┤                            │
    ├─ 决定 profileDir（按 user.id）+ dataKey        │                            │
    ├─ stdin: {"type":"save","profileDir","dataKey"} ►                           │
    │                                                ├─ 写 credentials.enc.json   │
    │ ◄──── stdout: {"event":"done","user"} ────────┤                            │
    └─ 更新 accounts.json                            │                            │
```

三个不变量：
1. **回调只走回环 HTTP**，不注册自定义 scheme 承载授权数据。
2. **授权完成的网页不代表凭据已保存**；只有 `done` 事件才算。
3. **main 全程不经手 token**，只经手 `dataKey`（stdin 传一次）。

### 2.2 子命令 stdout 事件契约

`cmd/monkeyai-runtime/main.go` 顶部注释即协议定义：

```text
login  --server <url> [--profile-dir <dir>] [--no-browser]
       [--desktop-return <url>] [--lang zh-CN|en-US] [--user <id>]
  stdin 第一行：{"type":"init","dataKey"?}
  stdout: {"event":"authorize","url"}          ← main 打开系统浏览器
          {"event":"user","user"}              ← main 据此定 profileDir + dataKey
          {"event":"done","user"}              ← 成功
          {"event":"error","reason"}           ← reason 只有错误码

logout --profile-dir <dir> [--server <url>]
  stdin 第一行：{"type":"init","dataKey"}
  stdout: {"event":"done"} | {"event":"error","reason":"runtime_running","pid"}

serve  stdin 第一行：{"type":"init", ...}
       stdout: {"event":"ready", ...} | {"event":"error","reason":"profile_locked","pid"}
退出码：0 成功，1 失败，2 参数/init/save 行不对
```

main 侧超时：登录 6 分钟（runtime 内部 5 分钟），取消后 3 秒强杀；logout 35 秒。

### 2.3 `serve` 的 init 行（main → runtime）

`apps/desktop/src/main/runtime.ts:183`：

```ts
{
  type: 'init',
  machineId,                       // UUID，安装级，来自 prefs.machine_id
  device: { platform, os_version, arch, locale, system_locale, timezone, electron_version },
  serverUrl,
  userId,
  deviceName,
  dataKey,                         // base64 的 32 字节
  token,                           // 本机 HTTP 面 token，32 字节 base64url，不落盘
  clientVersion,
  platform: 'desktop',
  webOrigin,
  credentials?: { server, tokens?, gatewayKey? }   // 仅旧版本升级时一次性交接
}
```

### 2.4 OAuth 结构与常量

`apps/runtime/internal/identity/oauth.go`：

```go
const ClientID = "monkeyai-desktop"   // identity.go

// Desktop 同时承担执行端与控制端，只申请服务端声明支持的权限
var desktopOAuthScopes = [...]string{
  "device:bind", "device:connect", "device:manage", "device:publish",
  "files:read", "files:write", "resources:manage",
  "session:control", "session:read", "session:report",
}

type Endpoints struct {
  Authorize string   // 默认 {server}/oauth/authorize
  Token     string   // 默认 {server}/oauth/token
  Revoke    string   // 默认 {server}/oauth/revoke
  Scope     string   // 与 scopes_supported 取交集后的空格分隔串
  Settled   bool     // 服务器是否明确答复过
}
```

**授权地址参数**（`authorizeURL`）：

```text
response_type=code
client_id=monkeyai-desktop
redirect_uri=http://127.0.0.1:<port>/oauth/callback
code_challenge=base64url(sha256(code_verifier))     // S256
code_challenge_method=S256
state=<random>
scope=<discovered scope>                            // 空则省略，兼容旧服务端
```

**token 交换**（`tokenRequest`）：`application/x-www-form-urlencoded`，`grant_type=authorization_code`，附 `code_verifier`。

**发现**：`GET {server}/.well-known/oauth-authorization-server`，只接受同源（`originOf` 比较，默认端口归一）的 `authorization_endpoint` / `token_endpoint` / `revocation_endpoint`；跨源重定向不跟随。`scopes_supported` 与本端清单取交集，**未知权限不申请**。

### 2.5 凭据文件

`<profile>/credentials.enc.json`，AES-256-GCM 封装：

```jsonc
// 外层信封
{ "version": 1, "nonce": "<base64 std>", "ciphertext": "<base64 std>" }

// 明文
{
  "server": "https://control.example.com",
  "userId": "<uuid>",                                   // login 记下，serve 据此拒绝别的用户的文件
  "tokens": {
    "accessToken": "...",
    "refreshToken": "...",
    "expiresAt": "2026-10-12T08:00:00.000Z"
  },
  "gatewayKey": {                                       // 网关密钥：只在 main ↔ runtime 传递
    "id": "...", "api_key": "...", "key_prefix": "...",
    "scopes": ["..."], "expires_at": "..." | null
  }
}
```

Go 类型（`identity.go`）：

```go
type TokenSet struct {
  AccessToken  string `json:"accessToken"`
  RefreshToken string `json:"refreshToken"`
  ExpiresAt    string `json:"expiresAt"`
}
type GatewayKey struct {
  ID        string   `json:"id"`
  APIKey    string   `json:"api_key"`
  KeyPrefix string   `json:"key_prefix"`
  Scopes    []string `json:"scopes"`
  ExpiresAt *string  `json:"expires_at"`
}
type Credentials struct {
  Server     string      `json:"server"`
  UserID     string      `json:"userId,omitempty"`
  Tokens     *TokenSet   `json:"tokens,omitempty"`
  GatewayKey *GatewayKey `json:"gatewayKey,omitempty"`
}
```

并发与归属规则（`identity.go` 头部注释 + 实现）：
- 刷新/登录/退出共用 `<profile>/credentials.lock` **跨进程文件锁**（扫描 5 秒）；锁内只做「读文件 → 决定 → 写/删」，网络请求在锁外。
- 写入用临时文件 + `rename`（Windows 上必须持锁读，否则改名会失败）。
- 时间常量：`refreshBeforeMs = 5min`（提前刷新）、`staleGraceMs = 30s`（刷新失败仍可用的陈旧窗口）、`httpTimeout = 15s`。
- 401 处理：`Rejected(token)` 把它记成已过期并重换；**一分钟内换来的又被拒就不再换**，交用户重新登录。
- `invalid_grant` → 丢弃 token 等重新登录；其他刷新失败**保留凭据**（网络抖动不代表授权失效）。
- 退出：先撤销网关密钥（`DELETE /api/v1/api-keys/{id}`），再撤销 refresh + access，最后删文件；撤销失败也删文件。

### 2.6 账号与数据密钥（Desktop 侧）

`apps/desktop/src/main/accounts.ts` 头部即目录约定：

```
userData/
  prefs.json                 设备级界面偏好（含 machine_id）
  accounts.json              账号索引：accounts[]、currentId、lastServer
  profiles/<accountId>/
    auth.json                登录态 + 数据密钥（safeStorage 封装）
    credentials.enc.json     runtime 保管的 token 与网关密钥
    runtime.lock             单 runtime 实例锁
    credentials.lock         凭据短事务锁
    runtime/                 会话、事件日志、引擎数据、MCP 配置密文
    prefs.json drafts.json projects.json workspaces/
  Partitions/                Electron 分区（按稳定账号 ID）
```

`apps/desktop/src/main/credentials.ts`：

```ts
export interface Sealed { cipher: 'safeStorage' | 'none'; data: string; version?: 1 }
export interface AuthFile {
  loggedIn: boolean
  user: unknown
  server: unknown
  dataKey?: Sealed      // 本 profile 的数据密钥；退出登录不删
}
```

数据密钥**只在** main 与 runtime 之间流动；runtime 用它封装 `credentials.enc.json`、`device.enc.json`、本机 MCP 配置。

---

## 3. 设备注册（执行设备身份）

### 3.1 标识体系

| 标识 | 生成/来源 | 稳定性 |
|---|---|---|
| `server_id` | 服务端发现（`monkeyai_runtime.server_id`） | 换控制面即变 |
| `user_id` | OAuth `/api/v1/me` | 账号级 |
| `machine_id` | 安装本地 UUID（`prefs.machine_id`） | 保留安装数据则稳定 |
| `boot_id` | runtime 每次启动生成 | 每次重启变 |
| `lease_epoch` | 服务端确认活动控制连接时递增 | 合法重连切换 |
| `connection_id` | 服务端签发 | 续期保持 |
| `operation_id` | 调用方提交变更前生成并保存 | 同一逻辑操作重试保持 |

**设备键 = `(server_id, user_id, machine_id)`**（`deviceKey()` 输出 `JSON.stringify([serverId,userId,machineId])`）。

`packages/protocol/src/devices.ts`（Go 侧 `internal/device/identity.go` 一一对应）：

```ts
export const DEVICE_UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const DEVICE_SESSION_PATTERN = '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'

export interface DeviceIdentity { serverId: string; userId: string; machineId: string }
export interface DeviceTarget extends DeviceIdentity {
  transport: 'local' | 'relay'
  name: string
}
export interface DeviceFileRef extends DeviceIdentity { sessionId: string; path: string }
```

```go
type Identity struct {
  ServerID  string `json:"serverId"`
  UserID    string `json:"userId"`
  MachineID string `json:"machineId"`
}
type Target struct { Identity; Transport string `json:"transport"`; Name string `json:"name"` }
type FileRef struct { Identity; SessionID string `json:"sessionId"`; Path string `json:"path"` }
```

校验规则（两侧必须一致）：
- UUID 允许大写入参，**归一为小写**。
- `name`：1–128 码点，禁 C0/C1 控制符与孤立代理项。
- `path`：1–4096 码点，禁 `\`、盘符前缀、空段、`.`、`..`。

### 3.2 设备状态文件

`<profile>/device.enc.json`（`apps/runtime/internal/remote/state.go`），AES-256-GCM，`stateLimit = 16 KiB`，配 `device.lock`：

```go
type storedState struct {
  Version             uint64          `json:"version"`              // 必须 1
  ServerURL           string          `json:"server_url"`
  Identity            device.Identity `json:"identity"`
  Seed                string          `json:"seed"`                 // base64url(32B Ed25519 seed)
  Enabled             bool            `json:"enabled"`              // 用户显式开关
  PendingRevoke       bool            `json:"pending_revoke"`       // 待同步撤销
  Generation          uint64          `json:"generation"`           // 本地状态代次
  RegistrationVersion uint64          `json:"registration_version"`
  GrantVersion        uint64          `json:"grant_version"`
}

// 对外的只读快照（不含私钥）
type Snapshot struct {
  Identity            device.Identity `json:"identity"`
  PublicKey           string          `json:"publicKey"`
  Enabled             bool            `json:"enabled"`
  PendingRevoke       bool            `json:"pendingRevoke"`
  Generation          uint64          `json:"generation"`
  RegistrationVersion uint64          `json:"registrationVersion"`
  GrantVersion        uint64          `json:"grantVersion"`
}
```

硬性不变量：
- 打开时必须校验**原凭据**同账号同 issuer（`ErrCredentials = device_identity_required`），不能凭相同 userId 认领旧目录。
- 文件里**不保存** boot_id、活动连接、临时恢复意图。
- 关闭先停入口，再落盘关闭状态；`PendingRevoke` 未同步前不能重新发布。
- 任何握手都不能让 `RegistrationVersion` / `GrantVersion` **回退**。

### 3.3 上线握手（设备证明）

源码：`internal/tunnel/protocol.go`、`proof.go`、`connection.go`；TS 对应 `packages/protocol/src/device-tunnel.ts`。

#### 3.3.1 常量

```go
const (
  Version             = 1
  HandshakeLimit      = 64 * 1024        // 握手消息上限
  FrameLimit          = 1024 * 1024      // 数据帧上限
  HandshakeTimeout    = 60 * time.Second
  ControlStreams      = 64
  DataStreams         = 16
  MaxSafeInteger      = 1<<53 - 1
  ACPVersion          = 1
  RuntimeAPIVersion   = 1
  MaxProtocolVersions = 8
  MaxProtocolVersion  = 65535
)
```

#### 3.3.2 端点

```text
GET {bridge_url}?channel_kind=control|data&tunnel_version=1
Authorization: Bearer <OAuth access token>
Upgrade: websocket
Origin: 必须为空（服务端拒绝带 Origin）
```

Upgrade 前的失败仍是 REST 信封：

```json
{ "error": { "code": "invalid_token" } }      // 401
{ "error": { "code": "permission_denied" } }  // 403
{ "error": { "code": "upgrade_required" } }   // 409，channel/version 不对
{ "error": { "code": "authorization_state_unavailable" } } // 503
```

客户端只保留 `invalid_token` 与 `permission_denied` 两个已知码（`upgradeFailure`）。

#### 3.3.3 消息序列

```
客户端 → {"type":"hello", ...}                                （64 KiB 内）
服务端 → {"type":"challenge", ...}                            60 秒 TTL
客户端 → {"type":"proof", challenge_id, signature}
服务端 → {"type":"ready", ...}
客户端 → {"type":"ready_ack", registration_version, lease_epoch}
→ 之后 control/data 通道进入 yamux（bind_identity 在此关闭连接）
```

任一步失败，服务端或客户端可发：

```go
type Failure struct { Type string `json:"type"`; Code string `json:"code"` }  // Type 恒为 "error"
```

#### 3.3.4 结构体全集

```go
type ProtocolVersions struct {
  ACP        []uint64 `json:"acp"`
  RuntimeAPI []uint64 `json:"runtime_api"`
}

type Hello struct {
  Type           string           `json:"type"`                  // "hello"
  Version        uint64           `json:"tunnel_version"`        // 1
  Channel        string           `json:"channel_kind"`          // "control" | "data"
  Intent         string           `json:"intent"`                // "publish" | "bind_identity" | "attach"
  MachineID      string           `json:"machine_id"`
  PublicKey      string           `json:"execution_public_key"`  // base64url(32B Ed25519 pub)
  BootID         string           `json:"boot_id"`
  DisplayName    string           `json:"display_name"`          // ≤128
  Platform       string           `json:"platform"`              // ≤32，darwin 归一为 "macos"
  Arch           string           `json:"arch"`                  // ≤32
  DeploymentMode string           `json:"deployment_mode"`       // "desktop_managed" | "standalone"
  LeaseEpoch     uint64           `json:"lease_epoch,omitempty"`
  RestoreRevoked bool             `json:"restore_revoked,omitempty"`
  Protocols      ProtocolVersions `json:"protocols"`
}

type Challenge struct {
  Type                string `json:"type"`            // "challenge"
  ServerID            string `json:"server_id"`
  OwnerID             string `json:"owner_user_id"`
  ID                  string `json:"challenge_id"`
  Nonce               string `json:"nonce"`           // base64url(32B)
  TTLMS               uint64 `json:"ttl_ms"`          // 1..60000
  ServerTime          string `json:"server_time"`     // UTC RFC3339，带 Z
  GrantID             string `json:"grant_id"`
  RegistrationVersion uint64 `json:"registration_version"`
}

type Proof struct {
  Type        string `json:"type"`          // "proof"
  ChallengeID string `json:"challenge_id"`
  Signature   string `json:"signature"`     // base64url(64B)
}

type Addresses struct {
  HTTPBase  string `json:"http_base"`   // 设备代理前缀
  FilesBase string `json:"files_base"`  // {files_origin}/endpoints/{machine_id}/files/
}

type Ready struct {
  Type                string     `json:"type"`             // "ready"
  ServerID            string     `json:"server_id"`
  MachineID           string     `json:"machine_id"`
  RegistrationVersion uint64     `json:"registration_version"`
  GrantVersion        uint64     `json:"grant_version"`
  LeaseEpoch          uint64     `json:"lease_epoch,omitempty"`
  Bound               bool       `json:"bound"`
  Addresses           *Addresses `json:"public_addresses,omitempty"`
}

type Acknowledge struct {
  Type                string `json:"type"`   // "ready_ack"
  RegistrationVersion uint64 `json:"registration_version"`
  LeaseEpoch          uint64 `json:"lease_epoch,omitempty"`
}
```

`Hello.Validate()` 的通道约束：

| channel_kind | intent | lease_epoch | restore_revoked |
|---|---|---|---|
| `control` | `publish` 或 `bind_identity` | 必须为 0 | 仅 `publish` 可为 true |
| `data` | `attach` | ≥1 且 ≤ MaxSafeInteger | 必须为 false |

`Ready.Validate(hello, challenge)`：

- `bound` 必须 true；`server_id` 与 challenge 一致；`machine_id` 与 hello 一致；
- 版本号不得小于 challenge 的 `registration_version`，且不得回退本地已保存值；
- `bind_identity`：`lease_epoch == 0` 且无 `public_addresses`；
- `publish`/`attach`：`grant_version > 0`、`lease_epoch > 0`、必须有 `public_addresses`；`attach` 的 epoch 必须等于 hello 的。

#### 3.3.5 签名规范输入（跨语言唯一编码）

```go
const ProofPurpose = "monkeyai.endpoint.proof.v1"

// 固定顺序数组，不用对象（避免成员顺序影响签名）
[]any{
  "monkeyai.endpoint.proof.v1",
  []any{tunnel_version, channel_kind, intent, machine_id, execution_public_key,
        boot_id, display_name, platform, arch, deployment_mode,
        lease_epoch, restore_revoked, protocols.acp, protocols.runtime_api},
  []any{server_id, owner_user_id, challenge_id, nonce, ttl_ms, server_time,
        grant_id, registration_version},
}
```

编码规则：
- 省略的 `lease_epoch` 编 0，`restore_revoked` 编 false。
- 字符串用 JSON 标准转义，**额外**把 `<` `>` `&` U+2028 U+2029 编成小写 `\uXXXX`（与 Go `encoding/json` 一致）。
- 公钥、nonce、签名为**无填充 base64url**。
- UUID 小写；整数限制在 JS 安全整数范围。
- 签名 = `Ed25519(privateKey, ProofInput bytes)`。

共享测试向量：`packages/contract/vectors/device-proof.json`（覆盖 publish / bind_identity / data / 非 ASCII）。

#### 3.3.6 三种 intent 的语义差异

| intent | 作用 | 是否建立业务路由 | 是否需要 grant_version > 0 |
|---|---|---|---|
| `publish` | 建立远程执行服务，分配 lease_epoch | 是 | 是 |
| `bind_identity` | 只把授权族绑定到本设备，确认账号归属 | 否，确认后即关闭 | 否（可为 0） |
| `attach` | 数据通道附着到现有 epoch | 附着 | 是 |

`bind_identity` 使用场景：重新登录后恢复绑定、启动时静默认设备。**它不改变**运行方式、活动授权、远程开关或在线租约。

#### 3.3.7 错误码（握手层）

| code | 含义 |
|---|---|
| `invalid_tunnel_message` | 严格解码失败、字段越界 |
| `invalid_device_proof` | 验签失败 |
| `device_identity_mismatch` | challenge 的 server/owner 与本机身份不符 |
| `device_registration_conflict` | 公钥已存在且不一致 |
| `device_registration_changed` | 并发登记版本变化，需重新 hello/proof |
| `device_process_conflict` | 同设备不同 boot_id 已有未失效控制租约 |
| `device_grant_conflict` | 授权族已绑定其他设备 |
| `permission_denied` | scope 不足 |
| `authorization_state_unavailable` | 授权核验暂不可用 |
| `upgrade_required` | 无共同协议版本 |

---

## 4. 控制面（服务端）接口全集

来源：`docs/REMOTE-RUNTIME-BACKEND.md`（契约）+ `apps/runtime/internal/controlplane/*.go`（客户端实现）。

### 4.1 接口一览

| 功能 | 方法与路径 | 鉴权 | 用途 |
|---|---|---|---|
| OAuth 发现 | `GET /.well-known/oauth-authorization-server` | 无 | 端点 + `monkeyai_runtime` 扩展 |
| 授权 | `GET /oauth/authorize` | 浏览器会话 | 授权码 |
| 换票 | `POST /oauth/token` | public client | 授权码 / 刷新 |
| 撤销 | `POST /oauth/revoke` | public client | 撤销 token |
| 当前用户 | `GET /api/v1/me` | Bearer | 登录后取用户 |
| 设备目录 | `GET /api/v1/endpoints?capability=execute&page=&page_size=` | Bearer | 本人设备列表 |
| 移除远程登记 | `DELETE /api/v1/endpoints/{machine_id}`（`If-Match: "<registration_version>"`） | Bearer + 管理权限 | 撤销目标远程访问 |
| 隧道上线 | `GET /api/v1/endpoint-bridge`（升级 WS/WSS） | Bearer | 设备证明 + 控制/数据通道 |
| 连接授权 | `POST /api/v1/endpoints/{machine_id}/connections` | Bearer | 新建/续期控制端票据 |
| 业务代理 | `/api/v1/endpoints/{machine_id}/proxy/*` | 票据 | 白名单 ACP/MCP/上传/文件 |
| 撤销网关密钥 | `DELETE /api/v1/api-keys/{id}` | Bearer | 退出登录前置 |
| 独立执行授权（**目标**） | `POST /oauth/device/authorization` | 表单 | RFC 8628 设备码 |
| 设备码裁决（**目标**） | `POST /api/auth/v1/device/decision` | 浏览器会话 | 批准/拒绝 |

### 4.2 发现文档扩展

`GET /.well-known/oauth-authorization-server` 保留原字段，增加 `monkeyai_runtime`：

```jsonc
{
  "issuer": "https://control.example.com",
  "authorization_endpoint": "...",
  "token_endpoint": "...",
  "revocation_endpoint": "...",
  "scopes_supported": ["device:bind", "session:read", "..."],
  "monkeyai_runtime": {
    "server_id": "<uuid>",
    "bridge_url": "wss://control.example.com/api/v1/endpoint-bridge",
    "files_origin": "https://files.example.com",
    "preview_origin_template": "...",                          // 可选
    "access_signing_keys": [
      { "kid": "k1", "algorithm": "Ed25519", "public_key": "<base64url 32B>" }
    ],
    "runtime_api": [1],
    "tunnel_versions": [1],
    "features": {
      "device_binding": true,
      "desktop_managed": true,
      "runtime_relay": true,
      "device_grant": false,
      "session_index": false,
      "terminal_ws": true
    }
  }
}
```

Go 结构（`internal/controlplane/runtime.go`）：

```go
type RuntimeMetadata struct {
  ServerID       string              `json:"server_id"`
  BridgeURL      string              `json:"bridge_url"`
  FilesOrigin    string              `json:"files_origin"`
  RuntimeAPI     []int               `json:"runtime_api"`
  TunnelVersions []int               `json:"tunnel_versions"`
  Features       map[string]bool     `json:"features"`
  SigningKeys    []access.SigningKey `json:"access_signing_keys,omitempty"`
}
```

客户端校验（`DiscoverRuntime`）：
- 超时 10 秒；**不跟随重定向**。
- 404 / 401 / 403 / 3xx / 非 JSON → 视为「服务端未提供扩展」，返回 `nil`，不报错、不重试。
- `monkeyai_runtime` 缺失或 `null` → `nil`。
- `issuer` 归一后必须等于 server；`server_id` 必须是规范 UUID；版本数组 1–32 项、1–65535、无重复。
- `device_binding` 与 `runtime_relay` 都没有 → `nil`。
- 缺 `runtime_api: 1` 或 `tunnel_versions: 1` → `ErrRuntimeUpgrade`（`upgrade_required`）。
- `bridge_url` 协议必须与 server 对应（http→ws，https→wss），无 user/query/fragment；`files_origin` 同协议、仅 origin。
- `runtime_relay` 为真时必须有 `files_origin`，且 `access_signing_keys` 必须能构成合法 Verifier（≤8 项，`algorithm == "Ed25519"`，kid `^[a-zA-Z0-9_-]{1,64}$`）。

### 4.3 设备目录

请求：

```http
GET /api/v1/endpoints?capability=execute&page=1&page_size=100
Authorization: Bearer <token>
X-MAI-Runtime-API: 1
```

响应（平铺分页，`version` 与 `items` 同级）：

```jsonc
{
  "items": [
    {
      "machine_id": "00000000-0000-4000-8000-000000000001",
      "owner_user_id": "00000000-0000-4000-8000-0000000000aa",
      "display_name": "Windows 工作电脑",
      "platform": "windows",
      "arch": "amd64",
      "deployment_mode": "desktop_managed",
      "execution_supported": true,
      "remote_access_state": "enabled",
      "status": "online",
      "last_seen_at": "2026-10-12T08:00:00Z",
      "runtime_version": "1.2.3",
      "engine_version": "0.9.0",
      "protocols": { "acp": [1], "runtime_api": [1] },
      "capability_summary": {},
      "engine_health": "ok",
      "boot_id": "<uuid>"            // 仅在线时
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 100,
  "version": 1                     // 非空字符串 或 非负安全整数
}
```

字段枚举：
- `status`: `online` | `offline` | `auth_required` | `draining` | `updating` | `incompatible` | `revoked`
- `remote_access_state`: `enabled` | `disabled` | `revoked`
- `deployment_mode`: `''` | `desktop_managed` | `standalone`

客户端归一后的类型（`packages/protocol/src/device-directory.ts`）：

```ts
export interface RemoteDevice {
  target: DeviceTarget
  platform: string
  arch: string
  deploymentMode: '' | 'desktop_managed' | 'standalone'
  status: 'online' | 'offline' | 'auth_required' | 'draining' | 'updating' | 'incompatible' | 'revoked'
  accessState: 'enabled' | 'disabled' | 'revoked'
  executionSupported: boolean
  compatible: boolean               // protocols.acp 含 1 且 runtime_api 含 1
}
export interface DeviceDirectory {
  supported: boolean
  serverId?: string
  devices: RemoteDevice[]
}
```

客户端拒绝整个目录的条件（`ListDevices`）：
- `items` / `total` 为 null，`page` 不匹配，`page_size != 100`，`total > 1000`；
- `version` 在分页间变化，或 `total` 变化；
- 重复 `machine_id`，`owner_user_id` 非本人；
- 文本字段超限或含控制符，`execution_supported` 缺失；
- `len(items) != 100` 但仍未取满 `total`；
- 最多 10 页（1000 条）。

### 4.4 连接票据（控制端取票）

请求：

```http
POST /api/v1/endpoints/{machine_id}/connections
Authorization: Bearer <token>

// 新建
{ "supported_protocols": { "acp": [1], "runtime_api": [1] },
  "scopes": ["session:read","session:control","files:read","files:write","resources:manage"] }

// 续期
{ "supported_protocols": { "acp": [1], "runtime_api": [1] },
  "connection_id": "<uuid>" }
```

响应 200：

```jsonc
{
  "connection_id": "00000000-0000-4000-8000-000000000002",
  "machine_id": "00000000-0000-4000-8000-000000000001",
  "http_base": "https://control.example.com/api/v1/endpoints/00000000-0000-4000-8000-000000000001/proxy/",
  "ticket": "opaque-random-ticket",
  "ticket_version": 1,
  "expires_at": "2026-10-12T08:15:00Z",
  "expires_in": 900,
  "server_time": "2026-10-12T08:00:00Z",
  "scopes": ["session:read","session:control","files:read","files:write"],
  "protocol": { "acp": 1, "runtime_api": 1 }
}
```

Go 归一类型（`internal/controlplane/devices.go`）：

```go
type DeviceTicket struct {
  ConnectionID string   `json:"connectionId"`
  MachineID    string   `json:"machineId"`
  HTTPBase     string   `json:"httpBase"`
  FilesOrigin  string   `json:"filesOrigin,omitempty"`
  Token        string   `json:"token"`
  Version      uint64   `json:"version"`
  RemainingMS  int64    `json:"remainingMs"`
  Scopes       []string `json:"scopes"`
}
```

TS 同形（`packages/protocol/src/device-directory.ts`）+ `RuntimeEndpoint`：

```ts
export interface RuntimeEndpoint {
  httpBase: string          // 如 http://127.0.0.1:52011 或 https://.../proxy/
  token: string
  target?: DeviceTarget
  connectionId?: string
  filesOrigin?: string
}
```

**客户端强校验**（`ConnectDevice` + `DeviceConnections.renew`，两处都要照抄）：
- `http_base` 必须等于 `归一化 server + "/api/v1/endpoints/{machine_id}/proxy/"`；
- `machine_id` 回显一致；续期时 `connection_id` 必须不变；
- `ticket_version` 单调递增；
- `ticket` 长度 32–256，字符集 `[A-Za-z0-9_-]`；
- `expires_in` ∈ (0, 900]，扣除请求耗时后剩余必须 > 0；
- `scopes` 去重、必须全部属于 5 个业务权限、必须含 `session:read`；
- `protocol.acp == 1 && protocol.runtime_api == 1`；
- 拒绝重定向。

票据续期策略（`apps/desktop/src/main/device-connections.ts`）：
- 按 `deviceKey` 串行，同一设备同一时刻只有一个在途申请；
- 到期前提前续期：`提前量 = min(60s, remainingMs/5)`；
- 失败不延长旧票据有效期；`connection_expired` 时删除条目，下次重新申请授权；
- 关窗 `release()` 停止续期，但**不立即丢弃**在途票据（服务端额度已被占用）；
- 剩余寿命上限 900_000 ms。

### 4.5 撤销远程登记

```http
DELETE /api/v1/endpoints/{machine_id}
If-Match: "<registration_version>"
```

- 204 成功；重复删除同一已撤销记录仍 204；
- 版本不匹配 → `412 device_registration_changed`；
- 412 时的恢复路径（`Service.syncRevoke`）：先用 `bind_identity` 握手拿当前 `registration_version`，再按用户仍有效的关闭意图重试。

Go 实现（`controlplane/runtime.go:RevokeDevice`）：

```go
func (a *API) RevokeDevice(ctx context.Context, machineID string, registration uint64) error
// Header: If-Match: "<registration>"
// 404 视为已删除，返回 nil
```

### 4.6 独立执行授权（目标态，尚未上线）

`POST /oauth/device/authorization`（表单）：

```text
client_id=monkeyai-runtime
scope=<空格分隔>
machine_id=<uuid>
execution_public_key=<base64url 32B>
display_name=...
platform=...
arch=...
```

→ `device_code`、`user_code`、`verification_uri`、`expires_in`（默认 600s）、`interval`（默认 5s）。

裁决：`POST /api/auth/v1/device/decision`，body `{ request_id, decision, scopes }`，权限只能收窄。

兑换：`POST /oauth/token` 增加 `grant_type=urn:ietf:params:oauth:grant-type:device_code`，成功响应额外含 `server_id`、`machine_id`、`grant_id`、`scope`。

---

## 5. 隧道内部协议（控制通道 / 数据通道）

### 5.1 两条通道

| 通道 | 承载 | stream 上限 | 用途 |
|---|---|---|---|
| `control` | 一份 yamux session | 64 | 中转打开业务流；runtime 反向打开内部控制流；**只装配 ACP** |
| `data` | 一份 yamux session | 16 | HTTP 正文、文件、上传、MCP、终端 |

yamux 参数（`tunnel/streams.go`）：

```go
config.AcceptBacklog          = limit            // 64 / 16
config.MaxStreamWindowSize    = 256 * 1024
config.KeepAliveInterval      = 15 * time.Second
config.ConnectionWriteTimeout = 10 * time.Second
config.StreamOpenTimeout      = 10 * time.Second
config.StreamCloseTimeout     = time.Second
```

数据通道额外有流名额预算（`data_budget.go`）：16 条流里常规流最多 15 条，其中终端流最多 8 条，**保留 1 条给候选**（带 `reattach=1` 的重连）。旧流关闭时优先把候选原子转为常规；候选 5 秒内不能转入则关闭（`CandidateTimeout`），返回 `terminal_limit_reached`。

### 5.2 控制流（runtime → 中转，反向流）

Host 固定 `relay.internal`，路径固定：

| 路径 | 说明 |
|---|---|
| `POST /_control/access-lease` | 租约交换 |
| `GET /_control/events` | `application/x-ndjson` 事件流 |
| `GET /_control/status` | 返回 `lease_epoch`、`data_online` |

```go
const (
  ControlHost       = "relay.internal"
  ControlLeasePath  = "/_control/access-lease"
  ControlEventsPath = "/_control/events"
  ControlStatusPath = "/_control/status"
  ControlTimeout    = 10 * time.Second
  HeartbeatInterval = 15 * time.Second
  HeartbeatTimeout  = 45 * time.Second
)

type ControlReply struct {
  Signed     string `json:"signed,omitempty"`      // 成功：签名租约
  Revocation string `json:"revocation,omitempty"`  // 失效：签名撤销
  Code       string `json:"code,omitempty"`        // 503 时的原因码
}

type ControlEvent struct {
  Type         string `json:"type"`                    // ready | heartbeat | refresh | revocation
  ConnectionID string `json:"connection_id,omitempty"` // refresh 时必填
  Signed       string `json:"signed,omitempty"`        // revocation 时必填（≤16 KiB）
}

type ControlStatus struct {
  Epoch      uint64 `json:"lease_epoch"`
  DataOnline bool   `json:"data_online"`
}
```

事件语义：
- 第一条必须是 `ready`（确认中转已接管控制流），否则结束整个 endpoint。
- `refresh`：票据轮换，触发签名租约重新核验。
- `revocation`：携带签名撤销，验签失败或事件流结束都**结束整个 endpoint**（防止静默漏掉撤销）。
- 心跳 15 秒；45 秒收不到有效事件即关闭本 epoch 访问。
- 单条事件 ≤ 64 KiB。

### 5.3 业务流（中转 → runtime，正向流）

Host 固定 `device.internal`，路径白名单（`internal/httpserver/remote.go`）：

| 方法 | 路径 | 所需业务权限 |
|---|---|---|
| `GET` (Upgrade) | `/acp` | `session:read` |
| `GET` (Upgrade) | `/terminal` | `session:control`（且 feature `terminal_ws`） |
| `POST` | `/read/session` | `session:read` |
| `POST` | `/read/config` | `resources:manage` |
| `POST` | `/read/interaction` | `session:control` |
| `POST` | `/write/resource` | `resources:manage` |
| `GET`/`HEAD` | `/files/{grant}/{path}` | `files:read` |
| `POST`/`PUT`/`HEAD`/`DELETE` | `/uploads/*` | `files:write` |
| `GET`/`POST`/`DELETE` | `/cap/{server}/mcp` | `files:read` |
| 其他 | — | 404 `not_found` |

进入业务回调前，runtime 会**删除** `Authorization` 与所有 `X-Monkeyai-*` 头，防止内部断言泄漏给能力服务。

失败响应统一：`{"error":{"code":"..."}}`，码为 `invalid_request` / `not_found` / `invalid_access_message` / `invalid_access_lease` / `permission_denied` / `authorization_state_unavailable` / `access_limit_reached`。

---

## 6. 访问断言与租约（中转 → 执行设备授权）

源码：`internal/access/{protocol,signature,leases,exchange,context,clock}.go`。这是**每次业务请求**的授权闸门。

### 6.1 常量与 scope

```go
const (
  Header                   = "X-MonkeyAI-Access"
  Audience                 = "monkeyai-runtime"
  AssertionType            = "monkeyai.access.assertion.v1"
  LeaseType                = "monkeyai.access.lease.v1"
  RevocationType           = "monkeyai.access.revocation.v1"
  LeaseTTL                 = 60 * time.Second
  RenewInterval            = 20 * time.Second
  MaxAuthAge               = 180 * time.Second
  MaxTicketTTL             = 15 * time.Minute
  MaxConnections           = 8
  MaxRememberedConnections = 1024
  MaxPendingLeases         = 64

  SessionRead      = "session:read"
  SessionControl   = "session:control"
  FilesRead        = "files:read"
  FilesWrite       = "files:write"
  ResourcesManage  = "resources:manage"
)
```

### 6.2 结构体

```go
type SigningKey struct {
  ID        string `json:"kid"`
  Algorithm string `json:"algorithm"`      // "Ed25519"
  PublicKey string `json:"public_key"`     // base64url 32B
}

// 核心授权对象；不含本机角色
type Authority struct {
  ServerID      string   `json:"server_id"`
  OwnerID       string   `json:"owner_user_id"`
  MachineID     string   `json:"machine_id"`
  ConnectionID  string   `json:"connection_id"`
  ClientGrantID string   `json:"client_grant_id"`
  GrantVersion  uint64   `json:"grant_version"`
  AccessVersion uint64   `json:"access_version"`
  Epoch         uint64   `json:"lease_epoch"`
  Scopes        []string `json:"scopes"`            // ASCII 升序、去重、1..5 项
}

type Assertion struct {
  Type      string    `json:"type"`             // monkeyai.access.assertion.v1
  Issuer    string    `json:"issuer"`           // 已确认的 issuer，不发尾斜杠
  Audience  string    `json:"audience"`         // monkeyai-runtime
  KeyID     string    `json:"kid"`
  Auth      Authority `json:"authorization"`
  ExpiresAt string    `json:"expires_at"`       // UTC RFC3339 Z
}

type LeaseRequest struct {
  Type         string    `json:"type"`              // access_lease_request
  Auth         Authority `json:"authorization"`
  Nonce        string    `json:"nonce"`             // base64url 32B，一次性
  Sequence     uint64    `json:"lease_seq"`         // 单调递增
  BootID       string    `json:"boot_id"`
  RequireFresh bool      `json:"require_fresh"`     // 新访问 true，后台续租 false
}

type LeaseUpdate struct {
  Type              string    `json:"type"`                // monkeyai.access.lease.v1
  Issuer            string    `json:"issuer"`
  Audience          string    `json:"audience"`
  KeyID             string    `json:"kid"`
  Auth              Authority `json:"authorization"`
  Nonce             string    `json:"nonce"`
  Sequence          uint64    `json:"lease_seq"`
  BootID            string    `json:"boot_id"`
  TTLMS             uint64    `json:"ttl_ms"`              // 1..60000
  TicketRemainingMS uint64    `json:"ticket_remaining_ms"` // 1..900000
  AuthAgeMS         uint64    `json:"auth_age_ms"`         // < 180000
  ServerTime        string    `json:"server_time"`
  VerificationState string    `json:"verification_state"`  // "fresh" | "grace"
}

type Revocation struct {
  Type          string `json:"type"`           // monkeyai.access.revocation.v1
  Issuer        string `json:"issuer"`
  Audience      string `json:"audience"`
  KeyID         string `json:"kid"`
  ServerID      string `json:"server_id"`
  OwnerID       string `json:"owner_user_id"`
  MachineID     string `json:"machine_id"`
  Epoch         uint64 `json:"lease_epoch"`
  BootID        string `json:"boot_id"`
  ConnectionID  string `json:"connection_id,omitempty"`   // 连接级撤销时给
  AccessVersion uint64 `json:"access_version,omitempty"`  // 同上，>0
}
// ConnectionID 为空 = 撤销整个设备隧道（AccessVersion 必须为 0）
```

### 6.3 签名格式

```text
X-MonkeyAI-Access: base64url(JSON) + "." + base64url(Ed25519(signingPrefix + 第一段payload))
signingPrefix = "monkeyai.access.signed.v1."
总长 ≤ 16 KiB；无填充；验签用原始字节，不重新序列化
```

### 6.4 租约生命周期

1. runtime 记录本地单调起点 `t0`，发 `access_lease_request`（含 connection_id、nonce、lease_seq、boot_id、epoch）。
2. 中转核验用户/授权族/connection/策略，返回签名 `access_lease_update`，绑定请求字段、权限、版本、`ttl_ms`、`server_time`、`verification_state`。
3. runtime 只接受匹配本次请求且未消费的回应；拒绝旧 boot/epoch、重放、迟到旧序号。**本地截止点 = t0 + ttl_ms**（不从收到回应起算）。
4. 首次租约建立前不分派业务；续租只延长期限，不扩权。

故障宽限（`MaxAuthAge = 180s`，从**最后一次权威核验成功**起算）：

| 场景 | 行为 |
|---|---|
| 已建立 ACP/MCP 连接 | 按原 scope 继续目标内读写、创建、审批、取消 |
| 已核验的在途文件传输 | 受原文件授权 + 宽限硬截止点约束 |
| 新 connectionId / 重建业务连接 / 票据签发 / 扩权 | 必须实时核验，否则 `authorization_state_unavailable` |
| 新文件 grant | 必须有效核验 |

硬截止 = `min(原 ticket 到期, 最后核验成功 + 180s)`。撤销立即失效，**无宽限**。

### 6.5 时钟

```go
type ClockEstimate struct {
  Usable        bool      `json:"usable"`
  Time          time.Time `json:"server_time"`
  OffsetMS      int64     `json:"clock_offset_ms"`
  RTTMS         int64     `json:"rtt_ms"`
  UncertaintyMS int64     `json:"time_uncertainty_ms"`
  AgeMS         int64     `json:"time_reference_age_ms"`
}
```

首版上限：授时年龄 120 秒、不确定度 5 秒；不满足时返回 `clock_sync_unavailable`（文件 grant 拒绝签发）。

---

## 7. 远程设备连接（控制端视角）

### 7.1 桌面端的完整链路

```
renderer 点击设备 (devices:open machineId)
  → main: runtimeDevices() 取目录 → 校验 executionSupported && compatible && enabled && online
  → DeviceWorkbenches.open(target, newWindow) 建/移动工作台（独立 persist partition）
  → renderer 连 ACP：host.getRuntimeEndpoint()
      → main: readyRuntime(sender)
          → 若 target.transport === 'relay' → DeviceConnections.get(target)
              → runtime: _monkeyai/devices/connect { serverId, machineId, connectionId? }
                  → runtime: POST /api/v1/endpoints/{machineId}/connections
              → 校验票据 → 返回 RuntimeEndpoint
  → renderer: openWebSocket(runtimeAcpTarget(endpoint))
              url = ws(s)://{httpBase}/acp
              subprotocols = ["monkeyai.v1", "monkeyai.token.<ticket>"]
```

关键常量（`packages/protocol/src/runtime-endpoint.ts`）：

```ts
export const RUNTIME_ACP_PATH = '/acp'
export const RUNTIME_ACP_SUBPROTOCOL = 'monkeyai.v1'
export const RUNTIME_TOKEN_SUBPROTOCOL_PREFIX = 'monkeyai.token.'   // 浏览器 WS 不能带自定义头
export const REMOTE_ACP_FRAME_BYTES = 1024 * 1024
export const RUNTIME_DESIGN_RESOURCES_PATH = '/design-resources'

export function runtimeAcpTarget(endpoint: RuntimeEndpoint): { url: string; protocols: string[] }
export function runtimeTerminalTarget(endpoint: RuntimeEndpoint, reattach = false): { url: string; protocols: string[] }
export function runtimeCapabilityUrl(endpoint: RuntimeEndpoint, server: string): string   // cap/{server}/mcp
export function runtimeDesignResourcesUrl(endpoint: RuntimeEndpoint, path: string, query?: string): string
```

`runtimeTerminalTarget(..., true)` 会在 URL 上加 `?reattach=1`，用于满额重连占候选名额。

### 7.2 票据必须每次请求重新取

`apps/web/src/services/host/runtime-fetch.ts`：

- 每次 HTTP 请求前重新 `host.getRuntimeEndpoint()`，比对 `httpBase`、`connectionId`、`deviceKey(target)` 三者未变，否则 `device_target_changed`；
- 请求 URL 必须落在 `httpBase` 的 origin + pathname 前缀内；
- `Authorization: Bearer <最新 ticket>`，`credentials: 'omit'`，`redirect: 'error'`。

ACP 连接的重连策略（`apps/web/src/services/acp/index.ts:openChannel`）：

- 握手失败且 `target.transport === 'relay'` → 用 `host.getRuntimeEndpoint(失败的 token)` 强制换票，**只重试一次**；
- 若拿到的 endpoint 的 `httpBase`/`token` 与已试过的相同，不再重试。

### 7.3 设备作用域与窗口绑定（防串台）

`apps/desktop/src/main/device-windows.ts`：

```ts
export interface DeviceAccountContext {
  accountId: string
  userId: string
  serverUrl: string
  machineId: string
  machineName: string
  serverId?: string           // 仅来自确认过的发现；旧服务端不给
}
export interface DeviceWindowBinding {
  readonly generation: number
  readonly account: Readonly<DeviceAccountContext>
  readonly target: Readonly<DeviceTarget> | null   // null = 尚未规范化的原本机入口
}
```

- `invalidate()`：账号变更，立即让所有在途结果失效；
- `bind()`：只由 main 创建工作台时调用，`target.serverId/userId` 必须与账号一致；已绑定后不可换设备，只能换窗口；
- `capture()`：原本机窗口跟随账号切换；已绑定 `relay` 的窗口保持原作用域；
- `assertCurrent()`：每次异步回包都要重新核验 `binding === current && generation === current`。

`apps/desktop/src/main/device-session.ts`：每个设备独立 Electron 分区，名为：

```text
monkeyai-device-v2-<sha256(accountId)[:32]>-<sha256(deviceKey(target))[:32]>
```

命中 CSP 时把 `connect-src` 扩展到 `{server.origin} {ws.origin}`。旧分区名 `monkeyai-device-<sha256(accountId)>-<sha256(deviceKey)>` 会原子迁移。

### 7.4 远程页面的 IPC 白名单

`apps/desktop/src/main/device-directory.ts` 定义 `remoteHostChannels`：远程工作台只能调用列表内的通道（约 40 个），其他一律 `remote_host_unsupported`。**远程页面不能**注册能力、读本机网关凭据、调用本机宿主管理接口。

移动端等价约束：远程会话页面不得复用「本机」的设备开关、账号切换、更新安装等宿主能力。

### 7.5 本机远程访问开关（执行端侧）

`RemoteServiceStatus`（`packages/protocol/src/remote-service.ts`）：

```ts
export type RemoteServicePhase =
  | 'idle' | 'checking' | 'disabled' | 'connecting' | 'online'
  | 'revocation_pending' | 'unsupported' | 'paused' | 'error'

export interface DeviceExecutionState {
  identity: DeviceIdentity
  publicKey: string
  enabled: boolean
  pendingRevoke: boolean
  generation: number
  registrationVersion: number
  grantVersion: number
}

export interface RemoteServiceStatus {
  clock?: { usable: boolean; server_time: string; clock_offset_ms: number;
            rtt_ms: number; time_uncertainty_ms: number; time_reference_age_ms: number }
  phase: RemoteServicePhase
  supported: boolean
  device?: DeviceExecutionState
  reason?: string
}
```

Go 侧同形（`internal/remote/service.go:ServiceStatus`）。

状态机（`Service.change` / `Service.run`）：

```
SetEnabled(true)  → interrupt()（先撤销所有本机访问）→ 发现 → 若无 PendingRevoke 则同步撤销
                  → state.SetEnabled(true) → phase=connecting
                  → run(): 无 token 先 bind_identity；features 齐备则 StartEndpoint → phase=online
SetEnabled(false) → interrupt() → state.SetEnabled(false) → phase=revocation_pending
                  → syncRevoke() → ConfirmRevoked(generation) → phase=disabled
Logout            → change(false, resume=false) → 再尝试 syncRevoke（失败保留 pending）
Pause（休眠/切账号）→ interrupt() → phase=paused（不改用户开关）
Refresh           → 仅当 phase 不在 online/connecting/checking 时才 Start()
```

`onReady` 语义：控制 `ready` **校验并落盘后**同步调用，早于 `ready_ack` 与数据通道创建；`syncRevoke` 的 412 恢复依赖它消费临时恢复意图。

`OnControlReady: func() { *restore = false }` —— 恢复意图（`restore_revoked=true`）在控制 ready 落盘后**立即消费**，不等待 `ready_ack` 或数据附着。

---

## 8. 远程设备上的会话控制

### 8.1 ACP 方法白名单与 scope 映射

源码：`apps/runtime/internal/app/remote.go:remoteScopes`。**这是远程能做什么的完整清单**，未列出的方法一律 `permission_denied`。

`session:read`：

```text
initialize authenticate session/list session/load
_monkeyai/capabilities/list _monkeyai/projects/list _monkeyai/session/messages
_monkeyai/session/outline _monkeyai/session/tool_output _monkeyai/session/state/get
_monkeyai/session/resources _monkeyai/drafts _monkeyai/operations/get
```

`session:control`：

```text
session/new session/prompt session/cancel session/set_mode session/close session/delete
_monkeyai/directories/list
_monkeyai/terminal/get _monkeyai/terminal/list _monkeyai/terminal/open _monkeyai/terminal/close
_monkeyai/projects/create _monkeyai/projects/update _monkeyai/projects/remove _monkeyai/projects/move
_monkeyai/session/rename _monkeyai/sessions/delete _monkeyai/session/compact _monkeyai/session/flags
_monkeyai/session/resources/set _monkeyai/session/model/set _monkeyai/session/media-models/set
_monkeyai/session/thinking/set _monkeyai/draft/set
_monkeyai/preferences/model-thinking/set _monkeyai/session/interaction/answer
```

`files:read`：

```text
_monkeyai/workspace/list _monkeyai/workspace/read _monkeyai/workspace/stat _monkeyai/workspace/resolve
_monkeyai/workspace/changes _monkeyai/workspace/diff _monkeyai/workspace/search
_monkeyai/session/workspace _monkeyai/session/files/preview
_monkeyai/workspace/link _monkeyai/files/link
```

`files:write`：

```text
_monkeyai/uploads/create _monkeyai/uploads/status _monkeyai/uploads/complete _monkeyai/uploads/cancel
```

`resources:manage`：

```text
_monkeyai/config/get _monkeyai/config/sync _monkeyai/resources/preferences/set
_monkeyai/resources/get _monkeyai/resources/experts/details _monkeyai/resources/skills/content
_monkeyai/resources/skills/tags _monkeyai/resources/experts/tags _monkeyai/resources/connectors/tags
_monkeyai/resources/image _monkeyai/resources/skills/packages _monkeyai/resources/skills/manifest
_monkeyai/config/models/get _monkeyai/config/models/save _monkeyai/config/models/discover
_monkeyai/config/models/create-many _monkeyai/config/models/test _monkeyai/config/models/delete
_monkeyai/config/models/default _monkeyai/config/mcp/set _monkeyai/config/mcp/test
_monkeyai/config/rules/set _monkeyai/config/workspace/set _monkeyai/config/display/set
_monkeyai/config/experts/set _monkeyai/config/skills/remove _monkeyai/resources/save
_monkeyai/resources/delete _monkeyai/resources/skills/prepare _monkeyai/resources/skills/retry
_monkeyai/resources/skills/create
```

**两个按参数细分的方法**（`remoteScope`）：

```go
// _monkeyai/session/queue、_monkeyai/session/task
//   action == "get" → session:read
//   其他 action      → session:control
```

`ConnectRemote` 的连接级校验（任一不满足即 `denied()`）：

```go
authorization.Allows(access.SessionRead)                     // 连接基线权限
auth.OwnerID   == opts.UserID
auth.MachineID == opts.MachineID
authorization.Issuer() == opts.ServerURL
```

出站写预算（`jsonrpc.QueueWrites`）：

```go
MaxMessages: 256, MaxBytes: 2 << 20, MaxDelay: 5 * time.Second,
Budget: 16 << 20
Failure 原因码：write_failed | outbound_queue_full | write_timeout
```

### 8.1.1 会话数据结构（`store/types.go:SessionInfo` ↔ `sessions.ts:SessionInfo`）

执行设备上每个会话的元信息，两侧字段同名同义（Go JSON tag = TS 字段名）：

```go
type SessionInfo struct {
  ID                          string                     `json:"id"`                          // 会话 ID，^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$
  ProjectID                   string                     `json:"projectId,omitempty"`
  Cwd                         string                     `json:"cwd"`                         // 工作目录绝对路径
  IsDefaultWorkspace          *bool                      `json:"isDefaultWorkspace,omitempty"`
  Title                       *string                    `json:"title,omitempty"`
  TitleSource                 string                     `json:"titleSource,omitempty"`       // prompt | agent | user
  Pinned                      bool                       `json:"pinned,omitempty"`
  ArchivedAt                  string                     `json:"archivedAt,omitempty"`
  Model                       string                     `json:"model,omitempty"`             // 服务端模型资源 ID
  Thinking                    *Thinking                  `json:"thinking"`
  ExpertID                    string                     `json:"expertId,omitempty"`
  ResourceRevision            *int64                     `json:"resourceRevision,omitempty"`
  ResourceIDs                 *[]string                  `json:"resourceIds,omitempty"`
  ResourcePreferences         *ResourcePreferences       `json:"resourcePreferences,omitempty"`
  ResourcePreferencesRevision *int64                     `json:"resourcePreferencesRevision,omitempty"`
  SkillSelectionVersion       *int64                     `json:"skillSelectionVersion,omitempty"`
  SkillSelectionNeedsReview   *bool                      `json:"skillSelectionNeedsReview,omitempty"`
  Mode                        string                     `json:"mode"`                        // auto|default|plan|bypassPermissions
  ConfigurationRevision       uint64                     `json:"configurationRevision,omitempty"`
  Status                      string                     `json:"status"`                      // created|running|idle|interrupted|error
  ExecutionID                 string                     `json:"executionId,omitempty"`       // 条件取消用
  CreatedAt                   string                     `json:"createdAt"`
  UpdatedAt                   string                     `json:"updatedAt"`
  Context                     *Context                   `json:"context,omitempty"`           // {used, window}
  LastError                   string                     `json:"lastError,omitempty"`
  LastErrorInTranscript       *bool                      `json:"lastErrorInTranscript,omitempty"`
  Plan                        *[]PlanItem                `json:"plan,omitempty"`
  Files                       []FileChange               `json:"files"`                       // 改动文件列表
  Parent                      *Parent                    `json:"parent,omitempty"`            // {sessionId, toolCallId}
  Agent                       *Agent                     `json:"agent,omitempty"`             // {type?, name?, description?}
  Tasks                       *[]Task                    `json:"tasks,omitempty"`             // 后台进程/子代理
  Capabilities                *map[string]map[string]any `json:"capabilities,omitempty"`
  Relocations                 []Relocation               `json:"relocations,omitempty"`
  MediaImageModelID           string                     `json:"mediaImageModelId,omitempty"`
  MediaVideoModelID           string                     `json:"mediaVideoModelId,omitempty"`
  Design                      map[string]any             `json:"design,omitempty"`            // 旧字段，读取时迁到 capabilities.design
}
```

`session/list` 实际下发的条目是精简视图（`app/sessions.go`）：

```jsonc
{ "sessionId": "<id>", "cwd": "/abs/path", "title": "..." | null, "updatedAt": "RFC3339",
  "_meta": { "status": "...", "createdAt": "...",
             "projectId"?, "isDefaultWorkspace"?, "titleSource"?, "pinned"?, "archivedAt"?,
             "parent"?, "agent"?, "capabilities"? } }
```

消息与轮次：

```ts
export interface StoredMessage {
  id: string
  queueMessageId?: string
  role: 'user' | 'assistant'
  at: number
  startedAt?: number; endedAt?: number
  parts: MessagePart[]
  files?: SessionFileChange[]
  origin?: { type: 'notification'; tasks?: NotificationTask[] }
         | { type: 'steer'; state: 'received'|'applied'|'deferred'; appliedAt?: number }
}

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; toolCallId: string }
  | { type: 'file'; name: string; uri: string; canvasNodeId?: string; fileRef?: DeviceFileRef }
  | CompactionPart          // { type:'compaction', kind, tokensSaved?, beforeTokens?, afterTokens? }
  | ErrorPart               // { type:'error', reason }
  | ({ type: 'canvas_node' } & CanvasNodeReference)
```

`parts` 的顺序由首次出现的事件决定，工具后续更新只改工具数据、不改变块位置。

### 8.2 会话方法清单（`packages/protocol/src/methods.ts`）

远程会话控制实际用到的 ACP 方法（`_monkeyai/*` 为扩展方法，必须从这张表取名字与校验器）：

| 方法 | 方向 | 说明 |
|---|---|---|
| `initialize` | c→r | 协商能力，返回 `agentCapabilities._meta` |
| `authenticate` | c→r | 远程为空实现 |
| `session/new` | c→r | 建会话，`_meta.operationId` 必填（远程） |
| `session/load` | c→r | 加载已有会话 |
| `session/prompt` | c→r | 发消息 |
| `session/cancel` | c→r | 停止本轮（远程必须带 operationId + executionId/preparationId） |
| `session/set_mode` | c→r | `auto`/`default`/`plan`/`bypassPermissions` |
| `session/close` | c→r | 关闭（保留记录） |
| `session/delete` | c→r | 删除（`_meta.deleteWorkspace`） |
| `session/list` | c→r | 会话列表 |
| `_monkeyai/session/messages` | c→r | 历史分页（远程走 `/read/session`） |
| `_monkeyai/session/outline` | c→r | 用户轮次大纲 |
| `_monkeyai/session/state/get` | c→r | 文件/任务/计划/资源选择大状态 |
| `_monkeyai/session/tool_output` | c→r | 工具完整输出 |
| `_monkeyai/session/files/preview` | c→r | 改动文件预览 |
| `_monkeyai/session/rename` | c→r | 手动命名 |
| `_monkeyai/sessions/delete` | c→r | 批量删除 |
| `_monkeyai/session/compact` | c→r | 手动压缩上下文 |
| `_monkeyai/session/flags` | c→r | 置顶/归档 |
| `_monkeyai/session/task` | c→r | 后台命令或子代理：get / cancel |
| `_monkeyai/session/queue` | c→r | 待发送队列（见下） |
| `_monkeyai/session/resources` | c→r | 资源状态 |
| `_monkeyai/session/resources/set` | c→r | 改资源选择 |
| `_monkeyai/session/model/set` | c→r | 换模型 |
| `_monkeyai/session/media-models/set` | c→r | 换生图/生视频模型 |
| `_monkeyai/session/thinking/set` | c→r | 思考深度 |
| `_monkeyai/session/interaction/answer` | c→r | 回答审批/提问（幂等） |
| `_monkeyai/session/workspace` | c→r | 会话工作目录 + 模型 + 能力负载 |
| `_monkeyai/workspace/*` | c→r | list/read/stat/changes/diff/search/link/resolve/publish |
| `_monkeyai/uploads/*` | c→r | create/status/cancel/complete |
| `_monkeyai/terminal/*` | c→r | get/list/open/close |
| `_monkeyai/drafts`、`_monkeyai/draft/set` | c→r | 草稿 |
| `_monkeyai/operations/get` | c→r | 查操作结果 |
| `_monkeyai/projects/*` | c→r | create/update/remove/move |
| `_monkeyai/config/*`、`_monkeyai/resources/*` | c→r | 配置与资源 |
| `_monkeyai/device/remote/{status,set,power}` | c→r | **仅宿主能力连接**（`capability_only`） |
| `_monkeyai/devices/{list,connect}` | c→r | **仅宿主能力连接** |

Server→Client 通知：`session/update`、`_monkeyai/session/state`、`_monkeyai/session/message`、`_monkeyai/session/history_changed`、`_monkeyai/session/deleted`、`_monkeyai/session/resources/changed`、`_monkeyai/session/request_cancelled`、`_monkeyai/session/tool_progress`、`_monkeyai/session/tool_summary`、`_monkeyai/device/remote/changed`；请求型：`_monkeyai/session/question`、`_monkeyai/session/interaction/request`、`_monkeyai/capability/session`。

### 8.3 `initialize` 的能力协商

客户端请求（远程必须置这些开关，否则大正文只能走 ACP 帧）：

```jsonc
{
  "protocolVersion": 1,
  "clientCapabilities": {
    "_meta": {
      "messageSnapshots": true,
      "interactionReplies": true,
      "historyHTTP": true,
      "queueHTTP": true,
      "historyRefresh": true,
      "configHTTP": true,
      "stateHTTP": true,
      "interactionHTTP": true
    }
  }
}
```

`role: "capability"` 在隧道连接上被拒绝（`capability_role_not_allowed`）。

服务端响应（`app/methods.go:initialize`）：

```jsonc
{
  "protocolVersion": 1,
  "agentCapabilities": {
    "loadSession": true,
    "promptCapabilities": { "image": false, "embeddedContext": true },
    "sessionCapabilities": { "list": {}, "delete": {}, "close": {} },
    "_meta": {
      "capabilities": { /* 能力清单 */ },
      "terminal": { "version": 1, "profile": "xterm6-unicode15-v2",
                    "runtimeInstanceId": "<uuid>", "maxTerminals": 8,
                    "maxAttachmentsPerTerminal": 4, "maxInputBytes": 16384 },
      "resourceWrites": { "version": 1, "maxBytes": 67108864, "kinds": ["rule","skill","expert"] },
      "interactionReads": { "version": 1, "maxBytes": 268435456 },
      "sessionReads": { "version": 1, "maxBytes": 268435456, "queue": true, "refresh": true, "state": 1 },
      "configReads": { "version": 1, "maxBytes": 268435456, "resources": 1 },
      "operations": { /* 支持的 operation 种类 */ },
      "uploads": { /* 上传能力 */ },
      "fileLinks": { /* 文件链接能力 */ },
      "directories": { /* 目录浏览能力 */ }
    }
  },
  "agentInfo": { "name": "monkeyai-runtime", "version": "<ver>" }
}
```

所有 `_meta` 子能力**只在 `access.FromContext(ctx) != nil`（即隧道连接）时出现**，本机连接看不到。

### 8.4 大正文读取：`POST /read/session`

用于绕过 ACP 帧上限读历史、工具输出、队列、状态。

请求：

```http
POST {httpBase}read/session
Authorization: Bearer <ticket>
Content-Type: application/json
X-MonkeyAI-Access: <signed assertion>

{ "method": "_monkeyai/session/messages",
  "params": { "sessionId": "...", "limit": 100, "cursor": "...", "direction": "backward",
              "_meta": { "requestId": "<uuid>" } } }
```

约束（`app/read_http.go:readHTTP`）：
- 只能 `POST`，`RawQuery` 必须为空；
- 读请求超时 15 秒（`SetReadDeadline`）；
- `access.FromContext(r.Context()) == auth`、`Allows(scope)`、issuer/owner/machine 全匹配，任一不满足即 403 `permission_denied`；
- `method` 必须在该通道的 readers 白名单内；
- 响应为 JSON-RPC 单条结果或 `{"error": {...}}`；
- `_meta.requestId` 只用于两端日志串联。

上限对齐（三处必须一致）：

| 常量 | 值 | 位置 |
|---|---|---|
| `readMaxBytes` | 256 MiB | `app/read_http.go` |
| `RUNTIME_READ_MAX_BYTES` | 256 MiB | `apps/web/src/services/host/runtime-read.ts` |
| `resourceWriteMaxBytes` | 64 MiB | `app/resource_writes.go` |
| `maxFileBytes`（单文件下载） | 200 MiB | `httpserver/files.go` |
| 客户端读超时 `READ_TIMEOUT_MS` | 120 s | `runtime-read.ts` |

客户端侧（`apps/web/src/services/acp/session-reads.ts`）会对结果做形状校验（`sessionId`、`eventSeq`、`state.files/tasks/plan/resourceIds/resourcePreferences` 等），并通过 `RUNTIME_READ_MAX_BYTES` 限制。

### 8.5 会话队列（`_monkeyai/session/queue`）

```ts
export interface QueuedAttachment {
  name: string; path: string; isImage: boolean
  canvasNodeId?: string; fileRef?: DeviceFileRef
}
export interface QueuedMessage {
  id: string; text: string; attachments: QueuedAttachment[]
  canvasNodes?: CanvasNodeReference[]
  steer?: { state: 'pending' | 'unconfirmed'; order: number }
}
export interface SessionQueue { paused: boolean; messages: QueuedMessage[]; dispatchingId?: string }
export interface SessionQueueSnapshot extends SessionQueue {
  submittingId?: string; preparationId?: string; preparing?: boolean
  submittingMessageId?: string; editingIds?: string[]
}
export interface SessionQueueResponse { sessionId: string; queue: SessionQueueSnapshot; eventSeq: number }
export interface SessionQueueReceipt { sessionId: string; eventSeq: number; queueChanged: true }

export type SessionQueueRequest = { sessionId: string; _meta?: { operationId?: string } } & (
  | { action: 'get' } | { action: 'resume' }
  | { action: 'add'; id: string; text: string; attachments?: (...)[];
      canvasNodes?: CanvasNodeReference[]; sendIfIdle?: boolean }
  | { action: 'beginEdit' | 'endEdit'; id: string; editId: string }
  | { action: 'update'; id: string; text: string; keepAttachments?: string[];
      attachments?: (...); editId?: string }
  | { action: 'move'; id: string; beforeId: string | null }
  | { action: 'remove' | 'sendNow'; id: string }
)
```

远程（协商 `queueHTTP` 后）ACP 只回**修订**（`SessionQueueReceipt`），完整队列走 `/read/session`。

### 8.6 取消（远程强制幂等）

`session/cancel` 在远程与非对称：

```jsonc
// 远程必须
{ "sessionId": "...",
  "_meta": { "operationId": "<uuid>",
             "executionId": "<uuid>" }        // 或 preparationId，二选一
}
```

错误码：`missing_operationId`、`missing_execution_id`、`invalid_cancel_target`。

### 8.7 审批与提问（交互）

```ts
export const INTERACTION_ANSWER_MAX_BYTES = 64 * 1024

export interface InteractionReference {
  sessionId: string
  requestId: string
  interactionVersion: string   // UUID
  deliveryId: string           // UUID
  kind: 'permission' | 'question'
}
export interface InteractionBody extends InteractionReference { params: Record<string, unknown> }
```

回答方法（幂等，`answerId` 与 `_meta.operationId` 相同）：

```jsonc
{ "method": "_monkeyai/session/interaction/answer",
  "params": { "sessionId": "...", "requestId": "...", "interactionVersion": "<uuid>",
              "answerId": "<uuid>", "response": { /* ... */ },
              "_meta": { "operationId": "<uuid>" } } }
```

落选回答返回 `already_resolved`。审批正文也可经 `POST /read/interaction` 读取（`session:control`）。

### 8.8 文件

#### 8.8.1 文件授权（filegrant）

```go
const (
  Type            = "monkeyai.file-grant.v1"
  Prefix          = "fg1"
  MaxTTL          = 5 * time.Minute
  MaxClockSkew    = 5 * time.Second
  MaxTokenBytes   = 12 * 1024
  MaxPayloadBytes = 8 * 1024
  Resource        = "resource"
  Download        = "download"
)

type Claims struct {
  Type      string           `json:"type"`
  Version   uint64           `json:"version"`        // 1
  KeyID     string           `json:"key_id"`         // base64url(sha256(pub))
  Auth      access.Authority `json:"authorization"`
  SessionID string           `json:"session_id"`
  Path      string           `json:"path"`
  Purpose   string           `json:"purpose"`        // "resource" | "download"
  IssuedAt  uint64           `json:"issued_at"`      // 毫秒
  ExpiresAt uint64           `json:"expires_at"`     // 毫秒，≤ IssuedAt + 5min
}

type Link struct {      // 签发结果（ACP 返回给客户端）
  FileRef   device.FileRef `json:"fileRef"`
  URL       string         `json:"url"`
  ExpiresAt string         `json:"expires_at"`
  ExpiresIn uint64         `json:"expires_in"`
}
```

Token 格式：`fg1.<base64url(payload)>.<base64url(sig)>`，签名输入 `Type + "\n" + payload`。

取文件：`GET {httpBase}files/{grant}/{path}`（`files:read`）。响应安全头固定：

```text
Cache-Control: no-store
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'
```

HTML/SVG/JS 与 `application/octet-stream`、`download` 用途一律 `Content-Disposition: attachment`，活动内容重写为 `application/octet-stream`。

失败：`403 invalid_file_grant`、`410 file_grant_expired`、`413 file_too_large`、`416 invalid_range`。

#### 8.8.2 上传

```ts
// packages/protocol/src/uploads.ts 的核心类型（远程上传必须三步式）
uploadCreate  : { sessionId, uploadId, name, size, sha256 }
uploadStatus  : { sessionId, uploadId }
uploadCancel  : { sessionId, uploadId }
uploadComplete: { sessionId, uploadId, _meta: { operationId } }
```

HTTP 数据面：`/uploads/*`（`POST`/`PUT`/`HEAD`/`DELETE`，`files:write`）。

远程 `session/prompt` 里如果带 `type: "resource_link"` 且 URI 以 `file:` 开头，会被拒绝：`remote_upload_required`。

### 8.9 终端

```ts
export const TERMINAL_VERSION = 1
export const TERMINAL_PROFILE = 'xterm6-unicode15-v2'
export const TERMINAL_SCROLLBACK = 2000
export const TERMINAL_PATH = '/terminal'
export const TERMINAL_SUBPROTOCOL = 'monkeyai.terminal.v1'
export const TERMINAL_INPUT_BYTES = 16 * 1024
export const TERMINAL_FRAME_BYTES = 32 * 1024
export const TERMINAL_INPUT_QUEUE_BYTES = 64 * 1024
export const TERMINAL_MAX_COLS = 500
export const TERMINAL_MAX_ROWS = 300

export interface TerminalCapabilities {
  version: 1; profile: typeof TERMINAL_PROFILE
  runtimeInstanceId: string; maxTerminals: number
  maxAttachmentsPerTerminal: number; maxInputBytes: number
}
export interface TerminalIdentity { sessionId: string; runtimeInstanceId: string; terminalId: string }
export interface TerminalSize { cols: number; rows: number }
export interface TerminalOpen extends TerminalIdentity, TerminalSize { expectedRevision: number }
export type TerminalPhase = 'empty' | 'starting' | 'running' | 'closing' | 'exited' | 'closed' | 'failed'

export interface TerminalState extends TerminalSize {
  runtimeInstanceId: string; sessionId: string; slotRevision: number
  state: TerminalPhase; deleting: boolean
  terminalId?: string; title?: string; cwd?: string; shell?: string
  initialSize: TerminalSize; createdAt?: string; exitCode?: number
  firstSeq: number; lastSeq: number; lastError?: string
  controlGeneration: number; controller?: TerminalController
  controlPending?: boolean; outputTruncated?: boolean
}
export interface TerminalController { attachmentId: string; name: string }
export interface TerminalList { runtimeInstanceId: string; activeCount: number; maxTerminals: number; items: TerminalState[] }
export interface TerminalAttach extends TerminalIdentity {
  type: 'attach'; viewId: string; viewGeneration: number
  afterSeq: number; mode: 'observe' | 'control-if-free'
}

export type TerminalClientFrame = TerminalAttach
  | { type: 'ack'; seq: number }
  | { type: 'input'; inputSeq: number; controlGeneration: number; data: string }
  | ({ type: 'resize'; controlGeneration: number } & TerminalSize)
  | { type: 'claim'; expectedControlGeneration: number }
  | { type: 'release'; controlGeneration: number }
  | { type: 'heartbeat'; nonce: string }

export type TerminalServerFrame =
  | ({ type: 'attached'; attachmentId: string; viewId: string; viewGeneration: number; replayTo: number } & TerminalState)
  | { type: 'output'; seq: number; data: string }
  | ({ type: 'size'; seq: number } & TerminalSize)
  | { type: 'exit'; seq: number; exitCode?: number; reason?: string; outputTruncated?: boolean }
  | { type: 'replay_end'; seq: number }
  | { type: 'input_ack'; inputSeq: number; writtenBytes: number }
  | { type: 'control'; controlGeneration: number; controller?: TerminalController | null; pending: boolean }
  | { type: 'heartbeat'; nonce: string }
  | { type: 'error'; code: string; requestType: string; reason?: string;
      resource?: string; inputSeq?: number; writtenBytes?: number; outcomeUnknown?: boolean }
```

连接：`wss://{httpBase}terminal`，子协议 `["monkeyai.terminal.v1", "monkeyai.token.<ticket>"]`，满额重连加 `?reattach=1`。
ACP 侧生命周期方法：`_monkeyai/terminal/{get,list,open,close}`（`session:control`）。
要求 feature `terminal_ws: true`；否则 `initialize._meta.terminal` 不出现，`/terminal` 返回 404。

### 8.10 远程与非远程的行为差异（汇总）

同一套 ACP 方法，在隧道连接上（`access.FromContext(ctx) != nil`）有额外强制约束。移动端只走隧道，**下面每一条都必须遵守**：

| 差异 | 本机 | 远程（隧道） | 违反时错误码 |
|---|---|---|---|
| 建会话 | `session/new` 可省 `_meta.operationId` | 建议带（不带则退化为非幂等路径 `NewSession`，重试会产生重复会话） | — |
| 取消 | `session/cancel` 只给 sessionId | 必须带 `operationId` + `executionId` 或 `preparationId` | `missing_operationId` / `missing_execution_id` / `invalid_cancel_target` |
| 配置写入 | `_meta.expectedRevision` 可省 | **必须**提供（换模型、思考、资源、媒体模型、set_mode） | `configuration_version_required` |
| `session/prompt` 附件 | 可以给 `file:` URI 资源链接 | 拒绝，必须先上传 | `remote_upload_required` |
| `initialize._meta.role` | 可 `capability` | 拒绝 | `capability_role_not_allowed` |
| `initialize._meta` 子能力 | 不出现 | 出现（terminal / sessionReads / configReads / interactionReads / resourceWrites / operations / uploads / fileLinks / directories） | — |
| 大正文读取 | 直接 ACP | 走 `POST /read/session` | `session_reads_unavailable` 等 |
| 队列 `get` | 直接 ACP | 走 `POST /read/session`（ACP 只回 `SessionQueueReceipt`） | — |
| 草稿文件 URI | 原生路径 | 从验证过的文件身份派生 | — |
| 能力登记 | 允许 `role: capability` | 不允许 | — |
| `_monkeyai/device/*`、`_monkeyai/devices/*` | 能力连接可用 | 隧道上一律拒绝 | `capability_only` |

配置写入的版本条件（`app/configuration_revision.go`）：`expectedRevision` 必须是 `0..2^53-1` 的安全整数；不匹配返回 `configuration_conflict`。客户端应在收到 `_monkeyai/session/state` 或 `session/update` 后更新本地 revision，**不要自动重放**。

`publish` 或 `attach` 通道上并发写还有出站预算限制：单连接队列 256 条 / 2 MiB / 5 秒延迟，全局写预算 16 MiB；超限时连接被以 `outbound_queue_full` 或 `write_timeout` 关闭。所以移动端不要在一次 prompt 里塞巨量附件，走上传通道。

---

## 9. 桌面端 IPC / 宿主桥接口（移动端不需要，但要看懂边界）

`packages/host-bridge/src/index.ts`：

```ts
getRuntimeEndpoint(rejectedToken?: string): Promise<RuntimeEndpoint | null>

remoteAccess: {
  status(refresh?: boolean): Promise<RemoteServiceStatus>
  setEnabled(enabled: boolean): Promise<RemoteServiceStatus>
  onChanged(listener: () => void): () => void
}

devices: {
  list(): Promise<DeviceDirectory>
  open(machineId: string, options?: { newWindow?: boolean }): Promise<void>
  local(): Promise<void>
  close(): Promise<void>
  target(): Promise<DeviceTarget | null>
  onActivated(listener: () => void): () => void
}

applicationSettings: { open(section: string): Promise<void>; closed(): Promise<void>; onOpen(...): () => void }
```

Electron 通道名：`runtime:endpoint`、`devices:{list,open,local,close,target,activated}`、`device:remote:{status,set,changed}`、`settings:{open,closed}`。

runtime ACP 方法（只给宿主能力连接）：

```jsonc
{ "method": "_monkeyai/device/remote/status", "params": { "refresh": false } }
{ "method": "_monkeyai/device/remote/set",    "params": { "enabled": true } }
{ "method": "_monkeyai/device/remote/power",  "params": { "state": "suspend" | "resume" } }
{ "method": "_monkeyai/devices/list",         "params": {} }
{ "method": "_monkeyai/devices/connect",      "params": { "serverId": "...", "machineId": "...", "connectionId": "..." } }
```

四个都是 `capability_only`：非能力连接调用返回 `InvalidRequest("capability_only")`。

---

## 10. 错误码索引

### 10.1 TS 共享错误码（`packages/protocol/src/errors.ts`，与本链路相关）

```text
invalid_device_target
invalid_device_file_ref
invalid_device_ticket
device_offline
device_target_changed
device_storage_unavailable
remote_access_unsupported
remote_access_unavailable
remote_host_unsupported
invalid_tunnel_message
remote_upload_required
remote_request_too_large
file_grant_expired
file_access_denied
file_unavailable
file_read_failed
session_reads_unavailable / session_read_failed / session_read_too_large / session_read_busy
config_reads_unavailable / config_read_failed / config_read_too_large / config_read_busy
interaction_reads_unavailable / interaction_read_failed / interaction_answer_too_large
uploads_unavailable / upload_busy / upload_too_large / upload_offset_mismatch / upload_transfer_failed
operations_unavailable / operations_busy / unsupported_operation / operation_pending
already_resolved / interaction_not_found
missing_execution_id / invalid_cancel_target / cancel_execution_unsupported
configuration_conflict / configuration_version_required
login_cancelled / login_timeout / account_signed_out / credentials_unreadable
acp_timeout
```

### 10.2 Go 错误值

```go
// internal/device
ErrInvalidTarget = "invalid_device_target"
ErrInvalidFile   = "invalid_device_file_ref"

// internal/remote
ErrState         = "device_state_unavailable"
ErrIdentity      = "device_identity_mismatch"
ErrCredentials   = "device_identity_required"
ErrStateChanged  = "device_state_changed"
ErrDisabled      = "device_access_disabled"
ErrRevokePending = "device_revocation_pending"
ErrUnsupported   = "remote_access_unsupported"

// internal/access
ErrMessage       = "invalid_access_message"
ErrSignature     = "invalid_access_signature"
ErrIdentity      = "access_identity_mismatch"
ErrLease         = "access_lease_expired"
ErrReplay        = "access_lease_replayed"
ErrRevoked       = "access_revoked"
ErrFreshRequired = "authorization_state_unavailable"
ErrLimit         = "access_limit_reached"
ErrPermission    = "permission_denied"
ErrClock         = "clock_sync_unavailable"

// internal/controlplane
ErrDeviceDirectory = "invalid_device_directory"
ErrDeviceTicket    = "invalid_device_ticket"
ErrDeviceOffline   = "device_offline"
ErrRuntimeMetadata = "invalid_runtime_metadata"
ErrRuntimeUpgrade  = "upgrade_required"

// internal/filegrant
ErrInvalid = "invalid_file_grant"
ErrExpired = "file_grant_expired"
ErrScope   = "file_grant_scope_mismatch"

// internal/tunnel
ErrMessage = "invalid_tunnel_message"
ErrClosed  = "tunnel_closed"
```

`deviceAPIError` 会把服务端的这些 code 原样透给上层：`device_offline`、`device_revoked`、`permission_denied`、`upgrade_required`、`authorization_state_unavailable`、`connection_expired`、`device_connection_limit`；其余统一 `remote_access_unavailable`。

---

## 11. 完整时序：从登录到在远端跑一轮对话

```
[一次安装]
① 用户登录
   runtime login（PKCE）→ credentials.enc.json
   GET /api/v1/me → AuthUser
② 设备身份
   OpenState()：无 device.enc.json 则生成 Ed25519 seed 并落盘
   bind_identity 握手 → 服务端把授权族绑定到 (owner, machine_id)
③ 本机开关打开（用户显式操作）
   SetEnabled(true) → device.enc.json enabled=true, generation++
   publish 握手（restore_revoked 视情况）→ ready{lease_epoch, grant_version, public_addresses}
   OnControlReady → 落盘 registration/grant 版本，消费 restore 意图
   打开数据通道：attach 握手（同 boot_id + epoch）→ GET /_control/status 等到 data_online
   access.Manager 就绪，控制事件流 ready

[控制端连接]
④ 列设备（可在任意设备上做）
   GET /api/v1/endpoints?capability=execute → 选中 machine_id
⑤ 取票
   POST /api/v1/endpoints/{machine_id}/connections → DeviceTicket
   → RuntimeEndpoint{httpBase, token, target, connectionId}
⑥ 连 ACP
   wss://{httpBase}acp  subprotocols=["monkeyai.v1","monkeyai.token.<ticket>"]
   initialize{clientCapabilities._meta 全开} → agentCapabilities._meta
⑦ 干活
   session/list → session/load → session/prompt
   历史/大正文 → POST {httpBase}read/session（每次重新取票）
   审批 → _monkeyai/session/interaction/answer
   终端 → _monkeyai/terminal/open + wss://{httpBase}terminal
   文件 → _monkeyai/workspace/link → GET {httpBase}files/{grant}/{path}
⑧ 维持
   票据到期前 min(60s, remaining/5) 续期（connection_id 不变）
   每 20s runtime 侧续租；中转 15s 心跳，45s 失联判离线
   撤销 → 控制事件流 revocation → 立即断开，无宽限
```

---

## 12. 迁移到移动端（RN）时的落点

### 12.1 必须自建的三块

| 模块 | 参考实现 | 说明 |
|---|---|---|
| 凭据存储 | `identity/credentials.go` + `identity.go` | AES-256-GCM 信封；key 存 iOS Keychain / Android Keystore / HarmonyOS HUKS，**不放 AsyncStorage** |
| 设备密钥 | `remote/state.go` | Ed25519 seed 32 字节；同样进系统密钥库；`device.enc.json` 只是密文 |
| 票据管理 | `device-connections.ts` | 按设备串行 + 单调计时提前续期；每次请求重新取票 |

### 12.2 可直接复用（无需改动）

- OAuth 参数、scope 清单、发现解析规则；
- 握手消息与证明签名编码（用 `packages/contract/vectors/device-proof.json` 做跨语言测试）；
- ACP over WS 的 URL/子协议约定、1 MiB 帧预算；
- `_monkeyai/*` 方法白名单与 scope 映射；
- 终端 / 文件 / 上传 / 交互的协议帧。

### 12.3 明确不需要移植的

- Electron 分区、窗口、`DeviceWorkbenches`（移动端用页面栈代替）；
- `remoteHostChannels` 白名单（移动端没有"远程页面拿到宿主权限"这个问题，但仍应禁止远程页面触发本机账号/更新操作）；
- `runtime-cli` 子进程协议（移动端没有 Go sidecar，得自己实现等价流程）；
- `relayfixture`（测试替身，只用于本地联调）。

### 12.4 风险点

1. **`scopes_supported` 交集**：服务端未声明新 scope 时不要硬塞，否则授权页报错。移动端如果要用独立 client（如 `monkeyai-mobile`），需要服务端先配置该 client 与 scope。
2. **`X-MonkeyAI-Access` 不可外泄**：这是隧道内部头，客户端永远不该构造它。
3. **`filesOrigin` 只用于校验**：实际读文件一律走 `httpBase` 的 `files/` 路径。
4. **票据宽度 900 秒**：移动端切前后台要重新确认票据与目标状态（参考 `Mobile 回到前台后重新确认凭据和目标状态`）。
5. **`machine_id` 稳定但 `boot_id` 每次变**：不要让 `boot_id` 进入任何持久化键。
6. **`restore_revoked` 不能持久化**：只在用户本次显式开启时携带一次。

---

## 13. 参考文件清单（按阅读顺序）

| # | 文件 | 为什么读 |
|---|---|---|
| 1 | `docs/REMOTE-RUNTIME-BACKEND.md` | 服务端契约全文，字段与规则的唯一权威 |
| 2 | `docs/ARCHITECTURE.md` §0–1 | 六条不变量、多设备职责表 |
| 3 | `docs/DEVICE-RUNTIME-DEFINITIONS.md` | 对象定义、标识作用域、生命周期 |
| 4 | `apps/runtime/internal/identity/{login,oauth,identity,credentials}.go` | 登录与凭据 |
| 5 | `apps/runtime/internal/tunnel/{protocol,proof,connection,streams}.go` | 握手与证明 |
| 6 | `apps/runtime/internal/remote/{state,binding,endpoint,service,service_run,control}.go` | 设备注册与发布生命周期 |
| 7 | `apps/runtime/internal/access/{protocol,signature,leases,exchange,context}.go` | 每次请求的授权闸门 |
| 8 | `apps/runtime/internal/controlplane/{runtime,devices,api}.go` | 服务端客户端与强校验 |
| 9 | `apps/runtime/internal/httpserver/{remote,remote_files,remote_capabilities,features}.go` | 隧道内路由与 scope |
| 10 | `apps/runtime/internal/app/{remote,read_http,terminal,devices,methods}.go` | ACP 白名单与能力协商 |
| 11 | `packages/protocol/src/{devices,device-directory,device-tunnel,runtime-endpoint,remote-service}.ts` | TS 侧对应契约 |
| 12 | `packages/protocol/src/{methods,sessions,terminal,interactions,uploads,errors}.ts` | 会话控制契约 |
| 13 | `apps/desktop/src/main/{runtime,device-connections,device-windows,device-directory,device-session,accounts,credentials,runtime-cli}.ts` | 宿主侧实现 |
| 14 | `apps/web/src/services/acp/{index,session-reads}.ts`、`services/host/runtime-fetch.ts` | 客户端连接与取票 |
| 15 | `packages/contract/vectors/{device-proof,access}.json` | 跨语言签名测试向量 |

---

## 14. 与当前项目的差距（`monkeyai-app`）

| 现状 | 差距 |
|---|---|
| 只有 `App.tsx` 一个本地回声聊天页，无网络层 | 需要 OAuth + 凭据存储 + 票据管理三件基础设施 |
| 无状态管理、无路由 | 需要会话列表/会话详情/设备选择/终端等页面骨架 |
| `package.json` 里没有 keychain、ws、uuid 相关依赖 | 需补：安全存储、WebSocket、Ed25519（`@noble/ed25519` 或等价）、base64url |
| 鸿蒙端 RNOH 的 WebSocket 能力未验证 | 移动端 ACP 强依赖 WS，建议尽早做最小连通性验证 |
| 无跨语言签名向量测试 | 建议直接拷 `device-proof.json` 做单测，避免自研编码偏差 |

建议第一步（约半天）：只做「登录 + 设备列表」——拿到 token 后调 `GET /api/v1/endpoints` 并在页面上列出设备。这一步就能验证 OAuth scope、发现文档、网络与 TLS 三件事，且不需要碰 Ed25519 与隧道。
