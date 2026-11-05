# 实施笔记：把回声 Demo 改成 MonkeyAI 移动控制端

状态：登录 + 设备发现 + 票据 + ACP 全链路已用真实服务器与真实在线设备验证通过。
基线：`http://115.159.57.250`，客户端 `monkeyai-mobile`，执行设备 `LIFERAY-PC`（Windows / amd64）。

相关文档：[远程设备与会话控制调研](REMOTE-DEVICE-CONNECT-RESEARCH.md)（协议与结构体的权威说明）。
本文只记录**实施过程中实测出来的事实**，以及和研究文档不一致、需要纠正的地方。

---

## 1. 为什么先做真机联调而不是直接写代码

研究文档里写的是「按契约应当如何」。真正跑一遍才发现若干处必须按实际返回实现，否则会写出一堆看起来对、跑起来错的东西：

| 项目 | 文档/直觉 | 实测 |
|---|---|---|
| 设备目录 `version` | 「非空字符串或非负安全整数」 | 实际是 **64 位十六进制字符串**（`74d2a4a3…`），不是数字 |
| 设备 `protocols` | 文档示例总有 `{acp:[1],runtime_api:[1]}` | 非执行能力的设备返回 **`{}`**，`acp` 为 `undefined` |
| `POST /connections` 带 `scopes` | 文档鼓励显式限定 scopes | 带上 `resources:manage` 会 **403 permission_denied**（授权里没有）；不带 `scopes` 字段才自动取交集 |
| `session/load` 回放历史 | 认为会通过 `session/update` 逐条回放 | 协商了 `historyHTTP` 后**完全不回放**，只返回 `_meta.history.transport = "http"`，历史必须走 `POST /read/session` |
| `session/load` 的通知 | 以为会收到消息 | 只收到 `_monkeyai/session/state`（1 条）和 `_monkeyai/session/resources/changed`（3 条） |
| 会话历史读取 | 「走 ACP」 | 实测返回 `{"result": {...}}` 外层包了一层 `result`，不是裸对象 |

> 结论：**协议契约要读文档，字段形状要读实测**。两者的差异全部记在第 5 节。

---

## 2. 登录：为什么用自定义 scheme 而不是回环 HTTP

桌面端走 `http://127.0.0.1:<随机端口>/oauth/callback`。手机上没有稳定的回环 HTTP 服务器，这条路走不通。

探测结果（匿名 `GET /oauth/authorize`，只看参数校验）：

| client_id | redirect_uri | 结果 |
|---|---|---|
| `monkeyai-desktop` | `http://127.0.0.1:<任意端口>/oauth/callback` | 302 接受（端口任意） |
| `monkeyai-desktop` | `http://127.0.0.1:18999/callback` | 400 路径必须 `/oauth/callback` |
| `monkeyai-desktop` | `monkeyai://open` | 400 未登记 |
| **`monkeyai-mobile`** | **`monkeyai-mobile://oauth/callback`** | **302 接受** |
| `monkeyai-mobile` | `monkeyai-mobile://open` | 400 路径必须 `/oauth/callback` |
| `monkeyai-app` / `monkeycode` | 任意 | 400 `client_id 无效` |

所以服务端**已经登记过移动端 client**，scheme 固定为 `monkeyai-mobile://oauth/callback`。这是整个方案成立的前提。

### 2.1 完整登录时序（实测）

```
① App 生成 code_verifier（32 字节随机 → base64url，43 字符）
   code_challenge = base64url(sha256(verifier))，state = 随机串
② 打开系统浏览器：
   GET {server}/oauth/authorize
     ?response_type=code
     &client_id=monkeyai-mobile
     &redirect_uri=monkeyai-mobile://oauth/callback
     &code_challenge=...
     &code_challenge_method=S256
     &state=...
     &scope=device:connect session:read session:control files:read files:write
③ 服务端 302 → {server}/client-login?request_id=<uuid>
   （Web 前端页面，不是纯 HTML 表单）

④ 用户在浏览器里登录，页面请求：
   GET  /api/auth/v1/client-requests/{request_id}          → 含 csrf_token、scopes、scope_descriptions
   POST /api/auth/v1/client-requests/{request_id}/complete
        Header: X-CSRF-Token: <csrf_token>
        Body:   {"approved_scopes": [...]}
   ← 200 {"launch_url": "monkeyai-mobile://oauth/callback?code=...&state=..."}

⑤ 系统按 launch_url 唤起 App（自定义 scheme）
   App 解析 code，校验 state 与本次会话一致
⑥ POST {server}/oauth/token
     grant_type=authorization_code
     client_id=monkeyai-mobile
     redirect_uri=monkeyai-mobile://oauth/callback
     code=...
     code_verifier=...
   ← 200 {
       access_token, refresh_token, token_type: "Bearer",
       expires_in: 3600,
       grant_id: "<uuid>",
       scope: "device:connect files:read files:write session:control session:read"
     }
⑦ GET {server}/api/v1/me  → {id, name, email, role, status, joined_at, last_login_at}
```

`scope` 在响应里是 **ASCII 升序、空格分隔**。`expires_in` 实测 `3600`，不是文档里票据的 900。

### 2.2 一个容易踩的坑

`approved_scopes` 必须是**服务端给出的 scopes 的子集**。如果 App 自己构造这个字段，要么字段名写错（我先试了 `scopes` / `consent` / `approved` / `decision` 全部返回 `403 consent_required`），要么范围越权。

真实做法是浏览器页面自己处理这一步。**App 端不需要调用这个接口** —— 它只负责打开授权 URL 和处理回调。这一点在实现时容易想复杂。

---

## 3. 设备发现

```
GET {server}/api/v1/endpoints?page=1&page_size=100
Authorization: Bearer <access_token>
X-MAI-Runtime-API: 1
```

实测响应（7 台设备，节选）：

```json
{
  "items": [
    {
      "machine_id": "82bd4951-1fee-4689-aed4-6e57de26567a",
      "display_name": "LIFERAY-PC",
      "platform": "windows",
      "arch": "x64",
      "deployment_mode": "",
      "execution_supported": true,
      "remote_access_state": "enabled",
      "status": "online",
      "last_seen_at": "2026-10-25T15:23:02Z",
      "runtime_version": "26.1024.2",
      "engine_version": "unknown",
      "protocols": { "acp": [1], "runtime_api": [1] },
      "capability_summary": {},
      "engine_health": "unknown"
    }
  ],
  "total": 7,
  "page": 1,
  "page_size": 100,
  "version": "2e54babbc90f9389…"
}
```

### 3.1 `version` 是十六进制字符串

调研文档说「非空字符串或非负安全整数」，实测是 **64 字符十六进制**。分页时必须逐页比较这个字符串，一旦变化就整批作废、重新拉取。

### 3.2 可连接性判定（四条件全部满足）

```ts
executionSupported === true
&& accessState === 'enabled'
&& status === 'online'
&& (protocols.acp ?? []).includes(1)
&& (protocols.runtime_api ?? []).includes(1)
```

实测 7 台设备的分布：

