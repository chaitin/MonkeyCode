# 移动端扫码配对设计

- 日期：2026-11-03
- 状态：待评审
- 涉及仓库：`monkeyai-mobile-integration`（桌面 / App）、`mcai-gh/monkeyai/backend`（服务端）

## 1. 目标

手机 App 的主登录路径改为**扫码配对**：扫描桌面端显示的二维码、读出屏幕上的配对码交给桌面端输入，随后直接向服务端换取自己的登录凭据。浏览器 / 内嵌 webview 的 OAuth 登录**同时保留**，两种方式在添加账号的地方并列，扫码用强调色优先引导。

配对成功后 App 得到的是**账号级登录态**，与现有浏览器登录同构：`client_id=monkeyai-mobile`、同样的 5 个 scope、可刷新。配对记录一次性使用，不形成长期设备绑定，不新增"已配对设备"管理界面。

### 非目标

- 不删除浏览器 / 内嵌 webview 登录：它仍是完整可用的备用路径，扫码失败、无相机权限、企业策略禁用相机时都靠它。
- 不改变下游取票、ACP、会话、上传、终端的任何协议。
- 配对路径本身不打开 webview。
- 不做长期设备绑定、设备撤销列表。

## 2. 现状约束（2026-11-02 基线）

| 事实 | 位置 |
|---|---|
| 移动端 client 已登记，回调 `monkeyai-mobile://oauth/callback` | `backend/internal/identity/service.go:42` |
| `/oauth/token` 的 `device_code` 分支硬编码 `monkeyai-runtime` + Ed25519 公钥 | `backend/internal/identity/device.go:375` |
| 改密会撤销该账号已批准未兑换的设备授权 | `backend/internal/identity/profile.go:138`、`profile.sql:11` |
| 改密会撤销该账号全部 OAuth grant 与 token | `profile.sql:64` |
| 授权码兑换前先锁 `users` 行，防与改密竞态 | `backend/internal/identity/grant.go:30` |
| 迁移最新版本 `000036` | `backend/migrations/` |
| 桌面 runtime 已有 `capability_only` 的宿主方法族 | `apps/runtime/internal/app/devices.go` |
| App 已有 PKCE、凭据存储、`/me`、票据与 ACP 全链路 | `mobile/src/auth/session.ts`、`mobile/src/api/tickets.ts` |

由此确定两条硬性做法：

1. **不复用 RFC 8628 的 `device_code` 分支**，新增独立 grant type。现有分支的输入语义是"给 runtime 登记执行设备"，混入移动端登录会让公钥、machine_id、scope 三处语义都失准。
2. **配对表必须纳入改密撤销链**，与 `RevokeProfileDeviceApprovals` 同一事务。

## 3. 协议

### 3.1 参与方

| 角色 | 身份 | 能做什么 |
|---|---|---|
| PC | 已登录，Bearer 在 runtime 内 | 创建配对、观察状态、提交配对码 |
| App | 未登录 | 用二维码 secret 加入、轮询换 token |
| 服务端 | 唯一签发方 | 校验三方凭据、签发 token |

**PC 的 token 不出 runtime**，因此配对不能由 PC 转发 token，只能由服务端签发。这是本设计的根因。

### 3.2 五步流程

```
PC（Bearer 在 runtime）            服务端                        App（未登录）
  │ ① POST /oauth/pairing ─────────►│ 建记录，返回 secret + qr_payload
  │ 显示二维码                                                  │
  │                                │ ◄── ② POST /{id}/join ──────│ 扫到 secret + PKCE
  │                                │ ──► {user_code, device_code}
  │                                │                             │ 显示 user_code
  │ ③ GET /{id} 轮询 ──────────────►│ ──► {status: joined, device}
  │ 显示设备名 + 输入框，用户输入码                                 │
  │ ④ POST /{id}/approve ─────────►│ 校验码 → status=approved
  │                                │ ◄── ⑤ POST /oauth/token ────│ device_code + verifier
  │                                │ ──► access + refresh token
```