| 设备 | status | access | exec | protocols | 可连 |
|---|---|---|---|---|---|
| LIFERAY-PC | online | enabled | ✓ | `{acp:[1],runtime_api:[1]}` | **是** |
| desktop | offline | enabled | ✓ | 同上 | 否（离线） |
| CT1305-PB62 (`73a73115`) | offline | disabled | ✓ | `{}` | 否 |
| CT1305-PB62 (`e11f3db5`) | revoked | revoked | ✓ | 同上 | 否 |
| DESKTOP-K4OOK11 | revoked | revoked | ✓ | 同上 | 否 |
| 擎云 HM740 | offline | disabled | **✗** | `{}` | 否（无执行能力） |
| mbp-bigsur-341562 | offline | disabled | **✗** | `{}` | 否 |

注意 `擎云 HM740` 是鸿蒙设备且 `execution_supported: false` —— 它只当控制器。这说明「只做控制端」的定位是服务端已经支持的形态。

---

## 4. 票据与 ACP

### 4.1 取票

```
POST {server}/api/v1/endpoints/{machine_id}/connections
Authorization: Bearer <access_token>
Content-Type: application/json

{ "supported_protocols": { "acp": [1], "runtime_api": [1] } }
```

**不要传 `scopes` 字段**。传了反而可能 403 —— 服务端会拿它和授权范围求交，我试探时带了 `resources:manage`（登录时没申请）就被拒。省略时服务端自动选取交集。

响应：

```json
{
  "connection_id": "d0483e1b-557e-4d2d-8d1d-8ad37141ea90",
  "machine_id": "82bd4951-1fee-4689-aed4-6e57de26567a",
  "http_base": "http://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/",
  "ticket": "EXAMPLE_TICKET_doNotUse_0123456789abcd",
  "ticket_version": 1,
  "expires_at": "2026-10-25T15:38:20.251784Z",
  "expires_in": 899,
  "server_time": "2026-10-25T15:23:20.252836951Z",
  "scopes": ["session:control", "session:read"],
  "protocol": { "acp": 1, "runtime_api": 1 }
}
```

注意：
- `expires_in` 是 **899**（不是整 900）——服务端已扣掉处理耗时。
- `http_base` 以 `/proxy/` 结尾，带尾斜杠。
- `ticket` 是 43 字符 base64url。
- `expires_at` 有 **6 位小数秒**（`…20.251784Z`），解析时不能假设三位毫秒。

### 4.2 连 ACP

```ts
const url = ticket.http_base.replace(/^http/, 'ws') + 'acp';
new WebSocket(url, ['monkeyai.v1', 'monkeyai.token.' + ticket.ticket]);
```

实测：

```
OPEN protocol=monkeyai.v1        ← 服务端回选了第一个业务子协议
```

子协议数组顺序必须是 `[业务协议, token 子协议]`。服务端回选 `monkeyai.v1`，token 通过子协议传递而不是 `Authorization` 头（浏览器/RN 的 WebSocket 都不能带自定义头）。

### 4.3 `initialize` 实测响应

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "monkeyai-runtime", "version": "26.1024.2" },
  "agentCapabilities": {
    "loadSession": true,
    "promptCapabilities": { "image": false, "embeddedContext": true },
    "sessionCapabilities": { "list": {}, "delete": {}, "close": {} },
    "_meta": {
      "capabilities": {
        "browser": { "servers": ["monkeyai_browser", "monkeyai_browser_ui"], "state": "ready", "version": "26.1024.2" },
        "design":  { "servers": ["monkeyai-canvas", "monkeyai-media", "monkeyai-design"], "state": "ready", "version": "26.1024.2" },
        "render":  { "servers": ["monkeyai-render"], "state": "ready", "version": "26.1024.2" }
      },
      "configReads":      { "version": 1, "maxBytes": 268435456, "resources": 1 },
      "interactionReads": { "version": 1, "maxBytes": 268435456 },
      "operations": {
        "version": 1,
        "methods": ["session/new","_monkeyai/session/queue","_monkeyai/session/interaction/answer",
                    "session/delete","_monkeyai/sessions/delete","session/cancel",
                    "_monkeyai/uploads/complete","_monkeyai/resources/save","_monkeyai/resources/skills/create"],
        "queueActions": ["add","sendNow"]
      },
      "resourceWrites": { "version": 1, "maxBytes": 67108864, "kinds": ["rule","skill","expert"] },
      "sessionReads":   { "version": 1, "maxBytes": 268435456, "queue": true, "refresh": true, "state": 1 },
      "terminal":       { "version": 1, "profile": "xterm6-unicode15-v2",
                          "runtimeInstanceId": "d1dc1358-…", "maxTerminals": 8,
                          "maxAttachmentsPerTerminal": 4, "maxInputBytes": 16384 }
    }
  }
}
```

客户端的 `initialize` 请求要显式声明这些开关，否则对应能力不出现：

```ts
{ protocolVersion: 1, clientCapabilities: { _meta: {
  messageSnapshots: true, interactionReplies: true,
  historyHTTP: true, queueHTTP: true, historyRefresh: true,
  configHTTP: true, stateHTTP: true, interactionHTTP: true,
} } }
```

**`historyHTTP: true` 的后果**：历史不走 ACP 帧回放，必须走 `POST /read/session`。见 4.5。

### 4.4 `session/list` 实测

```json
{ "sessions": [
  { "sessionId": "8536ba0b-9f69-424d-a62f-0289b1ae4bf7",
    "cwd": "C:\\Users\\liferay\\AppData\\Roaming\\MonkeyAI\\profiles\\877e85d6-…\\workspaces\\chat-66479b83-…",
    "title": "New conversation",
    "updatedAt": "2026-10-25T15:14:30.823Z",
    "_meta": { "status": "idle", "createdAt": "2026-10-25T15:14:21.407Z",
               "titleSource": "agent", "isDefaultWorkspace": true,
               "capabilities": { "design": { "profile": "media" } } } }
] }
```

- 会话 ID 与 `cwd` 都是**执行设备**的路径（Windows 盘符），控制端不能当本地路径用。
- 顶层只有 `sessions`，没有分页字段。

### 4.5 历史必须走 HTTP

`session/load` 返回：

```json
{ "modes": { "currentModeId": "auto", "availableModes": [
    { "id": "auto", "name": "自动", "description": "普通操作自动放行，越界和危险操作询问" },
    { "id": "default", "name": "逐项审批", "description": "每个有副作用的操作都询问" },
    { "id": "plan", "name": "只读", "description": "只读分析，拒绝所有写操作" },
    { "id": "bypassPermissions", "name": "免审批", "description": "跳过所有检查，谨慎使用" }
  ] },
  "_meta": { "eventSeq": 85, "history": { "transport": "http" } } }
```

消息数为 0。真正的历史：

```
POST {http_base}read/session
Authorization: Bearer <ticket>
Content-Type: application/json

{ "method": "_monkeyai/session/messages",
  "params": { "sessionId": "…", "limit": 20 } }
```

响应**外面包了一层 `result`**：

```json
{ "result": {
    "eventSeq": 85,
    "olderCursor": null, "newerCursor": null,
    "toolCalls": {},
    "session": { "id": "…", "cwd": "C:\\…", "title": "New conversation",
                 "model": "4f4916f9-…", "thinking": { "enabled": true, "effort": "medium" },
                 "mode": "auto", "status": "idle", "context": {…},
                 "resourceIds": [...], "resourcePreferences": {...}, "files": [] },
    "messages": [
      { "id": "u-turn-1", "queueMessageId": "813a61f7-…", "role": "user", "at": 1792941261487,
        "parts": [ { "type": "text", "text": "hello" } ] },
      { "id": "a-turn-1", "role": "assistant", "at": 1792941262585,
        "startedAt": 1792941261487, "endedAt": 1792941262629,
        "parts": [ { "type": "text", "text": "Hello! 有什么我可以帮你的吗？…" } ] }
    ]
} }
```

`at` / `startedAt` / `endedAt` 是 **毫秒时间戳数字**，不是 ISO 字符串。

`_monkeyai/session/state/get` 同样走 `/read/session`，返回 `{ sessionId, eventSeq, finish, state: { files, tasks, plan, resourceIds, resourcePreferences } }`。

### 4.6 新建会话与发消息

```ts
// 新建
{ method: 'session/new',
  params: { cwd: '', _meta: { operationId: <uuid>, mode: 'default' } } }
← { sessionId, modes: {...},
    _meta: { cwd: "C:\\…\\workspaces\\chat-<uuid>", isDefaultWorkspace: true,
             model: "4f4916f9-…", contextWindow: 1048576,
             thinking: { enabled: true, effort: "medium" } } }
```

`cwd: ''` 表示让执行设备自己建默认工作区。`_meta.operationId` 是 UUID，用于幂等重试。

```ts
// 发消息
{ method: 'session/prompt',
  params: { sessionId, prompt: [{ type: 'text', text: '只回复两个字：收到' }] } }
← { stopReason: 'end_turn',
    usage: { inputTokens: 10983, outputTokens: 2,
             cachedReadTokens: 6144, cachedWriteTokens: null, totalTokens: 10985 } }
```

`session/prompt` 是**长请求**，要等整轮结束才 resolve（实测这轮模型返回只花了约 10 秒，但设计上可能几分钟）。实现上不能设短超时。

### 4.7 一轮对话期间的通知

`session/load` 后收到：

| 方法 | 次数 |
|---|---|
| `_monkeyai/session/state` | 1 |
| `_monkeyai/session/resources/changed` | 3 |

`_monkeyai/session/resources/changed` 的字段：`sessionId, instance, connectors, connectorIssues, preferences, preferencesRevision, configurationRevision, snapshot, skillPreparations, updating, error`。

注意**没有**收到 `session/update`（因为没有历史回放），也**没有** `_monkeyai/session/message`（因为历史走 HTTP）。

### 4.8 服务端主动请求要应答

如果服务端发起 `session/question` 或 `session/request_permission`，这是 JSON-RPC **请求**（带 `id`），客户端必须回一个结果的响应，否则那一轮会挂住。探针里的最小应答：

```json
{ "jsonrpc": "2.0", "id": <服务端 id>, "result": { "outcome": { "outcome": "cancelled" } } }
```

正式实现要按 `_meta.answerMethod` 走 `_monkeyai/session/interaction/answer`（幂等，带 `answerId` 与 `operationId`）。

---

## 5. 与调研文档的差异汇总

| # | 位置 | 文档说法 | 实测 | 处理 |
|---|---|---|---|---|
| 1 | 设备目录 `version` | 字符串或安全整数 | 固定 64 位 hex 字符串 | 按字符串处理，逐页严格比较 |
| 2 | 设备 `protocols` | 总有 `acp`/`runtime_api` | 无执行能力时为 `{}` | 用 `?? []` 兜底 |
| 3 | `POST /connections` | 可传 `scopes` 限定 | 传超范围会 403 | 省略 `scopes`，让服务端取交集 |
| 4 | `session/load` 历史 | `session/update` 回放 | `historyHTTP` 下 **0 条回放** | 一律走 `POST /read/session` |
| 5 | `/read/session` 响应 | 裸结果 | 外层多一层 `{"result": …}` | 解一层 |
| 6 | 消息时间字段 | ISO 字符串 | 毫秒数字 | 用数字 |
| 7 | `session/prompt` 超时 | 未说明 | 长请求（整轮） | 不设短超时 |
| 8 | 登录 scope | 桌面 10 个 | 移动端 5 个够用 | 见 `src/config.ts` |
| 9 | `expires_in`（token） | 未说明 | 3600 秒 | 提前 5 分钟刷新 |
| 10 | `expires_at` 精度 | 毫秒 | 微秒（6 位小数） | 用 `Date.parse`，不要正则截断 |
| 11 | 自定义 scheme URL | 未提及 | `monkeyai-mobile://oauth/callback` 的 host 是 `oauth`、pathname 是 `/callback` | 拼 `protocol+host+pathname` 比较，不能只比 pathname |
| 12 | `/oauth/authorize` 缺省 scope | 未说明 | 不给 `scope` 时拿不到 `device:connect`，取票 403 | 始终显式传 scope |

---

## 6. 已实现模块

```
src/
├── config.ts                 服务端默认地址、OAuth 常量、协议常量、票据续期算法
└── lib/
    ├── encoding.ts           base64url、随机字节、SHA-256、UTF-8
    ├── oauth-url.ts          PKCE 生成、授权地址拼接、自定义 scheme 回调解析
    └── contract.ts           设备归一、可连接性判定、票据解析、读取结果解包
tests/
├── encoding.test.ts          纯函数层（含 RFC 7636 / RFC 6234 向量）
├── oauth-url.test.ts         登录 URL 与回调解析
├── config.test.ts            协议常量锁定
├── contract.test.ts          实测响应形状的解析回归
└── manual/                   不进 CI 的联调脚本
```


### 6.1 `src/config.ts`

| 导出 | 值 | 依据 |
|---|---|---|
| `DEFAULT_SERVER_URL` | `http://115.159.57.250` | 用户指定 |
| `OAUTH_CLIENT_ID` | `monkeyai-mobile` | 服务端唯一登记的移动端 client |
| `OAUTH_REDIRECT_URI` | `monkeyai-mobile://oauth/callback` | 服务端登记的 scheme + 路径 |
| `OAUTH_SCOPES` | `device:connect session:read session:control files:read files:write` | 实测取票所需最小集合 |
| `RUNTIME_ACP_PATH` | `/acp` | `internal/httpserver` 固定路径 |
| `RUNTIME_ACP_SUBPROTOCOL` | `monkeyai.v1` | 实测握手回选 |
| `RUNTIME_TOKEN_SUBPROTOCOL_PREFIX` | `monkeyai.token.` | 票据注入方式 |
| `REMOTE_ACP_FRAME_BYTES` | `1048576` | 与 Go `tunnel.FrameLimit` 一致 |
| `MAX_TICKET_MS` | `900000` | 拒绝不合理票据 |
| `ticketRenewDelay(remainingMs)` | `clamp(remaining/5, 1s, 90s)` | 提前续期窗口 |
| `BUSINESS_SCOPES` | 5 个业务权限 | 校验服务端返回的 scope |