### 3.3 端点

#### `POST /oauth/pairing`

- 鉴权：Bearer，需 `device:manage`。
- 请求体：空。
- 响应 200（`Cache-Control: no-store`）：

```json
{
  "pairing_id": "<uuid>",
  "secret": "<base64url 32B>",
  "qr_payload": "monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fexample.com&id=<uuid>&secret=<b64url>",
  "expires_in": 60
}
```

- 二维码有效期 60 秒，`expires_at = created_at + 60s`。
- `secret` 只在此响应出现一次；库中存 SHA-256。
- **scheme 必须与 App 已注册的自定义 scheme 一致**（三端都是 `monkeyai-mobile`），这样系统相机扫码后能直接唤起 App，而不是只显示一段字符串。host 用 `pair`、path 用 `/scan`，与 OAuth 回调的 `oauth/callback` 互不干扰。
- `server` 取服务端 `public_url`，不由调用方传入。

#### `POST /oauth/pairing/{pairingID}/join`

- 鉴权：无。
- 请求体（JSON，`DisallowUnknownFields`，上限 16 KiB）：

```json
{
  "secret": "<base64url>",
  "code_challenge": "<base64url S256>",
  "code_challenge_method": "S256",
  "machine_id": "<uuid>",
  "display_name": "HUAWEI Mate 60",
  "platform": "android",
  "os_version": "14",
  "arch": "arm64-v8a"
}
```

- 校验：secret 与记录匹配、`pending` 状态、未过期、`code_challenge` 为 43–128 字符 base64url、`platform ∈ {android, ios, harmonyos}`、文本字段 1–128 码点且无控制符。
- `platform` 取值与 App 现有上报口径一致（`mobile/src/lib/client-info.ts` 的 `MobilePlatform`），服务端只做枚举校验，不做平台差异分支。
- 响应 200：

```json
{ "user_code": "ABCD-EFGH", "device_code": "<base64url 32B>", "expires_in": 60, "interval": 5 }
```

- `user_code` 由服务端生成：8 位，字母表 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，展示时 4-4 分组。
- `device_code` 只存摘要。
- **join 成功后把 `expires_at` 延长到 `now + 60s`，硬上限 `created_at + 180s`**。二维码本身只有 60 秒可扫，输入配对码另有 60 秒，避免扫得晚就没时间输码。硬上限保证记录整体不会长期悬挂。
- 重复 join 返回 409 `pairing_already_joined`。
- 失败统一 404 `pairing_not_found`，不区分"不存在"与"secret 错"。

#### `GET /oauth/pairing/{pairing_id}`

- 鉴权：Bearer，需 `user_id == 创建者`，否则 404。
- 响应 200：

```json
{
  "pairing_id": "<uuid>",
  "status": "joined",
  "expires_at": "2026-11-03T10:05:00Z",
  "device": { "display_name": "HUAWEI Mate 60", "platform": "android", "os_version": "14" }
}
```

- `status ∈ {pending, joined, approved, consumed, denied, expired}`。
- 不返回 secret、device_code、user_code。

#### `POST /oauth/pairing/{pairing_id}/approve`

- 鉴权：Bearer，需 `user_id == 创建者`。
- 请求体：`{ "user_code": "ABCD-EFGH" }`。
- 校验链：
  1. 记录存在、未过期、状态为 `joined`。
  2. `user_code` 规范化（去空格与 `-`、转大写）后比对 HMAC。
  3. 不匹配则 `failed_attempts += 1`，返回 400 `invalid_user_code`；达到 5 次置 `denied` 并返回 429 `too_many_attempts`。
  4. 成功置 `approved`，写审计 `pairing.approved`。
- 不校验浏览器 cookie：PC 走 Bearer，且改密会撤销该 grant，批准会自然失败（见 3.5）。