### 6.2 `src/lib/encoding.ts`

| 导出 | 说明 |
|---|---|
| `base64UrlEncode(bytes)` | 无填充 base64url；用自建字母表，不依赖 `btoa` |
| `base64UrlDecode(str)` | 严格解码，非法字符与长度抛 `invalid_base64url` |
| `randomBytes(n)` | 走 `crypto.getRandomValues`；不可用时**抛错**而非降级 |
| `hasSecureRandom()` | 供启动时自检 |
| `sha256(bytes)` | 纯 JS SHA-256（RFC 6234），无原生依赖 |
| `utf8(str)` | `TextEncoder` 优先，缺失时手写兜底 |

**为什么自己写 SHA-256**：Hermes 不提供 `crypto.subtle`，RN 也没有内置 SHA-256。`@noble/hashes` 可用但多一个依赖；PKCE 只需要这一个哈希，纯 JS 版本约 70 行，且能同时在 Android / iOS / 鸿蒙上跑（鸿蒙的 RNOH 无法加载需要原生模块的库）。

**为什么 `randomBytes` 不降级**：`code_verifier` 必须是密码学安全的随机值。降级到 `Math.random` 会让 PKCE 退化成一个可预测的值，等于没有 PKCE。宁可启动时报错，也不静默削弱安全性。

**实现过程中真实踩到的 bug**：第一版 SHA-256 的补位长度算错了。

```ts
// 错误：>= 56 字节时少算一个块
const withPadding = new Uint8Array((((input.length + 9) >> 6) + 1) << 6);

// 正确：直接算块数
const blocks = Math.ceil((input.length + 9) / 64);
const withPadding = new Uint8Array(blocks * 64);
```

`a` × 55 字节时两个公式结果相同，×56 字节后开始分歧。所以测试必须覆盖 **55/56/63/64/65** 这些边界 —— 见 `tests/encoding.test.ts`。

### 6.3 `src/lib/oauth-url.ts`

| 导出 | 说明 |
|---|---|
| `createPkce()` | 返回 `{verifier, challenge}`，43 字符 base64url |
| `createState()` | 22 字符 base64url（16 字节） |
| `authorizeUrl({serverUrl, challenge, state, scopes?})` | 拼完整授权地址，scope 空格分隔 |
| `parseCallback(url)` | 解析回调，返回 `{kind:'code', code}` 或 `{kind:'error', error}` |
| `acceptCallback(url, expectedState)` | 先校验 state 再解析；不符返回 null |

**自定义 scheme 的 URL 陷阱**（实现时踩到）：

```js
new URL('monkeyai-mobile://oauth/callback')
// protocol  'monkeyai-mobile:'
// host      'oauth'          ← 不是 ''
// pathname  '/callback'      ← 不是 '/oauth/callback'
```

所以判断回调是否属于本客户端，必须拼 `protocol + '//' + host + pathname` 再和 `OAUTH_REDIRECT_URI` 比较，不能拿 `pathname` 单独比。这与 HTTP URL 的直觉不同（`http://host/a/b` 的 pathname 是 `/a/b`），因为自定义 scheme 没有 authority 段的语义约定。

这个差异还有一个后果：`monkeyai-mobile://open` 的 host 是 `open`，拼出来是 `monkeyai-mobile://open`，与登记值不符，会被正确拒绝 —— 和服务端返回 400 的行为一致。

### 6.4 `src/lib/contract.ts`

| 导出 | 说明 |
|---|---|
| `normalizeDevice(row)` | 归一设备条目，`protocols` 缺失兜底为 `[]` |
| `isConnectable(device)` | 四条件判定 |
| `sameDirectoryVersion(a, b)` | 分页版本比较，字符串或安全整数，不隐式转换 |
| `isValidUuid(value)` | 规范小写 UUID |
| `parseTicket(raw, machineId, elapsedMs?)` | 严格校验票据，失败抛 `InvalidTicketError` |
| `unwrapReadResult(payload)` | 剥掉 `/read/session` 外层的 `result` |
| `messageTime(value)` | 毫秒数字或 ISO 字符串 → 毫秒 |

`parseTicket` 的校验项（全部有实测依据）：

| 检查 | 目的 |
|---|---|
| `connection_id` 是规范 UUID | 续期时要用它，格式错会导致续期失败 |
| `machine_id === requested` | 防止服务端或中间人换目标 |
| `http_base` 以 `/api/v1/endpoints/{machineId}/proxy/` 结尾 | 票据只能送到目标设备 |
| `http_base` 协议是 http(s) | 防止 `file:` 之类 |
| `ticket` 32–256 字符且仅 base64url 字符 | 实测 43 字符 |
| `ticket_version` 是 ≥1 的安全整数 | 续期必须单调递增 |
| `expires_in` ∈ (0, 900] | 上限与文档一致 |
| `scopes` 是 5 个业务权限的子集、无重复、含 `session:read` | 设备管理权限不得进入业务票据 |
| `protocol.acp === 1 && protocol.runtime_api === 1` | 协议无交集 |
| 扣除耗时后 `remainingMs > 0` | 到手即过期的票据不可用 |

### 6.5 测试覆盖

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `tests/encoding.test.ts` | 26 | base64url 往返与非法输入、SHA-256 对拍与补位边界、UTF-8、随机源缺失时抛错、RFC 7636 附录 B 向量 |
| `tests/oauth-url.test.ts` | 25 | PKCE 长度与 S256 正确性、授权地址全参数、自定义 scheme 结构、state 校验、拒绝异 scheme |
| `tests/config.test.ts` | 12 | client_id / 回调 / scope 子集、ACP 常量、http_base→ws 转换、票据续期算法 |
| `tests/contract.test.ts` | 57 | 7 台真实设备样本的可连接性、版本比较、票据 20+ 种非法输入、结果解包、时间戳、UUID |
| **合计** | **120** | |

跑法：

```sh
npx jest                 # 全部
npx jest tests/contract  # 单个文件
```

`jest.config.js` 已配 `testPathIgnorePatterns`，不会再误跑 `harmony/oh_modules` 里 RNOH 自带的 54 个套件（那是之前 `npm test` 报「54 failed」的原因，与业务无关）。


---

## 7. 待实现

| 模块 | 内容 | 依赖 |
|---|---|---|
| 凭据存储 | token / server / user 持久化 | 见 7.1 |
| OAuth 客户端 | 打开浏览器、监听 scheme 回调、换 token、刷新、撤销 | `Linking` |
| 设备目录 | 拉取、分页校验、可连接性判定 | 已完成协议部分 |
| 票据管理 | 按设备串行申请、提前续期、失败退避 | `ticketRenewDelay` |
| ACP 传输 | JSON-RPC over WebSocket、请求/通知分流、1 MiB 帧检查 | RN `WebSocket` |
| 会话列表 | `session/list` | ACP |
| 会话历史 | `POST /read/session` + `result` 解包 | 票据 |
| 发消息 | `session/prompt`（长请求） | ACP |
| 界面 | 登录 / 设备列表 / 会话列表 / 聊天 | — |