#### `POST /oauth/token`（扩展）

- 新增 `grant_type=urn:monkeyai:params:oauth:grant-type:pairing_code`，仅接受 `client_id=monkeyai-mobile`。
- 参数：`device_code`、`code_verifier`。
- 状态映射：

| 状态 | 返回 |
|---|---|
| `pending` / `joined` | 400 `authorization_pending` |
| `approved` | 校验 PKCE，签发 token，置 `consumed` |
| `denied` | 400 `access_denied` |
| `expired` | 400 `expired_token` |
| `consumed` | 400 `invalid_grant` |

- 轮询节流沿用现有 `interval_ms` / `next_poll_at` 机制，过快返回 400 `slow_down`。
- 兑换前先 `LockProfileCredentials`（对齐 `grant.go:30`），用户非 `active` 则 `invalid_grant`。
- 签发结果与浏览器登录同形：`access_token`、`refresh_token`、`grant_id`、`scope`（`device:connect files:read files:write session:control session:read`）、`expires_in=3600`。

### 3.4 数据模型

新增迁移 `000037_oauth_pairing.up.sql`：

```sql
CREATE TABLE IF NOT EXISTS oauth_pairing_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_user_id uuid NOT NULL REFERENCES users(id),
    secret_hash text NOT NULL,
    device_code_hash text,
    user_code_hash text,
    code_challenge text,
    code_challenge_method text CHECK (code_challenge_method IN ('S256')),
    machine_id uuid,
    display_name text CHECK (display_name IS NULL OR octet_length(display_name) BETWEEN 1 AND 128),
    platform text CHECK (platform IS NULL OR platform IN ('android','ios','harmonyos')),
    os_version text CHECK (os_version IS NULL OR octet_length(os_version) BETWEEN 1 AND 64),
    arch text CHECK (arch IS NULL OR octet_length(arch) BETWEEN 1 AND 32),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','joined','approved','consumed','denied','expired')),
    failed_attempts int NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    interval_ms bigint NOT NULL DEFAULT 5000 CHECK (interval_ms >= 5000),
    next_poll_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (expires_at > created_at),
    CHECK (status NOT IN ('joined','approved','consumed')
        OR (device_code_hash IS NOT NULL AND user_code_hash IS NOT NULL
            AND code_challenge IS NOT NULL AND machine_id IS NOT NULL
            AND display_name IS NOT NULL AND platform IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS oauth_pairing_requests_expiry ON oauth_pairing_requests(expires_at);
```

- `secret_hash`、`user_code_hash` 用 HMAC-SHA256（密钥复用现有 device key，用途前缀 `monkeyai:pairing:` 区分）。
- `device_code_hash` 用普通 SHA-256（与现有 `tokenHash` 一致）。

### 3.5 安全约束

| 约束 | 防的是 |
|---|---|
| secret 只存摘要、只返回一次 | 数据库泄露后伪造二维码 |
| PKCE S256，challenge 在 join 时绑定 | 轮询响应被截获后直接换 token |
| 配对码 5 次作废 | 暴力猜 8 位码 |
| approve 校验创建者 | 其他账号批准你的配对 |
| join 只接受一次 | 一个二维码被多台手机使用 |
| 失败统一 404 | 探测 pairing 是否存在 |
| 匿名端点按 IP 限流 60/分钟 | 批量试探 |
| 兑换前锁 `users` 行 | 与改密竞态后签出本应撤销的 token |
| 改密时同事务置 `denied` | 改密后旧配对仍能登录 |

改密撤销的具体改动（`profile.sql` 新增一条，`profile.go` 调用）：

```sql
-- name: RevokeProfilePairingRequests :exec
UPDATE oauth_pairing_requests SET status='denied'
WHERE creator_user_id=$1 AND status IN ('pending','joined','approved');
```

加锁顺序与现有设备授权保持一致：先锁 pairing 行，再锁 `users` 行。

## 4. 三端改动