### 7.1 凭据存储的取舍

| 方案 | 优点 | 缺点 |
|---|---|---|
| `react-native-keychain` | 系统密钥库，安全 | 原生模块；鸿蒙 RNOH 无对应实现，会破坏鸿蒙构建 |
| `AsyncStorage` | 纯 JS，三端通吃 | 明文落盘 |
| 组合（keychain 可用则用，否则降级） | 兼顾 | `require` 缺失包会破坏 Metro 打包，不能用 try/catch 动态探测 |

当前阶段建议：**Android/iOS 用 keychain，鸿蒙暂不支持登录**。等鸿蒙端要落地时再补一个 HUKS 实现。

---

## 8. 复现步骤

### 8.1 用账号密码做一次真实登录（手工）

1. 起一个 PKCE 对：
   ```sh
   V=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")
   C=$(node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('base64url'))" "$V")
   ```
2. 浏览器打开 `{server}/oauth/authorize?...&code_challenge=$C...`
3. 登录后确认授权，从 `launch_url` 里取 `code`
4. `POST {server}/oauth/token` 换 token（`code_verifier=$V`）
5. `GET /api/v1/me` 验证

### 8.2 验证 ACP（脚本已留在 `tests/manual/`）

见 `tests/manual/probe-acp.mjs`。它把 `initialize` → `session/list` → `session/load` → `/read/session` → `session/new` → `session/prompt` 全跑一遍，输出每一步的真实响应。

用法：

```sh
# 先准备 ticket.json（POST /connections 的响应）和 token.json（POST /oauth/token 的响应）
node tests/manual/probe-acp.mjs
```

`tests/manual/` 不进 CI —— 它需要真实服务器、真实账号和一台在线执行设备。

---

## 9. 这次联调里踩过的坑（供下次省时间）

1. **`/oauth/authorize` 的 `redirect_uri` 必须完全匹配登记值**，包括端口策略与路径。探测时用 `127.0.0.1:<随机端口>` 是唯一被允许的变量（桌面端靠这个做回环）。
2. **`complete` 接口的字段名是 `approved_scopes`**，其余名字一律 `403 consent_required`。字段名是从前端 bundle 里搜出来的。
3. **`state` 必须校验**。服务端会原样回显；不校验就等于放弃 CSRF 防护。
4. **`launch_url` 里的 `&` 被转义成 `\u0026`**，JSON 解析后自动还原，不要手工 `replace`。
5. **设备在线状态是租约推导的**，不是 `last_seen_at`。`LIFERAY-PC` 的 `last_seen_at` 是取票当天，而 `desktop` 停在 6 天前且 `status: offline`。
6. **`session/prompt` 会真的调用模型并产生费用**。联调时用最短的提示词（「只回复两个字」实测 10985 input tokens，因为带了完整规则与设计能力上下文）。
7. **ACP 探针必须先应答服务端请求**。否则某轮结束后服务端在等应答，后续请求全部超时。
8. **自定义 scheme 的 URL 解析不符合 HTTP 直觉**。`monkeyai-mobile://oauth/callback` 是 host=`oauth`、path=`/callback`。如果按 HTTP 习惯写 `url.pathname === '/oauth/callback'`，回调永远匹配不上，登录会「打开浏览器 → 授权成功 → 回来没反应」。这个 bug 不报错，最难查。
9. **`/oauth/authorize` 不带 `scope` 参数时，服务端只给基础授权**，随后取票 403 `permission_denied`（错误信息是「没有所需权限」，不提示缺哪个 scope）。
10. **`/api/v1/endpoints` 不带 `capability=execute` 时会返回 7 台设备，带了只返回 5 台**。前者包含两台 `execution_supported: false` 的纯控制端设备（一台鸿蒙、一台 mac），界面上要能区分「可连接」和「仅控制端」。
11. **`session/set_mode` 远程必须带 `_meta.expectedRevision`**。缺了只会得到 `-32602 Invalid params`（内部原因 `configuration_version_required`），从错误信息看不出缺的是哪个字段。它与 `session/model/set` 共用同一条配置版本链，版本号来自 `session/load` 或 `session/state` 通知。
12. **`signIn` 必须有超时兜底**。`openURL` 返回后只等回调，浏览器没起来或用户不授权会一直停在「正在换取登录凭据」，按钮永久禁用，无账号时也没有退出入口，只能杀进程。已修：`LOGIN_TIMEOUT_MS` = 3 分钟，超时后清在途参数并报 `login_timeout`。
13. **RN 动画绝对不能改 `height` / `flex`**。登录页表单上下换位最初是动画驱动「轮播高度 + 弹性间隔 flex」，两个后果：每帧重做 Yoga 布局，实测肉眼可见地卡；最终位置取决于动画结束那一次测量，键盘收起后经常停在半路回不去。改成只动 `opacity` + `translateY`（都能走原生驱动）后两个问题同时消失。
14. **透明度和位移要由同一个 `Animated.Value` 驱动，且谷底要宽**。V 形淡出淡入的谷底若只有 47%–53%，整段移动里卡片始终约四成可见，观感是「半透明卡片飘过去」。拉宽到 26%–74% 才是「消失—移动—出现」。
13. **按钮里的「正在登录…」这类中文 + 省略号文案在 Android 上会被截断**（实测截成「正在登」）。省略号后没有可断行位置，文本测量把宽度算小了。改用不带省略号的等长中文即可。
15. **`StatusBar` 管不到导航栏**。开启 edge-to-edge 后导航栏透明，图标明暗由 `windowLightNavigationBar` 决定，而主题里只能写一个静态值。深色页（登录/账号管理）会因此出现「白底导航栏 + 深色图标」，在白底页上又必须保持深色图标。RN 0.84 没有导航栏接口，所以补了一个最小原生模块 `SystemBars`（`SystemBarsModule.kt` + 包注册），由 JS 在路由变化时调 `setNavigationBarLightIcons`。
16. **`ReactContextBaseJavaModule` 上不能直接用 `currentActivity`**（RN 0.84 已移除该属性），要用 `reactApplicationContext.currentActivity`；改 window 必须切到 UI 线程（`UiThreadUtil.runOnUiThread`）。
17. **开启 `edgeToEdgeEnabled` 后 Android 的 `adjustResize` 不再生效**。窗口不会跟着键盘缩小，表现是「键盘弹起，输入框被压在键盘下面」。必须用 `KeyboardAvoidingView`（`behavior="padding"`）显式把内容顶上去。这是开 edge-to-edge 换掉底部白条的直接代价，见第 13 条。
18. **Flyme 的深色模式会把未适配的应用整体反相**。魅族 18 在系统夜间模式下，我们的白底黑字被翻成黑底白字，`android:forceDarkAllowed="false"` 和 `values-night` 都拦不住——Flyme 只认自己的 `flyme_night_mode_black_list`。真机看效果时执行：
    ```bash
    CUR=$(adb shell settings get global flyme_night_mode_black_list | tr -d '\r')
    adb shell settings put global flyme_night_mode_black_list "$CUR,com.chaitin.monkeyai"
    ```
    做深色模式时要先确认它在 Flyme 上的表现，否则「我们的深色」会被再反相一次变回浅色。