### 4.1 服务端（`mcai-gh/monkeyai/backend`）

| 文件 | 改动 |
|---|---|
| `migrations/000037_oauth_pairing.{up,down}.sql` | 新表 |
| `internal/identity/pairing.sql` + `sqlc` 生成 | 查询 |
| `internal/identity/pairing.go` | 四个 handler + `ExchangePairingCode` |
| `internal/identity/oauth.go` | 注册路由；`token` 增加 grant type 分支；`OAuthMetadata` 增加 `grant_types_supported` |
| `internal/identity/profile.sql` / `profile.go` | 改密撤销配对 |
| `api/agent.yaml` / `api/README.md` | 契约 |
| `internal/app/app.go` | 如需新的限流参数 |

生成顺序：`make generate` → `make check`。

### 4.2 桌面端

```
apps/runtime/internal/controlplane/pairing.go   三个客户端方法
apps/runtime/internal/app/pairing.go            四个 capability_only 方法
apps/desktop/src/main/pairing.ts                四个 IPC 通道
packages/host-bridge/src/index.ts               pairing 命名空间与类型
apps/desktop/src/preload/                      转发
apps/web/src/features/settings/sections.ts      新增 pairing 分区
apps/web/src/pages/settings/PairingSection.tsx  状态机与二维码
apps/web/package.json                           qrcode-generator
```

- runtime 方法：`_monkeyai/pairing/{create,status,approve,cancel}`，全部 `clients.IsCapability(conn)` 校验。
- `qrPayload` 中的 `server` 由 runtime 取自已确认的 `serverUrl`，不接受页面传入。
- 二维码旁提供「复制配对链接」按钮（`navigator.clipboard.writeText(qrPayload)`），复制失败时退化为选中文本的可编辑框，保证任何情况下都能把链接取走。
- 前端状态机：`idle → waiting → joined → approved → done`，异常分支 `expired / denied / error`。
- 倒计时按服务端返回的 `expires_at` 计算，60 秒归零后自动调 `create` 换新二维码；只在设置页可见且未在配对中时自动换，避免后台空转。
- 关闭设置页调用 `pairing/cancel`，避免服务端残留 pending 记录。

### 4.3 App

```
mobile/src/api/pairing.ts             join 与轮询换 token
mobile/src/lib/qr-payload.ts          二维码内容严格解析
mobile/src/screens/PairingScreen.tsx  配对页（码、倒计时、状态）
mobile/src/components/QrScanner.tsx   相机/系统扫码封装
mobile/src/native/qr-scanner.ts       TurboModule 声明
```

- 复用现有 `credentialStore`、`fetchMe`、`accountStore`，换到 token 后与浏览器登录走同一段落盘逻辑。
- 解析规则：`scheme=monkeyai-mobile`、`host=pair`、`path=/scan`、`v=1`、`server` 为 http(s) 且无 userinfo/query/fragment、`id` 为规范 UUID、`secret` 为 32 字节 base64url；出现未知参数直接拒绝。
- 轮询：按服务端 `interval`（5 秒）起，`slow_down` 时 +5 秒；退到后台暂停，回前台先查一次。

#### 4.3.0 配对输入与相机解耦

**相机不是配对的前置条件。** `qr_payload` 有三种来源，全部走同一个 `parsePairPayload()` 与同一个 join/poll 流程：

| 来源 | 说明 | 是否需要 App 相机权限 |
|---|---|---|
| App 内扫码 | `MonkeyQrScanner.scan()` 返回字符串 | 需要 |
| 深链 | 系统相机、其他 App 打开 `monkeyai-mobile://pair/scan?...` | 不需要 |
| 手工粘贴 | 用户把链接粘贴到输入框 | 不需要 |

因此：