19. **页面切换动画不能在 `setRoute` 里启动**。`Animated.Value.setValue(0)` 是同步的，而新页面要等 React 下一次渲染才出现，中间那几帧就是「旧页面被新页的动画带着淡出、位移」（实测录屏 61–62 帧：任务页标题变灰并右移）。改成在 `useLayoutEffect` 里启动：它在 commit 之后、上屏之前执行，此时 `Animated.View` 里已经是新页面。
20. **双层交叉淡出会露窗口底**。保留离场页 + 两页同时做 opacity 的方案，实测切换中有两帧全黑（`frame 88–89`）。原因是离场页在新页面挂载的瞬间被卸载，而入场页 opacity 从 0 开始，中间露出的就是窗口默认底色。改成单层（只渲染目标页），并让根容器按目标页底色铺底，任何时刻都不会露出别的东西。
21. **24dp 的位移在真机上「看不出来」**。240ms + 24dp 的效果录屏逐帧比对才认得出方向，肉眼观感是瞬切。改成屏宽的 14%（1440px 宽约 200dp），并把 opacity 起点从 0.35 提到 0.5，位移才成为可感知的主要线索。深色页 ↔ 白底页之间不要做整屏滑动：两页背景不连续，滑一半会看到明显接缝。
22. **`input tap` 在这台魅族上点不动图标按钮**。`adb shell input tap 1362 197` 对 `sessions-more` 无效，但同一坐标改成 `input swipe 1362 197 1362 197 120`（按压 120ms）就生效。排查时先怀疑这个，别先怀疑 `Pressable` / `hitSlop` / 坐标偏移——真机手动点击一切正常。

23. **固定外壳不能放进过渡层**。任务页与设置页共用渐变头部和底部 tab 栏，最初把它们放在页面的渲染树里，切 tab 时整页一起做 `opacity 0.5 → 1`。结果肉眼看到「两页之间有一条白色 gap」——其实是头部跟着变浅了。状态栏由系统绘制、tab 栏在过渡层之外，两者都不变，只有中间那层半透明，深色头部一淡就从周围「断开」。逐帧量化：过渡帧与稳定帧的头部区域平均差异 27.82（新版 0.87，仅剩视频压缩噪声）。修法是把头部与 tab 栏提到动画层之外，由 App 渲染；它们不随页面切换重绘，只有中间内容做过渡。
24. **整屏渐变图不能塞进 68dp 的条里**。`splash-gradient.png` 是按 720×1600 生成的，顶部本来就是接近 `#202020` 的深灰，`resizeMode="cover"` 铺进头部只能看见最上面不到 10%，实测就是一块纯色。为此单独生成 `header-gradient.png`（`scripts/generate-header.py`，720×260，对角线 `#343434 → #080808` 加偏左上光晕），矮条里才有可见的方向感。
25. **「最近任务」用条数切，不要用时间窗**。最初定「24 小时内更新过的算最近」，在天天使用的设备上 5 条会话里有 5 条都在 12 小时内，三个分组直接退化成只剩第一组。改成固定 3 条（运行中的不受限、全部保留），分组才稳定存在。它回答的是「接着做刚才那几件」，不是「今天做过什么」。

26. **底部导航做成浮动胶囊时，中间空档必须排在两个 tab 之间**。用 `map` 渲染两个 tab 再追加 spacer，顺序就成了「任务 → 设置 → 空档」，空档宽度被压缩到 0，放大的新建按钮直接压在「设置」上（`uiautomator` 实测 `tab-settings [499,720]` 与 `tab-create [533,907]` 重叠）。改成显式的「任务 → 空档 → 设置 → FAB」，四个块的位置才可预测。
27. **浮动胶囊的前提是页面底色比它深一档**。胶囊纯白、页面也纯白时，阴影在 `#ffffff` 上几乎不可见，只剩一圈描边，看起来是描边横条而不是浮层。内容区改用 `#fafafa`（`theme.color.bgSubtle`）、行保持透明，差一档灰就足够。另外导航层要绝对定位，参与布局会把内容区压掉一条，列表就没法从胶囊后面滚过去。

28. **浮动胶囊里的按钮到底是「上浮」还是「内嵌」，决定了两套算法**。做「上浮」时按钮总高 = 舱内高度 + fabLift，改大 fab 只会让它盖住胶囊；改成「内嵌」后 fab 就是全部高度，只需保证 `0.7 × 胶囊 < fab < 0.85 × 胶囊`。两种形态的居中方式也不同：上浮靠 `top: -fabLift`，内嵌靠 `top:0 + bottom:0 + justifyContent:'center'`——只写 top:0 会让按钮贴着胶囊顶边而不是居中。
29. **头部容器有 `overflow: hidden`，弹出的菜单不能挂在它里面**。渐变要裁在头部圆角内，所以根节点设了 overflow hidden；账号菜单从头部下沿伸出会被直接剪掉。用 `Modal` 渲染，位置靠 `insets.top + HEADER_HEIGHT` 自己算。
30. **浅色底上的头像文字必须显式翻色**。账号菜单里「当前账号」的头像用浅色底表示选中，但文字颜色沿用了深色菜单的 `onDark`，实测白底白字——看起来像头像没加载出来。同一组件里换底色时必须同时换文字色。

31. **圆角不能参与透明度动画**。头部在动画层之外（固定不动），内容层在动画层内做 `opacity` 淡入淡出；内容层的圆角压住头部 20dp，这 20dp 在 0.5 透明度下会与深色头部混合，肉眼看到「弧形区域闪一下灰」。修法是把圆角单独画一层静态底（位置、圆角、底色都固定，不参与动画），上层内容以同底色覆盖它，过渡时露出的就是这层灰底。逐帧采样：修复前该区域亮度会掉到约 150（245 与 57 的中值），修复后稳定在 244–251。
32. **负 margin 上叠要小心父级的 `overflow: hidden`**。内容层用 `marginTop: -20` 压住头部来实现圆角层次时，给父级加 `overflow: hidden` 会把被叠上去的那 20dp 连同圆角一起裁掉，顶部退回成一条硬边。反过来，如果把头部本身加高 20dp 来「让出空间」，多出的深色条会出现在名字下面，看起来像标题区多了一块「下巴」。

33. **鸿蒙有 ToastAndroid 原生模块，但 JS 侧没有对应实现**。RNOH 的 `RNOHCorePackage` 注册了 `ToastAndroidTurboModule`（NAME = `ToastAndroid`，内部调 `promptAction.showToast`），但 `@react-native-oh/react-native-harmony` 的 `Libraries/Components/ToastAndroid/` 只有 `.android.js` / `.ios.js` / `ToastAndroidFallback.js`，没有 `.harmony.js`。在鸿蒙上 `import { ToastAndroid } from 'react-native'` 会落到 fallback（只 `console.warn`），表现为「调用成功但什么也不显示」。绕开方式：`TurboModuleRegistry.get('ToastAndroid')` 直接取原生模块，传毫秒时长（RNOH 把 duration 原样交给 `promptAction`）。注意 `Platform.OS` 在鸿蒙是 `'harmony'`，而 TS 类型里没有这个值，比较前要先取成 `string`。
34. **`ToastAndroid` 在非 Android 平台也存在**（是个只 warn 的 fallback），所以「能不能用」必须靠 `Platform.OS` 判断，不能靠 `typeof ToastAndroid.show === 'function'`。