- `PairingScreen` 的入口是「一段 payload 字符串」，不是「一次扫码结果」。扫码组件只负责产出一个字符串。
- 相机权限被拒、设备无相机、企业策略禁用相机时，扫码按钮改为提示「可以用系统相机扫码，或在电脑上复制配对链接发到手机」，**不阻断配对**。
- PC 端二维码旁必须有「复制配对链接」按钮，用于把 `qr_payload` 通过微信 / 邮件 / 隔空投送发到手机。没有它，无相机权限的用户就真的没有路径。
- 手工粘贴入口放在扫码按钮的次要操作里（「无法扫码？粘贴链接」），任一平台都可用，同时是自动化测试与联调的入口。


#### 4.3.2 深链注册与分流

三端现有声明只覆盖 OAuth 回调，必须各补一条 `pair/scan`，否则系统相机扫码后无法唤起 App。

| 平台 | 文件 | 现状 | 新增 |
|---|---|---|---|
| Android | `AndroidManifest.xml` | scheme `monkeyai-mobile` + host `oauth` + pathPrefix `/callback` | 第二个 `intent-filter`：host `pair` + pathPrefix `/scan` |
| iOS | `Info.plist` | `CFBundleURLSchemes` 已含 `monkeyai-mobile`（不区分 host） | 无需改动 |
| 鸿蒙 | `module.json5` | scheme `monkeyai-mobile` + host `oauth` | `uris` 增加一项：host `pair` + `pathStartWith` `/scan` |

App 侧加一层 URL 分流，不能直接把所有深链都丢给 `handleCallback`：

```
Linking 事件 / getInitialURL
  ├─ monkeyai-mobile://oauth/callback… → AuthService.handleCallback（现有逻辑）
  ├─ monkeyai-mobile://pair/scan…      → 配对流程（校验后进入 PairingScreen）
  └─ 其他                                → 忽略，并记一次 warn
```

- 冷启动被唤起时 `getInitialURL()` 返回的是配对链接，必须在 `restore()` 之后、渲染首屏之前分流，不能只依赖运行中的 `addEventListener('url')`。
- 分流判定用 `protocol + '//' + host + pathname` 逐段比较（复用 `oauth-url.ts` 里已踩过的自定义 scheme 解析规则），不要用 `pathname` 单独比较。
- 深链来源不可信：任何 App 或网页都能构造这个 URL。因此配对页**必须先展示二维码里的服务器域名**，用户确认后再 join；且 join 之后仍需 PC 端输入配对码才能换 token，单靠深链无法完成登录。
- 同一链接重复到达（系统相机 + App 内扫码）按 pairing_id 去重，已在进行的配对不重新 join。


#### 4.3.1 添加账号的两种入口

浏览器登录保留，与扫码并列；**扫码是主路径，用强调色引导**。两种方式完成后落到同一段落盘逻辑，账号列表里不可区分来源。

`LoginScreen` 的添加表单（无账号时的整页 + 有账号时的底部弹窗，两处共用 `renderAddForm`）改为：

```
┌─────────────────────────────┐
│  [扫码配对]      ← primary 实底，全宽，放最上
│  用手机扫描电脑上的二维码      ← 一行说明
│  无法扫码？粘贴链接            ← 次要文字入口
│                             │
│  ────────── 或 ──────────    ← 分隔
│                             │
│  服务器地址                   │
│  [https://work.chaitin.net ] │
│  填你所在团队的服务器地址…       │
│  [继续登录]      ← 次级按钮，描边或 ghost
└─────────────────────────────┘
```

- 扫码按钮：`theme.color.primary` 实底 + `onPrimary` 文字，与现有主按钮同款；`accessibilityLabel="扫码配对，扫描电脑上的二维码"`，`testID="login-pairing"`。
- 「无法扫码？粘贴链接」是文字按钮，`testID="login-pairing-paste"`，打开一个单行输入框，粘贴后走同一个 `parsePairPayload()`。
- 浏览器登录按钮从 primary 降为 `buttonGhost`（现有 `styles.buttonGhost` / `buttonGhostText` 已在用），`testID="login-submit"` 不变，避免测试大改。
- 服务端地址输入保留但不再是必经步骤：扫码路径完全不需要它，只有走浏览器登录时才用。
- 已有账号点「添加服务器」的弹窗里同样先出扫码按钮，再出地址表单；弹窗高度增加约一个按钮 + 一行说明，`insideDialog` 分支要检查小屏（`theme.space` 与安全区）下是否可滚动。
- `NoDeviceScreen` 也放同一个扫码按钮，避免登录成功但没有执行设备时无路可走。

文案失败态复用 `login-flow.ts` 的 `onError`；扫码相关的失败按 5.2 的规则处理，不与浏览器登录的 `login_timeout` 混用。


### 4.4 扫码实现

三端各接一个同名 TurboModule `MonkeyQrScanner`，暴露 `scan(): Promise<string | null>`。

| 平台 | 实现 | 依赖 | 备注 |
|---|---|---|---|
| Android | CameraX + ML Kit `barcode-scanning`，模型内置打包 | Gradle 两项依赖、`CAMERA` 权限 | 不用 GMS 版，避免国内机型缺服务 |
| iOS | AVFoundation 采集 + Vision `VNDetectBarcodesRequest` | 系统框架 | `Info.plist` 加 `NSCameraUsageDescription` |
| 鸿蒙 | `scanBarcode.startScanForResult(context, options)` | `@kit.ScanKit` | 拉起系统扫码页，取 `originalValue`；无需自绘相机 |

鸿蒙侧遵循 `MonkeyDeviceInfoPackage.ets` 的注册方式（`createAnyThreadTurboModuleFactory`），并配合 `cpp/MonkeyNativePackage.h`，不要用 `getAnyThreadTurboModuleFactoryByNameMap`。

## 5. 错误处理

### 5.1 错误码

| code | App | PC |
|---|---|---|
| `pairing_not_found` | 二维码已失效，请在电脑上重新生成 | 已失效，重新生成 |
| `pairing_expired` | 同上 | 自动换新二维码 |
| `pairing_resolved` | 停止轮询 | 停止轮询 |
| `pairing_already_joined` | 这台电脑正在配对其他手机 | 显示已加入设备，可拒绝 |
| `invalid_user_code` | — | 显示剩余次数并清空输入 |
| `too_many_attempts` | 停止轮询 | 次数过多，重新生成 |
| `authorization_pending` | 按 interval 继续 | — |
| `slow_down` | 间隔 +5 秒 | — |
| `access_denied` | 清在途状态回登录页 | 显示已拒绝 |

### 5.2 各端收敛规则

- App：相机权限被拒、无相机或策略禁用相机时**不阻断配对**：提示「可以用系统相机扫码，或在电脑上复制配对链接发到手机」，并保留手工粘贴入口。扫码结果格式非法时提示「不是 MonkeyAI 的配对码」且不尝试打开；网络失败指数退避，重试不得越过配对到期时刻；切后台暂停、回前台先查状态。
- App 深链：非 `oauth/callback` 与 `pair/scan` 的链接一律忽略，不弹任何界面；配对链接的 `server` 与当前账号服务器不一致时，先要求用户确认再继续。
- PC：创建失败显示原因并给重试；状态轮询单次失败不改变界面，连续 3 次才标网络异常；过期自动生成新配对并替换二维码。
- 桌面 IPC：参数按现有 `flag` / `string` 校验，非法入参一律 `invalidRequest`。
- 日志：secret、device_code、user_code 一律不落日志；复用现有 `maskSecret`。

## 6. 测试