35. **`/api/v1/me` 有头像，但只有部分账号有**。响应里是下划线风格的 `avatar_url`（例如 `https://auth.chaitin.net/avatar/<hash>?l=<ts>`），走 SSO 的账号才有，自建服务器上的本地账号不返回这个字段。文档里列的是 `{id,name,email,role,status,joined_at,last_login_at}`，漏了它——照文档实现就会以为「没有头像可用」。
36. **老凭据不会自己长出 `avatarUrl`**。头像字段是后加的，升级前登录的会话里没有它，界面会一直显示姓名首字。要在 `restore()` 之后后台补一次 `/me`（`refreshProfile`），把姓名/邮箱/头像同步进会话并落盘；不能阻塞冷启动，失败要静默忽略。判断「资料是否变化」时把 `avatarUrl` 也算进去，但**覆盖时用 `undefined` 而不是「有值才写」**——头像可能是被用户主动删掉的。

37. **通用操作图标统一使用 Lucide SVG**。`src/ui/Icon.tsx` 是唯一入口，替代原来的 View 几何与图标字体；设备系统与模型品牌图标独立保留。图标颜色读取当前主题，尺寸跟随应用显示比例，无障碍标签由图标或外层操作按语义提供。
38. **鸿蒙图标复用现有 SVG 适配**。Lucide 使用 `react-native-svg`，由现有 Metro / RNOH 配置解析到鸿蒙实现；不再通过 `fontResourceByFontFamily` 注册图标字体。
39. **Metro 要逐个导入 Lucide 图标**。使用公开的 `lucide-react-native/icons/<name>` 子路径，避免通过整库入口拉入所有图标。HeroUI 的图标槽位通过 children 使用同一组件，保留搜索、清空和列表项原有行为。

40. **鸿蒙扫码别用 cameraPicker 自己识别，直接用 ScanKit**。最初实现绕开了 `@kit.ScanKit`，理由是「ScanKit 是闭源 Kit，OpenHarmony SDK 里没有声明，编译不过」。这个判断是错的：工具链的 `sdk/default/hms/ets/kits/@kit.ScanKit.d.ts` 存在，起始版本 4.1.0(11) 也被 `compatibleSdkVersion 6.0.0(20)` 覆盖。而 `scanBarcode.startScanForResult` 的 API 文档第一句就是「系统级相机权限已预授予，**不需要再申请相机权限**」，识别、对焦、闪光灯、相册选图全由系统页处理，返回 `originalValue` 即二维码原文。绕开它的代价是自己拼「拍照 → 解码 → jsQR」三段各有静默失败点，见下面第 41 条。

41. **cameraPicker + Image Kit + jsQR 这条兜底链有三处静默失败**（现在只在 ScanKit 不可用的设备上才会走到）。`MonkeyQrScannerTurboModule` 里三处各有一个坑，叠起来的表现就是「拍完照片回到界面，没有任何反应」：
    - **解码路径不能传 `resultUri`。** `image.createImageSource(uri)` 的 API 文档写的是「图片路径，当前仅支持应用沙箱路径」，示例是 `context.filesDir + "/test.jpg"`。而 `picker` 返回的 `resultUri`（也就等于我们传进去的 `saveUri`）是 `file://<bundle>/data/storage/...` 形式，传给 `createImageSource` 会返回 `undefined` 而不是抛错，紧接着 `source.createPixelMap` 就抛异常。我们自己知道落盘路径，直接用沙盒路径解码，不要绕回 uri。
    - **行跨距不能照抄 `ImageInfo.stride`。** `readPixelsToBuffer` 的文档写明「缓冲区内像素的格式与 PixelMap 相同，**不包含内存对齐填充字节**」，缓冲区大小取 `getPixelBytesNumber()`；而 `ImageInfo.stride` 是 PixelMap 内部布局的行跨距，可能带行末填充。把带填充的 stride 交给 JS、缓冲区里却是紧密数据，JS 按行切一遍就把每一行都错位，二维码整体歪斜，jsQR 一个都解不出来。用真实位图复现过：紧密数据 + `stride = width*4+16` → `null`；正确 stride → 解出内容。稳妥写法是用 `getPixelBytesNumber()` 与 `getBytesNumberPerRow()` 的数值关系判定实际布局，两种都能交对。
    - **失败不能被吞成「用户取消」。** 原生原来把「拍照失败」「读不出像素」「jsQR 解不出来」全部 `resolve(null)`，而界面把 `null` 当成用户主动取消，于是直接 `return`——不报错、不提示、不留日志。现在原生按 `decode_failed` / `picker_failed` / `camera_denied` 分别 reject，JS 侧 `decodeFrame` 返回 `null` 时抛 `QR_NOT_FOUND`，界面才能区分「取消」「没对准」和「真失败」。
    - 附带两点：拍照原图是 12MP 量级，原样送到 JS 是几十 MB 并且 jsQR 全图扫描很慢，解码时按最长边 1280 降采样；jsQR 本身对 90°/180°/270° 旋转都能解（实测三种都能出结果），不需要为 EXIF 方向额外补旋转。

42. **「暂时无法打开相机」这条文案会骗人**。界面把 `qrFailureCode` 认不出的错误统一落到 `QR_UNAVAILABLE`，文案却是「暂时无法打开相机」。于是「拍照没完成」「像素读不出来」都显示成打不开相机，而相机明明已经开了。现在 `picker_failed` / `decode_failed` 归到 `QR_SCAN_FAILED`（提示「这次没能读出二维码，请再试一次」），`QR_NOT_FOUND` 单独一档（提示放正靠近重拍），`QR_UNAVAILABLE` 只留给「本端根本没有扫码实现」。

---

## 10. 客户端信息上报（App → 控制面）

App 只做一件事：把自己登记成一台 `mobile` 设备，让后台的客户端列表里能看到它（机型、系统、客户端版本）。会话与轮次**不上报**，理由见 10.4。

### 10.1 接口

| 请求 | 限流 | 关键约束 |
| --- | --- | --- |
| `PUT /api/v1/endpoints/{machine_id}` | 100 次/小时 | 每次全量字段；`client_type` 固定小写 `mobile`；限流命中返回 429 + `Retry-After` |

响应是设备对象（`machine_id` / `client_type` / `status` / `online` 等），App 只用到其中三项打日志。

### 10.2 字段的来源

| 字段 | 来源 |
| --- | --- |
| `machine_id` | App 首次启动生成 UUID 并落盘（`src/lib/endpoint-id.ts`），与桌面端完全独立 |
| `platform` | `ios` / `android` / `harmonyos`，全部小写 |
| `os_version` / `arch` / `device_name` | 见 10.3；这三项是服务端必填（`internal/endpoint/register.go` 的 `text()` 拒空串） |
| `runtime_version` / `engine_version` | 固定 `-`：App 既不是执行端也不内嵌引擎，没有这两个值 |
| `client_version` / `client_name` / `channel` | `src/config.ts`；渠道按平台取 `appstore` / `playstore` / `appgallery` |