| 层 | 覆盖 |
|---|---|
| 服务端单测 | 状态机全部合法/非法迁移、secret 校验、码错 5 次、PKCE 不匹配、重复 join、TTL、并发批准与兑换、改密撤销未兑换配对 |
| 服务端集成 | 完整四步 + 换 token；改密后旧配对 `invalid_grant`；限流 |
| 跨语言向量 | `packages/contract/vectors/qr-payload.json`，合法/非法各 10 条，Go / TS / ArkTS 解析一致 |
| 桌面 | 状态机 reducer、IPC 参数校验、关闭页面触发 cancel |
| App | `qr-payload` 解析、join/poll 归一与错误码映射、轮询退避、后台恢复 |
| App 配对输入 | 三个来源（内扫码 / 深链 / 手工粘贴）产出的 payload 走同一路径，结果一致；相机权限被拒时配对页仍可进入并完成 |
| App 深链 | 冷启动 `getInitialURL` 与运行中 `url` 事件两条路径都分流正确；`oauth/callback` 与 `pair/scan` 互不误判；未知链接被忽略；重复链接按 pairing_id 去重 |
| 手工验收 | Android / iOS / 鸿蒙各一台真机跑通；鸿蒙额外验证系统扫码页返回后页面状态；三端各验证「用系统相机扫同一个二维码能唤起 App」；三端各验证「拒绝相机权限后，用深链与手工粘贴仍能完成配对」 |

## 7. 交付顺序

1. 服务端：迁移、端点、grant type、契约、测试
2. 桌面：runtime 方法、IPC、设置页、二维码
3. App 协议层：配对页与轮询，先用「手工粘贴二维码内容」跑通，不依赖相机
4. 扫码：Android → iOS → 鸿蒙
5. 三端真机联调，差异补进 `mobile/docs/IMPLEMENTATION-NOTES.md`

预估：服务端 2–3 天，桌面 1–2 天，App 协议层 1–2 天，三端扫码各 1–2 天（鸿蒙用系统扫码页，最省）。

## 8. 风险

| 风险 | 处理 |
|---|---|
| 鸿蒙 `scanBarcode` 在目标机型不可用 | 系统扫码页不可用时降级为深链或手工粘贴，配对链路本身不依赖相机 |
| ML Kit 内置模型增大 APK | 只引 `barcode-scanning`，不引全部 vision 能力，预计 +3 MB |
| 服务端 `device:manage` 对移动端 scope 白名单的限制 | 移动端只需 `device:connect` + 4 个业务权限；`device:manage` 只用于 PC 调用，已确认桌面端有该 scope |
| 二维码被拍照后抢在机主前 join | 配对码二次校验 + PC 显示设备信息；极端场景需用户拒绝并重新生成 |
| 改密与配对并发 | 复用现有锁序与 `409 authorization_changed` 语义，前端提示重新提交 |

## 9. 验收标准

- 未登录 App 扫码后，全程不打开浏览器或 webview，10 秒内完成配对。
- 用系统相机扫同一张二维码，App 被唤起并进入配对页（冷启动与已运行都要成立）。
- 拒绝相机权限后，用系统相机扫码或粘贴电脑上复制的配对链接，仍能完成配对登录。
- PC 端二维码旁提供「复制配对链接」按钮，复制内容可直接在手机上打开。
- 三端自定义 scheme 声明与 `pair/scan` 深链路径一致，OAuth 回调与配对深链互不误判。
- 添加账号处同时可见「扫码配对」与「继续登录」两个入口；扫码是 primary 强调色，浏览器登录是次按钮。
- 浏览器 / webview 登录路径回归可用，登录结果与扫码得到的账号在账号列表里表现一致。
- 相机权限被拒时，扫码按钮给出可理解的提示，且浏览器登录入口仍可直接使用。
- 配对成功后 App 能直接进入现有设备列表，取票、连 ACP、发消息全部可用。
- 配对码错误 5 次后该二维码作废，PC 显示明确原因。
- 二维码 60 秒未扫码自动失效，PC 自动换新。
- 扫码后 60 秒内未输入配对码同样失效，PC 自动换新。
- 改密后未兑换的配对无法换 token。
- 三端（Android / iOS / 鸿蒙）各有一条真机跑通记录。