**每次 PUT 必须全量发送**。服务端用 `ON CONFLICT DO UPDATE SET client_type = EXCLUDED.client_type`，少传一个字段就会把库里已有的值覆盖成 NULL，后台立刻显示成 `unknown`。

### 10.3 鸿蒙与 Android 的原生信息

RN 的 `Platform` 常量给不全这两项，所以各有一个同名 TurboModule `MonkeyDeviceInfo`：

- **鸿蒙**（`harmony/entry/src/main/ets/deviceinfo/`）：`Platform.OS` 是 `'harmony'`，`Platform.Version` 只给 `osFullName`（`OpenHarmony 5.0`），拿不到「关于本机」显示的版本。取值顺序对齐桌面端 `apps/desktop/src/main/os-info.ts`：

  | 字段 | 取值顺序 |
  | --- | --- |
  | os_version | `displayVersion` 解析出 `6.1.0.135 SP57` → `distributionOSVersion` → `incrementalVersion` → `osFullName` |
  | device_name | DeviceManager 本地名 → `marketName`（出厂传播名） → `productModel` → `brand` |
  | arch | `deviceInfo.abiList` 的第一个 |

  `getLocalDeviceName()` 的 ArkTS 声明要 `DISTRIBUTED_DATASYNC`（user_grant），未授权抛 201；桌面端走 NDK、只要 `READ_LOCAL_DEVICE_NAME`。这里静默回退到传播名，不为一个设备名申请运行时权限。

- **Android**（`android/.../DeviceInfoModule.kt`）：`Build.SUPPORTED_ABIS[0]` 给 `arm64-v8a`，`Build.VERSION.RELEASE` 给 `13`。`Platform.constants` 里没有 ABI，而服务端把 `arch` 当必填。

### 10.4 为什么不上报会话与轮次

三条都是服务端侧的硬约束，App 改不出来：

1. `internal/identity/principal.go:77` 禁止 `monkeyai-mobile` 申请 `session:report`，传了返回 `invalid_scope`。
2. `internal/endpoint/execution.go` 的 `AuthenticateHost` 只在 token **没有任何 scope** 时才放行未认证写入；一旦带了 scope 却没有 `session:report`，直接 403 `permission_denied`。App 的控制功能（取票、ACP、模型目录）离不开 `device:connect` 等 scope，所以拿不到「既能控设备又能报会话」的 token。
3. 即使前两条放开，`ensureLocked` / `postTurns` 都要求 `row.device_id == machine_id`；手机看到的会话 `device_id` 属于电脑，报上去 409 `not_host`。而且轮次会和电脑自己的 cursor 撞 `report_conflict`。

手机上跑不了会话（执行端是电脑），所以 App 也没有「自己托管的会话」可报。要恢复上报，得先由服务端定归属规则：要么允许 mobile 未认证写入且只报快照，要么明确手机与电脑谁来报轮次。

### 10.5 将来要接会话上报时，服务端的真实 schema

已经用服务端自己的 `validateBatch` / `validateSessionInput` 跑通过一份 App 侧 JSON，关键约束记在这里，免得重新踩：

**`PUT /api/v1/sessions/{id}`**
- `state_seq`（≥0）、`started_at`、`session_type`、`client.{type,machine_id,version}` 必填
- `client.type` 只认 `desktop|web|extension|mobile|runtime|unknown`
- `mode` 只认 `default|plan|auto|bypassPermissions`；`workspace_kind` 只认 `chat|project|folder`
- `model_id` 按 **UUID** 校验，ACP 回的模型标识（`deepseek-chat`）不能直接传，形状不对就别发

**`POST /api/v1/sessions/{id}/turns?after_turn=N`**
- 请求体要有 `snapshots`，即使为空也要带 `{snapshot_id, items: []}`；空列表的 id 只能是 `sha256("[]")` = `sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945`
- 每轮必带 `resources_snapshot_id`（引用上面那份）、`input: {kind}`、`ended_at`
- `stop_reason` 只认 `complete|interrupted|error|max_turns|output_limit|unknown`；ACP 的 `end_turn` 要映射成 `complete`
- `turn_index` 必须从「服务端已确认位置 + 1」**连续**递增；`after_turn` 与服务端不一致回 409 `cursor_mismatch`，`references.acked_turn` 里给真实位置
- 响应 `snapshots_acked` 是**快照 id 字符串数组**，不是序号

### 10.6 代码位置

- `src/lib/endpoint-id.ts`：安装级 `machine_id`
- `src/lib/client-info.ts`：平台 → 注册字段；非 iOS/Android/鸿蒙返回 `null`（不上报）
- `src/lib/android-device-info.ts` / `src/lib/harmony-device-info.ts`：向原生模块要 ABI、机型、系统版本
- `src/api/client-report.ts`：注册接口、字段归一与请求体上限
- `src/report/reporter.ts`：编排（何时注册、同账号去重、重试与冷却）
- `App.tsx` 的 `wireSources`：登录后 `configure`，退出时 `reset`
- 原生模块：`android/.../DeviceInfoModule.kt`、`harmony/entry/src/main/ets/deviceinfo/`

### 10.7 失败处理

| 情况 | 行为 |
| --- | --- |
| 网络错误 / 5xx | 指数退避重试，最多 3 次 |
| 429 | 按 `Retry-After` 等待后重试 |
| 400 / 403 | 不重试（字段错了或权限不够，重发无意义） |
| 全部失败 | 进入 60 秒冷却，期间不再打接口；下次登录或状态变化再试 |

注册失败不影响 App 任何功能：上报是旁路能力。

---

## 11. 参考

- 协议与结构体：[REMOTE-DEVICE-CONNECT-RESEARCH.md](REMOTE-DEVICE-CONNECT-RESEARCH.md)
- 实施笔记：本文
- 可复用测试：`tests/`
- 手工联调脚本：`tests/manual/`

## 设备注册接口返回 503 时的处理

`PUT /api/v1/endpoints/{machine_id}` 是旁路能力：失败不影响登录、ACP 连接与任务执行，
唯一后果是这台设备在服务端列表里缺 `client_type` 等字段。

服务端对该接口返回 `503 service_unavailable` 时：

- **不重试**：服务端这个能力本身没准备好，再撞三次只是多三次请求。
  （`src/report/reporter.ts` 的 `shouldRetry` 把 503 与 400/403 归为同一类）
- **日志降级**：HTTP 层与上报层都从 `warn` 降到 `info`。
  否则终端 Console 会出现三条红色/黄色提示，看起来像一次真实故障。
  （`requestJson` 的 `quietFailure` 选项，只对 503 生效；
  400/401/403 仍按 `warn` 打——那些是真问题，藏起来会丢排查线索）
- **冷却后仍会重试**：不是永久放弃，`RETRY_COOLDOWN_MS` 之后下次状态变化自然再试。
