# Desktop 设计资源接入实施说明（respub + MonkeyAI 双源）

本文是 Desktop 侧的完整实施文档，包含接口契约、数据结构、路径规则、目录命名、改造点、测试和验收。按本文实现后，Desktop 可以从 respub hub 或当前 MonkeyAI 服务端获取模板、设计系统、视觉风格、设计方向与 taxonomy，并完成资源物化。

本文不依赖仓库外的文件或路径。所需测试夹具由上游以 ZIP 交付，复制到 `apps/design-provider/test/fixtures/design-contract/v1/`，校验其中的 `SHA256SUMS` 后离线使用。

---

## 1. 范围

### 1.1 目标

- 设计资源目录、详情、下载、媒体、taxonomy 全部走远程服务，不再以仓库内置 JSON 作为新选择的来源。
- 支持两个来源，接口结构一致，只替换 base 和认证：
  - respub hub
  - 当前 MonkeyAI 服务端（本地导入快照）
- 资源身份、快照和内容摘要可校验；版本变化时明确报错，不静默替换。
- respub 不可用时，可按同一内容摘要回退到 MonkeyAI 本地快照。
- 媒体使用服务端返回的完整地址 + 短期 token。

### 1.2 非目标

- 不修改 AI 图片/视频生成网关。
- 不实现 respub 的同步、发布、管理台。
- 不实现 MonkeyAI 的导入、JWT 签发和服务端存储。
- 不删除仓库内置的设计资源文件（`design-styles.json`、`design-systems.json`、`design-system-packages.json`、`apps/web/public/design-styles/*`）；它们不再作为新选择的目录来源，但旧会话仍可能引用。
- 不新增 direction 的用户任务选择入口；接口层必须能读取 direction。

### 1.3 前置

- MonkeyAI 服务端已提供控制面 `GET {monkeyaiServerUrl}/api/v1/design-resources/config` 与 `POST {monkeyaiServerUrl}/api/v1/design-resources/token`。
- respub hub 已提供 `/api/design/...` 设计 API。
- 两台服务端返回的资源字段遵循本文第 6 节。

---

## 2. 术语与 base

| 术语 | 含义 |
| --- | --- |
| hub | respub，公开 base；本文示例统一使用 `https://hub.monkeycode-ai.com/api/design` |
| 本地 | 当前 MonkeyAI 服务端，base 示例为 `https://demo.monkeycode-ai.com/api/v1/design-resources` |
| source | `respub` 或 `monkeyai` |
| publisherId | respub 部署生成的持久发布者 UUID，MonkeyAI 导入后原样保存 |
| snapshot | 某个来源的一次目录版本 |
| ref | 用户选择的资源身份：publisher + kind + catalog_id + version + digest |

> **参照地址：** 本文出现的 `https://hub.monkeycode-ai.com/api/design` 与 `https://demo.monkeycode-ai.com/api/v1/design-resources` 仅用于示例和联调参照。hub 默认使用内置 base（与协议常量一致）；只有探测失败、改走服务端目录时，资源请求才以 `config.monkeyai.base_url` 返回的值为准。不得从域名推导路径后缀或假设协议固定。

### 2.1 重要规则

1. `config.respub.base_url` 和 `config.monkeyai.base_url` 都是**完整 base**，包含路径前缀，不是裸域名。
2. Desktop **不得**根据域名自行拼接资源路径 `/api/design` 或 `/api/v1/design-resources/...`。唯一例外是 §3.1 的 config 与 §3.2 的 token：它们固定拼 `/api/v1/design-resources/config`、`/api/v1/design-resources/token`，因为此时还没有可用的 `base_url`。
3. 协议由服务端下发决定，允许 `http` 和 `https`；Desktop 不强制 https，也不升级协议。设计资源只在 Electron 渲染进程加载，不需要处理公网 https 页面的 mixed-content 场景。
4. base 必须是绝对 URL，带非空 path，无 userinfo、query、fragment。尾斜杠只做归一化。
5. 资源请求 URL = `trimTrailingSlash(base) + "/" + relativePathWithoutLeadingSlash`，保留 base 的 path。
   - 正确：`https://hub.monkeycode-ai.com/api/design` + `/catalog/snapshot` → `https://hub.monkeycode-ai.com/api/design/catalog/snapshot`
   - 错误：`new URL('/catalog/snapshot', base)`（会丢弃 `/api/design`）
6. trusted 检查分两层：请求 origin 必须等于 base 的 origin；请求 pathname 必须以 base 的 path 为前缀。
7. **config、token 与资源请求的 URL 来源不同，不能混用**：
   - `config` 是固定路径请求：`{monkeyaiServerUrl}/api/v1/design-resources/config`。此时还没拿到 `base_url`，必须用固定路径，否则形成循环依赖。
   - `token` 也用固定路径：`{monkeyaiServerUrl}/api/v1/design-resources/token`。它不读 config，否则服务端没部署 config 时连 hub token 都签不出来。
   - 拿到 config 之后，全部资源请求用 `config.monkeyai.base_url` 拼接：`{config.monkeyai.base_url}/catalog/...`。
   - `monkeyaiServerUrl` 是当前登录账号的服务端地址（runtime 已有），`config.monkeyai.base_url` 由服务端返回，两者都可能被部署改写，但只有后者用于资源请求。
   - `respub.base_url` 只用于 hub 请求，与上述两者互不推导。
8. 控制面请求走 runtime 的现有认证（OAuth/MachineID），**不经过** §5.2 的资源桥接；桥接只代理 catalog JSON/ZIP。

### 2.2 路径映射

| 用途 | 相对后缀（hub 与本地相同） |
| --- | --- |
| snapshot | `/catalog/snapshot` |
| 列表 | `/catalog/templates`、`/catalog/design-systems`、`/catalog/styles`、`/catalog/directions` |
| 详情 | `/catalog/{kind}/{id}` |
| 模板下载 | `/catalog/templates/{id}/download` |
| 系统下载 | `/design-systems/{id}/download`（不在 `/catalog` 下） |
| 媒体 | `/catalog/previews/{id}/{path}`、`/catalog/style-assets/{id}/{path}` |
| taxonomy | `/catalog/taxonomy` |
| 控制面 config | 固定 `{monkeyaiServerUrl}/api/v1/design-resources/config` |
| 控制面 token | 固定 `{monkeyaiServerUrl}/api/v1/design-resources/token` |

`config` 必须用固定路径，因为它的作用就是返回 `base_url`。`token` 同样用固定路径：它要在读取 config 之前就能签发 hub token。三者与资源请求的来源区别：

| 变量 | 来源 | 用途 |
| --- | --- | --- |
| `monkeyaiServerUrl` | 当前账号的服务端地址（runtime 已有） | 拼 `/api/v1/design-resources/config` 与 `/token` |
| `config.monkeyai.base_url` | config 响应 | catalog 全部资源请求、桥接目标 |
| `config.respub.base_url` | config 响应 | 部署信息；客户端固定先试内置 hub base，不据此改写请求地址 |

`{id}` 是 `catalog_id`，允许点号、冒号、`source:` 前缀，写入 URL 时按单个路径段编码（`encodeURIComponent`）。媒体 `{path}` 按 `/` 拆段后逐段编码。

### 2.3 取源顺序

1. `POST {monkeyaiServerUrl}/api/v1/design-resources/token`，`target=respub`。
2. 用这把 token 探测内置 hub base 的 `/catalog/snapshot`；成功就用 hub，不请求 `config`。
3. hub 不可用（网络、超时、5xx、404、401/403、非 JSON）才 `GET /api/v1/design-resources/config`，改用 `monkeyai.base_url` 与服务端快照，并按 `target=monkeyai-media` 申请本地媒体 token。
4. 本地也不可用时使用内置资源。
5. 只有签发 token 本身是账号问题（未登录/无权限）才直接报错，不做第 3 步。

---

## 3. 控制面协议

### 3.1 `GET {monkeyaiServerUrl}/api/v1/design-resources/config`

鉴权：MonkeyAI 现有登录/Agent 认证。Desktop 通过 runtime 获取，不直接持有 OAuth。

**config 与 token 都用固定路径**：URL 用当前账号的 `monkeyaiServerUrl` 加固定后缀，不能使用任何来自 config 的 `base_url`（此时尚未获得），也不能从 `respub.base_url` 推导。

响应 200：

```ts
export interface DesignResourcesConfig {
  schema_version: 1
  publisher_id?: string
  respub: { base_url: string } | null
  monkeyai: {
    base_url: string
    available: boolean
    snapshot: {
      publisher_id: string
      release_id: string
      schema_version: 1
      digest_schema: 'design-content-v1'
    } | null
  }
}
```

语义：

- `respub: null` 表示未配置 hub，只使用本地渠道。
- `monkeyai.available=false` 表示尚未导入本地快照；`snapshot=null`。
- 顶层 `publisher_id` 可能缺失（服务端 `omitempty`），按来源取校验基准：
  - respub 来源：使用顶层 `publisher_id`；缺失时无法校验 hub 快照发布者，必须视为配置不完整并拒绝使用 respub，不得跳过校验。
  - monkeyai 来源：使用 `monkeyai.snapshot.publisher_id`，不依赖顶层字段。
- 响应中没有任何 secret；Desktop 不得缓存 secret。
- 响应应 `Cache-Control: no-store`；Desktop 每次启动或切账号重新获取，可做短时内存缓存。

### 3.2 `POST {monkeyaiServerUrl}/api/v1/design-resources/token`

请求：

```ts
export interface DesignTokenRequest {
  machine_id: string
  target: 'respub' | 'monkeyai-media'
}
```

响应：

```ts
export interface DesignShortToken {
  token: string
  expires_at: string // RFC3339
}
```

规则：

- 路径为固定控制面路径 `{monkeyaiServerUrl}/api/v1/design-resources/token`；它**不依赖** config，因此 hub token 可以在读取任何服务端设计资源配置之前签发。也不要使用 `respub.base_url` 拼接。
- 客户端顺序固定为：先要 token 探测内置 hub；hub 不可用（网络、超时、5xx、404、401/403、非 JSON）才读 config 获取 `monkeyai.base_url` 与本地媒体 token。只有签发 token 本身返回未登录/无权限时才直接报错。
- `machine_id` 用 runtime 当前设备标识（`runtime.opts.MachineID`），不能由 Web 指定。
- `target=respub`：用于 hub 的 JSON/ZIP/媒体。
- `target=monkeyai-media`：仅用于本地媒体；不能访问 hub。
- token 只保存在 runtime/provider 内存，提前 30 秒刷新，同目标刷新做 singleflight。
- token 不得写入日志、任务文件、持久 ref、ZIP 或会话存储。

JWT 内容（Desktop 只消费，不签发）：

```json
{
  "iss": "monkeyai",
  "aud": "respub-design",
  "instance_id": "<部署实例ID>",
  "client_id": "<设备 MachineID>",
  "iat": 1792108800,
  "exp": 1792109400
}
```

三类名称不要混淆：

| 名称 | 位置 | 值 |
| --- | --- | --- |
| `target` 参数 | token 请求体 | `respub` / `monkeyai-media` |
| hub token audience | JWT `aud` | `respub-design` |
| 本地媒体 token audience | JWT `aud` | `monkeyai-design-media` |
| 本地媒体签名密钥 | 服务端配置 | `MONKEYAI_DESIGN_MEDIA_JWT_SECRET` |

Desktop 不解析本地媒体 JWT 内容，只把 token 作为 query 参数使用。不要根据 `target` 值推断 audience，也不要把 hub token 当作本地媒体 token。

---

## 4. 协议类型（`packages/protocol`）

新增或扩展：

```ts
export interface DesignResourceSource {
  kind: 'respub' | 'monkeyai'
  baseUrl: string   // 完整 base，不含尾斜杠
  publisherId: string
}

export interface DesignResourceSnapshot {
  source: DesignResourceSource
  // hub 使用 revision；本地使用 releaseId
  revision?: string
  releaseId?: string
  schemaVersion: 1
  digestSchema: 'design-content-v1'
}

// snapshot 参数固定值：
// hub:  `current:<revision>`
// 本地: `release:<releaseId>`
export type DesignSnapshotParameter = string

export interface DesignResourceRef {
  kind: 'template' | 'design-system' | 'style' | 'direction'
  id: string           // catalog_id
  version: DesignSnapshotParameter
  digest: string       // sha256:<64位小写hex>
  publisherId: string  // 新增；旧 ref 缺省时按当前 source 补
}

export interface DesignCatalogItem {
  ref: DesignResourceRef
  name: string
  description: string
  // 仅内存展示，禁止序列化进 ref / 任务文件 / 会话存储
  previewUrl?: string
  previewVideoUrl?: string
  previewWidth?: number
  previewHeight?: number
  examplePrompt?: string
  category?: string
  context?: string
  colors?: string[]
  capabilities?: string[]
  recommended?: boolean
  localizedTitle?: Record<string, string>
  localizedDescription?: Record<string, string>
  localizedLabel?: Record<string, string>
  prompt?: unknown
  tokens?: unknown
  files?: DesignFileRef[]
  downloadUrl?: string
  templateKind?: 'bundle' | 'prompt'
  downloadable?: boolean
  hasSkill?: boolean
  skillPath?: string
}

export interface DesignFileRef {
  path: string
  sha256: string
  size: number
  mime: string
  role?: string
}

export interface DesignTaxonomy {
  modes: DesignTaxonomyTerm[]
  categories: DesignTaxonomyTerm[]
  mode_categories: { mode_id: string; category_id: string }[]
  resource_categories: { kind: string; id: string; mode_id: string; category_id: string }[]
}

export interface DesignTaxonomyTerm {
  id: string
  name: string
  localizedName: Record<string, string>
  parent_id?: string
  count: number
  provenance?: {
    source_id: string
    upstream_id: string
    upstream_digest?: string
    upstream_asset_snapshot_id?: string
    upstream_url?: string
  }
}
```

兼容要求：

- 旧 ref（无 `publisherId`）仍可读取已物化会话；读取时从当前 source 补 publisher，仅用于展示/校验，不改写旧数据。
- 序列化 ref 时只允许 `kind/id/version/digest/publisherId`，拒绝 token、签名 URL、baseUrl 之外的任何凭据。

新增 ACP 方法（方法名，不是 HTTP 路径）：

```text
_monkeyai/design/resources/config
_monkeyai/design/resources/token
```

UI MCP 工具：

```text
design_resource_media
```

输入：资源 ref + 媒体 path + 是否刷新。输出：`{ url, expires_at }`，不得把原始 token 作为独立字段返回。同步更新 `methods_table.go`（由 `scripts/gen-go-methods.mjs` 生成，禁止手改生成文件）。

---

## 5. runtime 改造

### 5.1 配置与令牌

新增 `apps/runtime/internal/controlplane/design.go`：

- `Config(ctx)`：调用 `GET {monkeyaiServerUrl}/api/v1/design-resources/config`，使用现有 ServerURL 与 OAuth，不能依赖尚未取得的 `base_url`。
- `Token(ctx, target, refresh)`：调用 `POST {monkeyaiServerUrl}/api/v1/design-resources/token`，**不读 config**；body 中 `machine_id` 取 `runtime.opts.MachineID`。
- 资源请求使用 config 返回的 `monkeyai.base_url`；不得再用 ServerURL 手工拼资源路径，也不从 `respub.base_url` 推导。
- 内存缓存 token，提前 30 秒刷新；同 target 并发刷新合并。
- 切账号/退出登录：取消在途请求、清空 config 与 token 缓存；迟到的旧响应必须丢弃，不能写入新账号状态。
- 不缓存 secret（Desktop 不接触）。

### 5.2 本地资源桥接

design-provider 没有 MonkeyAI OAuth，需要通过 runtime 本机 HTTP 桥接访问本地资源。

要求：

- 挂在 httpserver 的 Host/Origin 与本机 Bearer 校验之后。
- 只接受 `GET`/`HEAD`。
- 只代理 JSON/ZIP，不代理媒体；媒体由渲染进程或 design-provider 直连带 query token 的地址。
- 只允许路径：
  - `/catalog/snapshot`
  - `/catalog/templates`
  - `/catalog/design-systems`
  - `/catalog/styles`
  - `/catalog/directions`
  - `/catalog/taxonomy`
  - `/catalog/{kind}/{id}`，其中 `kind ∈ {templates, design-systems, styles, directions}`，其他值一律 404，不做通配
  - `/catalog/templates/{id}/download`
  - `/design-systems/{id}/download`
- 明确拒绝 `/catalog/previews/*`、`/catalog/style-assets/*`、`/config`、`/token`、`/openapi/*` 以及任何其他路径。
- 不接受调用方通过 query 指定任意目标地址；目标固定为 config 返回的 `monkeyai.base_url`。
- 不透传调用方的 `Authorization`，由 runtime 注入当前 OAuth。
- 透传响应状态、`Content-Type`、`Content-Length`、`Range`、`Content-Range`、`ETag`、`Last-Modified`、`Cache-Control`、`Accept-Ranges`；过滤 `Set-Cookie`。
- 拒绝跨域重定向。
- 限制：JSON 4 MiB、ZIP 100 MiB；目录 20 秒、ZIP 60 秒超时。
- 非 2xx 返回结构化错误，不把原始 HTML/鉴权正文透出。

### 5.3 生命周期

- 应用退出、账号切换、服务端地址变化：关闭桥接中的流、取消请求、清缓存。
- 设计 provider 崩溃重启后重新获取 config/token，不复用旧账号 token。

---

## 6. 服务端响应契约（Desktop 解析依据）

所有 JSON 成功信封：

```json
{"code":0,"message":"","data":...}
```

错误信封：

```json
{"code":"<string>","message":"<文本>","data":null}
```

### 6.1 `GET /catalog/snapshot`

hub 示例：

```json
{"code":0,"message":"","data":{"publisher_id":"2de5ff13-0471-430e-9b95-0f0c89899408","revision":"<64位小写hex>","schema_version":1,"digest_schema":"design-content-v1"}}
```

本地示例：

```json
{"code":0,"message":"","data":{"publisher_id":"2de5ff13-0471-430e-9b95-0f0c89899408","release_id":"70000000-0000-0000-0000-000000000001","schema_version":1,"digest_schema":"design-content-v1"}}
```

Desktop 必须校验：

- `publisher_id` 等于 config 中的 `publisher_id`（本地则是 config.monkeyai.snapshot.publisher_id）；respub 来源缺少顶层 `publisher_id` 时按 §3.1 拒绝，不跳过校验。
- `schema_version === 1`、`digest_schema === 'design-content-v1'`。
- hub 必须有 64 位小写 hex `revision`；本地必须有 `release_id`。
- 固定参数 = `current:<revision>` 或 `release:<releaseId>`。

hub 除 current 外还接受历史 `release:<UUID>`，仅用于读取旧发布。Desktop 不使用它，只用 `current:<revision>`；本地只用 `release:<source_release_id>`。

### 6.2 列表

请求参数：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `page` | int ≥1 | 1 | 从 1 开始 |
| `page_size` | int 1..100 | 20 | 超过 100 按 100 |
| `q` | string | 空 | 服务端文本搜索 |
| `mode` | string | 空 | 仅模板；限定 ID 或原始 ID |
| `category` | string | 空 | 模板/系统/风格 |
| `template_kind` | string | 空 | `bundle` 或 `prompt` |
| `context` | string | 空 | 仅风格 |
| `variant` | string | 空 | 仅风格 |
| `recommended` | `true`/`false` | 空 | 仅风格 |
| `snapshot` | string | 空 | 固定版本；省略读 current |
| `publisher_id` | string | 空 | 校验发布者 |

响应：

```ts
export interface DesignPage<T> {
  items: T[]
  total: number
  page: number
  page_size: number
  total_pages: number
  asset_snapshot_id: string
}
```

各类型 item（服务端 snake_case，Desktop 转 camelCase 并使用）：

| kind | 字段 |
| --- | --- |
| template | `id, template_kind, downloadable, has_skill, content_digest, asset_snapshot_id, name, localizedName, description, localizedDescription, mode, category, preview_url, card_preview` |
| design-system | `id, content_digest, asset_snapshot_id, name, description, category, colors, capabilities, preview_url` |
| style | `id, content_digest, asset_snapshot_id, context, slug, title, description, variant, category, preview_url, recommended, localizedTitle, localizedDescription` |
| direction | `id, content_digest, asset_snapshot_id, label, localizedLabel, prompt, localizedPrompt, tokens` |

模板列表不出现 `localizedPrompt`、`examplePrompt`、`skillPath`、`files`、`content`、`metadata`。系统列表不出现 `content`、`metadata`、`files`。

预览字段映射：

- `preview_url` → `previewUrl`，原样使用服务端完整地址。
- `card_preview` 是对象，可能含 `poster_url`、`video_url`、`width`、`height`、`type`：
  - 有 `video_url` 时映射为 `previewVideoUrl`，`poster_url` 作为视频 poster；
  - 仅有 `path`/`url` 时按图片处理；
  - 字段缺失时为 `undefined`，不要拼本地 `/design-styles/`。
- `previewWidth`/`previewHeight` 取 `card_preview.width/height`（若存在）。
- 预览 URL 只放内存，序列化 ref 时丢弃。

### 6.3 详情

请求：`?snapshot=...&publisher_id=...&content_digest=...`（`content_digest` 可选，带则校验）。

模板详情追加：

```ts
localizedPrompt: Record<string, string> // 完整文本
examplePrompt: string
skillPath: string
files: DesignFileRef[]
download: { url: string } | null
download_url?: string
```

系统详情追加：

```ts
content: string
metadata?: unknown
files: DesignFileRef[]
download_url?: string
```

风格详情追加：`files: DesignFileRef[]`。

方向详情：列表字段即完整业务字段。

详情字段注意：

- `download` 只存在于模板详情；系统详情只有 `download_url`，风格与方向详情没有下载字段。Desktop 必须同时处理 `download=null`、`download={url}` 和字段缺失三种形态。
- `download_url` 由服务端构造，**必须原样使用**，不得重新拼接或改写其 query（服务端示例中的 `snapshot` 形态与 §6.1 的 `release:<id>` 写法可能不同；客户端不要按自己的规则重建 URL）。只在发请求前校验它位于当前来源 base 之下。
- 下载请求可附带 `content_digest`；与目标资源摘要不一致时服务端返回 409，Desktop 应利用它做二次校验。
- `content_digest` 必须与 ref 中的 digest 一致；不一致按 409 处理。
- `asset_snapshot_id` 必须等于本次请求的 `snapshot` 参数；否则视为版本错乱。
- `files[].sha256` 用于下载后逐文件校验，`size` 用于上限判断，`role` 仅作展示/分类。

### 6.4 媒体与下载

- 媒体 URL 已由服务端生成完整地址，包含 `snapshot`、`publisher_id`，hub current 还带 `content_digest`；本地快照可能不带 `content_digest`，Desktop 不得要求它存在。
- 媒体请求由渲染进程或 design-provider 直连，不经过 runtime 桥接；只追加 query token。
- hub 使用 `target=respub` 的 token；本地使用 `target=monkeyai-media` 的 token。两者不可互换。
- 媒体请求不发送 `Authorization`，避免与 query token 的优先级规则冲突。
- 媒体支持 `Range`、`HEAD`、`If-None-Match`（304）、多区间（≤32 段）；`If-Range` 不匹配时重新请求全量。
- 媒体只返回 `image/*`、`video/*`、`audio/*`；其他 MIME 视为资源不可用。
- 模板/系统下载直接返回 ZIP 字节，不 302；支持 `Range`/`HEAD`/304。
- 下载响应 `Content-Disposition: attachment; filename="<id>.zip"`。

### 6.5 taxonomy

```ts
export interface DesignTaxonomy {
  modes: DesignTaxonomyTerm[]
  categories: DesignTaxonomyTerm[]
  mode_categories: { mode_id: string; category_id: string }[]
  resource_categories: { kind: string; id: string; mode_id: string; category_id: string }[]
}
```

- 同一二级分类可属于多个 mode，必须保留多对多。
- 空数组为 `[]`，不是 `null`。
- ID 可能带 `source:<uuid>:` 前缀或 `local:<uuid>`。

### 6.6 错误码

| HTTP | code | Desktop 行为 |
| --- | --- | --- |
| 400 | `invalid_argument` | 展示参数错误，不重试 |
| 401 | `unauthorized` | 强制刷新 token 后重试一次；仍失败则报错，不再刷新 |
| 403 | `forbidden` | 直接失败，不刷新、不重试；来源选择阶段视为 hub 不可用，可改用服务端目录 |
| 404 | `snapshot_not_found` | 提示重新选择，不回落 current |
| 404 | `resource_not_found` | 该资源不可用，提示重新选择 |
| 409 | `resource_version_mismatch` | 内容已变化，要求重新选择；不得静默替换 |
| 416 | `invalid_argument` | Range 不可满足，不重试 |
| 503 | `unavailable` | 可按回退规则尝试另一来源 |

刷新策略见 §7.5：主动到期刷新、401 单次强制刷新与重试、403 不刷新、媒体 URL 由 lease 管理。

---

## 7. 统一资源客户端

新增 `apps/design-provider/src/catalog/resource-client.ts`，网络与身份依赖显式注入：

```ts
export interface ResourceTransport {
  config(): Promise<DesignResourcesConfig>
  token(target: 'respub' | 'monkeyai-media', refresh?: boolean): Promise<DesignShortToken>
  monkeyAI(path: string, init?: RequestInit): Promise<Response>   // runtime 桥接
  remote(url: string, init?: RequestInit): Promise<Response>      // respub
}

export interface DesignResourceClient {
  snapshot(source: 'respub' | 'monkeyai'): Promise<DesignResourceSnapshot>
  list(source: 'respub' | 'monkeyai', kind: DesignKind, params: ListParams): Promise<DesignPage<DesignCatalogItem>>
  detail(source: 'respub' | 'monkeyai', ref: DesignResourceRef): Promise<DesignCatalogItem>
  download(source: 'respub' | 'monkeyai', ref: DesignResourceRef, signal?: AbortSignal): Promise<Response>
  media(source: 'respub' | 'monkeyai', ref: DesignResourceRef, path: string, refresh?: boolean): Promise<{ url: string; expiresAt: string }>
  taxonomy(source: 'respub' | 'monkeyai'): Promise<DesignTaxonomy>
}
```

### 7.1 行为要求

- `snapshot` 结果按 source 缓存在进程内；source 改变或 404/409 时失效。
- 所有请求携带固定 snapshot 与 publisher。
- 解析 JSON 前校验 `Content-Type`，拒绝把 HTML/WAF 页面当空目录。
- 严格字段校验：`id` 非空；`asset_snapshot_id` 必须等于本次请求的 `snapshot`；`content_digest` 必须匹配 `^sha256:[a-f0-9]{64}$` 且与 ref 一致。任一不符抛资源版本错误，不得降级成空目录。
- 列表按服务端分页消费，不本地重排；筛选参数原样传递。
- 下载/媒体 URL 必须位于该来源 base 的 path 之下；拒绝跨域、userinfo、重定向。
- 媒体请求不发送 `Authorization`，token 仅放 query；JSON/ZIP 使用 `Authorization: Bearer`。
- 任何日志不得包含 token、Authorization、带 token 的 URL。

### 7.2 来源与回退

```ts
export type DesignSourceKind = 'respub' | 'monkeyai'
```

规则：

1. 默认先向服务端要短期 token（固定控制面路径），用它探测内置 respub base。
2. 连接失败、超时、5xx、404、401/403 或其他「hub 用不了」的原因：才读取 `config`，改用 `monkeyai.base_url` 与服务端快照。这个结论不能固定到进程生命周期：探测失败后按 2s、4s、8s、16s、32s 递增并封顶 60s 自动重试，成功前持续重试；冷却期内复用上一次结论，避免每次打开目录都重复打签发接口。
3. 签发 token 本身返回未登录/无权限（ACP `design_unauthorized`）：直接失败，继续请求本地也只会得到同样的鉴权错误。
4. hub 对已签发的 token 返回 403：属于「hub 用不了」，按第 2 条改用服务端目录；只有服务端目录也不可用时才向用户报错。
5. 404/409：不自动替换资源，要求用户重新选择。
6. 回退时：
   - 取本地 snapshot；
   - 用 `(publisherId, kind, catalogId)` 查同一资源；
   - `content_digest` 必须与用户原选择一致；
   - 使用本地返回的 version 下载，不能把原 ref.version 强塞给本地；
   - 摘要不同则报错，提示重新选择。
7. 两端 publisher 不一致时视为不同来源，拒绝回退。
8. 回退成功后，展示与展示缓存可复用；不同内容不能仅按 ID 命中缓存。

### 7.3 超时

| 操作 | 超时 |
| --- | --- |
| config / snapshot / list / detail / taxonomy | 20 秒 |
| 模板/系统 ZIP 下载 | 60 秒 |
| 媒体元数据 | 15 秒 |

单次用户操作最多一次 token 刷新，不允许两端无限跳转。

### 7.4 调用顺序

```text
1. POST {monkeyaiServerUrl}/api/v1/design-resources/token {machine_id, target:"respub"}   ← 固定路径，不读 config
2. GET  {内置 respub base}/catalog/snapshot      Authorization: Bearer <hub token>
3. GET  {内置 respub base}/catalog/templates?page=1&page_size=20&snapshot=current:<revision>
4. 详情/下载/媒体固定同一 snapshot 与 publisher_id
5. 401：刷新 token，最多重试一次；仍失败则视为 hub 不可用
6. 404 snapshot_not_found / 409：提示重新选择，不改用 current
7. hub 不可用（含 401/403/5xx/网络/超时/非 JSON）时读取 config：
   GET  {monkeyaiServerUrl}/api/v1/design-resources/config   ← 固定路径
   GET  {config.monkeyai.base_url}/catalog/snapshot（经 runtime 桥接）
   用本地 snapshot + publisher 重新校验同一资源摘要
8. 本地媒体：POST {monkeyaiServerUrl}/api/v1/design-resources/token {target:"monkeyai-media"}，把 token 追加到媒体 URL
```

`config` 与 `token` 都用 `monkeyaiServerUrl` 固定拼接（token 必须能在 config 之前签发）；资源请求用 config 返回的 `monkeyai.base_url`。三者都不经过 §5.2 的桥接，也都不由 `respub.base_url` 推导。

### 7.5 Token 生命周期、到期检测与自动刷新

#### 7.5.1 token 状态

每个 `(source, target)` 维护一份内存状态：

```ts
export interface TokenState {
  token: string
  expiresAt: number       // 来自服务端 expires_at 的毫秒时间戳
  refreshedAt: number     // 本次成功获取的本地时间，仅用于观测
  generation: number      // 每次成功刷新自增
  refreshing?: Promise<TokenState> // singleflight
}
```

- `source ∈ {respub, monkeyai}`；`target ∈ {respub, monkeyai-media}`。
- `expiresAt` 取自响应 `expires_at`（RFC3339），**不要**用本地固定 TTL 推算。
- 若 `expires_at` 无法解析或早于当前时间，视为无效，立即重新获取。

#### 7.5.2 到期检测

请求发出前检查：

```ts
const SKEW_MS = 30_000

function needsRefresh(state: TokenState | undefined, now = Date.now()): boolean {
  return !state || !state.token || state.expiresAt - now <= SKEW_MS
}
```

- 距离过期 ≤ 30 秒即主动刷新，避免请求途中过期。
- 主动刷新失败时：
  - 旧 token 仍在有效期内（`expiresAt > now`）：可继续用一次，但记录告警；
  - 旧 token 已过期：返回鉴权错误，不携带过期 token 发请求。

#### 7.5.3 并发与竞态

- 同一 `(source, target)` 的刷新使用 singleflight：并发请求共享同一个 `refreshing` Promise。
- 刷新完成后比较 `generation`；旧请求的迟到响应不得覆盖更新的 token。
- 切账号、切服务端、`config` 变化：清空全部 token 状态并递增全局 generation，在途请求的刷新结果直接丢弃。
- 不使用 token 的 `iat`/`exp` 自行解码判断，Desktop 不解析 JWT 内容；只用响应 `expires_at`。

#### 7.5.4 401 自动重试

401 的处理必须区分凭据类型：

| 请求 | 凭据 | 401 处理 |
| --- | --- | --- |
| respub JSON / ZIP / taxonomy | hub token（`target=respub`） | 强制刷新 hub token，重试一次 |
| respub 媒体（渲染进程直连） | hub token 的 query 参数 | 由媒体 lease 刷新，见 §7.5.6 |
| 本地 JSON / ZIP / taxonomy（runtime 桥接） | runtime 当前 OAuth | **不刷新资源 token**；交给 runtime 现有 OAuth 机制（自动刷新或提示重新登录）；Desktop 只透出最终结果，不自行重试、不伪造 OAuth |
| 本地媒体（渲染进程直连） | `target=monkeyai-media` token | 由媒体 lease 刷新，见 §7.5.6 |

规则：

1. respub 首次 401：强制刷新 hub token（忽略 `needsRefresh`，带 `refresh=true`），用同一 URL、snapshot、publisher 重试一次。
2. 重试仍 401：停止刷新，向调用方返回 `unauthorized`；如果这时还在选择来源（`available()`），按 §7.2 改用服务端目录，单个资源请求则直接失败。
3. 本地桥接 401：**不会**去刷新 `monkeyai-media` token，该 token 只用于媒体。桥接 401 交给 runtime 的 OAuth 刷新逻辑处理；Desktop 只负责把错误透出，不能自行伪造 OAuth。
4. 同一次用户操作最多刷新一次；批量列表请求共用同一次刷新结果。
5. 重试复用原请求语义：
   - GET 幂等，可安全重试；
   - ZIP 下载若尚未写入任何字节才能重试；已开始写文件则中止并提示重新下载，不能拼接两份响应。

#### 7.5.5 403（denied）处理

- **不刷新、不重试**；来源选择阶段（`available()` 探测 hub）视为 hub 不可用，改用服务端目录，单个资源请求上的 403 仍直接失败。
- 区分展示：
  - `forbidden` 且含发布者不匹配：提示"资源来源与当前配置不一致"；
  - 其他 403：提示无权限。
- 403 不应被当成 token 过期；若确认是服务端权限配置问题，提示联系管理员。

#### 7.5.6 媒体 URL 刷新

`<img>`/`<video>` 无法读取 HTTP 状态，也不能带 `Authorization`，因此用 URL 生命周期管理：

1. 每个媒体 URL 记录：
   ```ts
   interface MediaLease {
     url: string
     token: string
     expiresAt: number
     generation: number
     attempts: number   // 该资源本轮的刷新次数，上限 1
   }
   ```
2. 渲染前若 `expiresAt - now <= SKEW_MS`，先刷新 token 并重建 URL，再赋值给 `src`。
3. 加载失败（`onError`、视频 `error`）时：
   - 若 `attempts < 1`：刷新 token、重建 URL、`attempts++`，重新加载；
   - 若已刷新过仍失败：显示"预览不可用"，停止重试，避免无限重载。
4. 视频刷新 URL 后：
   - 记录 `currentTime`；
   - 新 `loadedmetadata` 后恢复播放位置；
   - 不重置用户的播放/暂停状态。
5. 列表翻页、切分类、切来源：取消旧媒体 lease，清空过期 URL。
6. 媒体 URL 必须保留 `snapshot`、`publisher_id`，替换 token 时不得丢失或重复参数；同一 URL 只能有一个 `token`。

#### 7.5.7 日志与安全

- 不记录 token、`expires_at` 之外的内容、含 token 的 URL。
- 刷新事件可记录：`target`、`generation`、是否主动/被动刷新、HTTP 状态，不含 token。
- token 不写入 ref、任务文件、会话存储、ZIP、崩溃报告。
- 刷新失败不得把旧 token 写入持久位置。

#### 7.5.8 验收

- token 剩余 ≤30 秒时主动刷新，请求不因过期失败。
- 服务端返回 401 时自动刷新 hub token 并重试一次。
- 连续 401 只重试一次，随后报错，且**不切换到本地来源**。
- 本地桥接 401 不会触发 `monkeyai-media` token 刷新。
- 403 不触发刷新和回退。
- 并发 10 个请求同时遇到 401，只产生 1 次刷新。
- 切换账号后，旧刷新结果被丢弃，新请求使用新 token。
- 媒体 token 过期后图片可恢复；连续失败显示不可用，不无限重载。
- 视频刷新后从原位置继续播放。

---

## 8. 物化目录命名

### 8.1 目录名

```text
<safe-slug>_<hash24>
```

- `safe-slug`（顺序不可调换）：
  1. 取 `catalog_id`，先整体转小写；
  2. 再把 `[a-z0-9-]` 之外的字符（`.`、`:`、`/`、空格等）替换为 `-`；
  3. 合并连续 `-`，去掉首尾 `-`；
  4. 截断到 48 字符；
  5. 为空时用 `resource`；
  6. Windows 保留名（`con`、`prn`、`aux`、`nul`、`com1`–`com9`、`lpt1`–`lpt9`）加前缀 `r-`。
- `hash24`：`sha256(publisherId + "\x00" + kind + "\x00" + catalogId + "\x00" + digest)` 的前 24 位小写 hex。
- slug 与 hash 之间用下划线 `_` 拼接；下划线不参与 slug 白名单，也不会由 `catalog_id` 产生。
- 目录名总长 ≤ 80，避免 Windows 路径限制。
- 不使用原始 ID 作为目录名，避免 Windows 冒号和点号问题。

示例：

```text
linear-app_3f2a9c1b7d4e5f60718293a4
local_3a4b5c6d7e8f901122334455
```

注意：`Local:abc` 必须先转小写再替换，得到 `local-abc`；若先替换后转小写，大写字母会先被替换成 `-`，导致首字符丢失。

### 8.2 目录内 manifest

每个物化目录写入 `resource.json`：

```json
{
  "publisher_id": "...",
  "kind": "template",
  "catalog_id": "linear.app",
  "snapshot": "current:<revision>",
  "content_digest": "sha256:...",
  "files": ["..."]
}
```

- 原始 `catalog_id` 只写入 manifest，用于展示和校验。
- token、下载 URL、媒体 URL 不写入。

### 8.3 旧目录兼容

- 旧会话已物化的目录继续可读，不迁移、不重命名。
- 新选择使用新目录命名规则。
- 缓存命中必须同时匹配 publisher、kind、catalog_id、digest，不能只看目录存在。

---

## 9. 需要改造的基线代码

以下基于当前 `main` 的实际实现。

### 9.1 `apps/design-provider/src/catalog/catalog.ts`

现状：

- 常量 `OHMYINSPIRE_OPENAPI_BASE = 'https://design-prompt.app.baizhi.cloud'`。
- 匿名请求，无 Bearer。
- 风格和设计系统直接返回内置 JSON。
- 预览 URL 拼本地 `/design-styles/`。

改造：

- 删除固定 base，改用 `resource-client`。
- 删除 `resource=style`、`resource=design-system` 直接返回内置 JSON 的分支。
- 模板、Logo 池、搜索、详情全部走同一客户端。
- `previewUrl` 使用服务端返回的完整地址。
- 保留已有 localized 字段兼容解析。

### 9.2 `apps/design-provider/src/task/template.ts`

现状：

- 常量 `BASE = 'https://design-prompt.app.baizhi.cloud'`。
- 无认证头。
- 详情按旧字段取 `download_url`。

改造：

- 删除固定 base；详情与下载走 `resource-client`。
- 下载使用详情返回的 `download_url`，校验它在当前 base 下。
- 保留：`redirect: 'error'`、ZIP 路径校验、文件数上限、解压大小上限、symlink 拒绝。
- 摘要校验分三层，不能混用：
  1. **业务摘要**：详情 `content_digest` 必须等于所选 ref 的 `digest`。
  2. **ZIP 容器摘要**：下载响应头的 `ETag` 是 ZIP 字节的 SHA-256（64 位小写 hex，带引号），下载后对整包字节重算并比对。详情契约**没有**单独的 ZIP 摘要字段，不要期待 `download.sha256`；若响应缺少 `ETag`，跳过容器比对并在测试中记录该情况，不能把逐文件摘要冒充整包摘要。
  3. **逐文件摘要**：解包后按详情 `files[]` 的 `path/sha256/size` 逐个校验；`files` 未覆盖的额外源文件只校验路径安全，不参与业务摘要。
- 校验顺序：先容器（ETag），再逐文件，最后业务摘要；任一不符即失败，不写任务上下文。
- 不能再无条件剥掉 `catalog-template-<id>/` 前缀：发布层 ZIP 已按契约展平，只有实际存在该包装目录时才剥。

### 9.3 `apps/design-provider/src/catalog/design-resources.ts`

现状：

- 只从 `design-styles.json`、`design-systems.json`、`design-system-packages.json` 读取。
- `safeResourceDirectory` 只允许 `^[a-z0-9]+(-[a-z0-9]+)*$`，拒绝点号和冒号。
- 系统固定写 `DESIGN.md`、`tokens.css`、`components.html`。

改造：

- 风格：从远程详情生成 `STYLE.md`（保留现有内容结构）。
- 系统：按详情 `files` 清单物化，不假定固定三个文件；`DESIGN.md` 正文来自详情 `content`。
- 删除 `bundledStyleRef`/`bundledDesignSystemRef` 对新选择的校验依赖。
- 目录命名使用第 8 节规则；允许点号、冒号 ID。
- 写入前校验 `content_digest` 与 ref 一致。

### 9.4 `apps/design-provider/src/canvas/service.ts`

现状：

- `saveCatalogPreview` 只接受 `https://storage.baizhi.cloud`。

改造：

- 改为校验当前来源 base 的 origin 与 path。
- 协议跟随服务端 base，允许 http/https。
- 保留：无 userinfo、`redirect: 'error'`、15 秒超时、5 MiB 限制、图片格式与像素限制。

### 9.5 `apps/design-provider/src/canvas/tools.ts`

- catalog 请求改用统一客户端。
- 参考图下载使用选定 snapshot 与对应来源 token。

### 9.6 `apps/design-provider/src/ui.ts`、`capability.ts`、`index.ts`

- 通过 capability 注入 `ResourceTransport`，不读取全局服务器配置。
- 创建任务与后续更换风格/系统前，先 `await` 远程准备成功，再写入任务上下文。
- 失败时保持旧选择，不写半成品。

### 9.7 `apps/web/src/features/sessions/DesignResourcePicker.tsx`

现状：

- `loadBundledDesignSystems()` 读取内置系统。
- `styleThumbSrc` 强制 `/design-styles/<id>.webp`。
- 风格缩略图直接 `<img src={`/design-styles/...`}>`。

改造：

- 设计系统分支调用远程目录。
- 风格缩略图使用服务端返回 URL。
- 风格类型词只在客户端做展示层映射；搜索与分页交给服务端。
- 刷新目录时取消/忽略过期请求。

### 9.8 `apps/web/src/features/sessions/design-system-catalog.ts`

- 移除运行时使用。
- 文件可保留；确认无引用后再决定清理。

### 9.9 `apps/web/src/features/sessions/DesignTaskPicker.tsx`

- 模板、风格、系统数据全部来自远程。
- 预览图/视频 URL 只保存在内存。
- 视频刷新 token 后保留 `currentTime`。
- 外链 `https://design-prompt.app.baizhi.cloud/catalog/templates` 改为配置来源或移除。

### 9.10 新增 `apps/web/src/features/sessions/design-resource-media.ts`

```ts
export function withMediaToken(value: string, token: string): string {
  const url = new URL(value)
  url.searchParams.set('token', token)
  return url.href
}
```

要求：

- 保留原 `snapshot`、`publisher_id`、`content_digest`。
- 多次调用只保留一个 `token`。
- 刷新时替换旧 token。

### 9.11 `packages/protocol` 与 runtime 方法表

- 增加第 4 节类型。
- 增加 ACP 方法。
- 运行 `node scripts/gen-go-methods.mjs` 并检查 `--check`。

### 9.12 `apps/web/index.html` CSP

媒体采用 token 直连，由渲染进程直接从配置的来源加载。`img-src`/`media-src` 必须覆盖运行时才知道的 respub 与本地 origin；**改造前**的静态 CSP 只允许 `https://storage.baizhi.cloud`，直接使用远程媒体会被拦截。

**必须先理解一个限制：** `index.html` 里现在写的是 `<meta http-equiv="Content-Security-Policy">`。Meta CSP 与响应头 CSP **同时生效且取交集**，响应头无法放宽 meta 里的限制。因此动态 CSP 必须采用单一来源，不能“meta 保留基础项 + 响应头追加远程 origin”。改造后的页面**只能有一条生效策略**：响应头 CSP；meta 必须删除，不得保留任何静态 CSP。

采用方案：**只保留响应头 CSP，删除 meta CSP。**

1. `apps/web/index.html` 删除 `http-equiv="Content-Security-Policy"` 那个 meta 标签。
2. 注入点在**实际承载 web 内容的 session** 上，不是 `defaultSession`：当前窗口可能使用 `deviceSession()` 创建的 `session.fromPartition('persist:...')`。实现应在创建这些 session 的位置调用一次 `ses.webRequest.onHeadersReceived(...)`，并对默认 session 同样注册，覆盖开发（dev server）与生产（自定义 `web` 协议）两条加载路径。
3. 基础项按指令分写，**不得**把 `data:`/`blob:` 写进 `script-src`：

   ```text
   default-src 'self'
   script-src 'self'
   style-src 'self' 'unsafe-inline' https://cdn.hailuoai.com
   font-src 'self' data: https://cdn.hailuoai.com
   img-src 'self' data: blob: http://localhost:* http://127.0.0.1:* https://cdn.hailuoai.com https://storage.baizhi.cloud
   media-src 'self' blob: http://localhost:* http://127.0.0.1:* https://storage.baizhi.cloud
   connect-src 'self' blob: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:* https://cdn.hailuoai.com
   ```

   `https://storage.baizhi.cloud` 是旧会话预览的兼容项，必须保留到 §10 的内置资源确认无引用后再移除；否则旧会话缩略图会被拦截。

4. 在收到 `config` 后，把当前 respub 与 monkeyai base 的 `origin` 加入 `img-src`、`media-src`、`connect-src`；respub 使用 http 时加入 `http://<host>:<port>`，不升级协议。加入位置必须是这三个指令，不改 `script-src`、`default-src`。
5. 切账号、切服务端、`config` 变化时重算 header，并移除旧 origin。
6. 已加载页面不会自动重新应用 CSP：变更后需要重新加载 webContents（`webContents.reload()`）或在下一次导航生效。实现必须明确选择一种，并在测试中覆盖。

约束：

- 不得把 `img-src`/`media-src` 放开成 `*` 或裸 `http:`/`https:` 通配。
- 不得为图省事在 `default-src` 或 `script-src` 加 `data:`/`blob:`/远程 origin；否则等于放开脚本与内联执行面。
- 不引入本机媒体代理；媒体不经过 runtime 或 provider 转发。
- 生成的 CSP 不得包含带 token 的 URL，只包含 origin。
- 删除 meta CSP 后必须补一个回归测试，确认远程媒体在该页面确实可加载，避免“两个策略打架”或“完全没策略”两种错误。


---

## 10. 内置资源的处理

- `apps/design-provider/src/catalog/design-styles.json`
- `apps/design-provider/src/catalog/design-systems.json`
- `apps/design-provider/src/catalog/design-system-packages.json`
- `apps/web/public/design-styles/*.webp`（96 张）

规则：

- 新选择的目录、详情、物化都不再读取它们。
- 旧会话已物化文件继续可读。
- 不在本任务删除文件或图片。
- 若后续确认无引用，另行清理，并同步检查打包体积与 CSP。

---

## 11. 安全要求

1. JWT secret 永不下发 Desktop；Desktop 只持有短期 token。
2. token 只存在内存，不写日志、任务文件、会话存储、ref、ZIP。
3. JSON/ZIP 使用 Authorization；媒体使用 query token。
4. 媒体请求不带 OAuth，不把管理员凭据转发给资源服务。
5. 所有远程 URL 必须位于配置 base 之下；拒绝 userinfo、跨域重定向。
6. 不接受 Web 传入任意 baseUrl 或任意机器身份。
7. 账号切换后，旧 token、旧响应、旧缓存不得复用。
8. 错误信息可展示，但不得包含 token、原始 HTML 或鉴权响应正文。

---

## 12. 测试清单

### 12.1 协议

- ref 序列化保留 `publisherId`，拒绝 token/URL。
- 旧 ref 可读。
- snapshot 参数生成正确。

### 12.2 runtime

- config 与 token 都用 `monkeyaiServerUrl` 固定路径：`/api/v1/design-resources/config`、`/api/v1/design-resources/token`。token 不读 config，服务端 404 config 时仍能签发；MachineID 来自 runtime。
- 未拿到 config 时不得发起本地资源请求；config 失败时不回退到硬编码 base。
- 切换账号清空缓存，迟到响应被丢弃。
- 桥接只允许约定 JSON/ZIP 路径，拒绝媒体路径、`/config`、`/token`、`/openapi`。
- 桥接 `/catalog/{kind}/{id}` 只接受 `templates`、`design-systems`、`styles`、`directions`，其他 kind（含编码变体）返回 404。
- 桥接透传 Range/ETag，限制大小与超时。
- 非 2xx 结构化错误，不泄露 OAuth。

### 12.3 客户端

- hub/本地两种 base 正确拼接，不丢 path。
- config 只用固定路径请求，且只在 hub 探测失败后读取；token 与 catalog 请求不使用 `monkeyaiServerUrl` 拼资源路径。
- 拒绝 userinfo、query、fragment、非法协议。
- respub 成功、超时回退、5xx 回退、hub 401/403 回退、404 不替换、publisher 不同拒绝、摘要不同拒绝；签发 token 返回未登录/无权限时不回退。
- 本地桥接 401 不刷新 `monkeyai-media` token，交给 runtime OAuth 处理。
- 列表分页与过滤参数原样传递。
- HTML 响应不当成空目录。
- `asset_snapshot_id` 与请求 snapshot 不符时报版本错误。
- hub 历史 `release:<UUID>` 参数不会被客户端使用。

### 12.4 物化

- 点号、冒号 ID 可生成安全目录。
- 大写 ID 先转小写再替换，`Local:abc` 得到 `local-abc`，首字符不丢。
- slug 与 hash 用 `_` 拼接，`catalog_id` 中的 `_` 也先被替换为 `-`，不会产生歧义。
- Windows 保留名加前缀。
- 同一资源不同 digest 使用不同目录。
- 摘要错误不写上下文。
- 旧会话已物化目录仍可读。
- ZIP 校验顺序：`ETag` 容器摘要 → `files[]` 逐文件 → `content_digest`。
- 下载响应缺少 `ETag` 时跳过容器比对，但逐文件与业务摘要仍必须校验。

### 12.5 媒体

- `withMediaToken` 保留 snapshot、只一个 token、刷新替换。
- 媒体 URL 必须位于配置 base。
- 媒体请求由渲染进程/design-provider 直接发出，不经过 runtime 桥接。
- hub 媒体使用 `target=respub` token；本地媒体使用 `target=monkeyai-media` token。
- 动态 CSP 在 config 变化后包含新 origin、移除旧 origin。
- 删除 meta CSP，仅保留响应头 CSP；变更后重新加载页面使策略生效。
- 生成的 CSP 在 `script-src`、`default-src` 中不含 `data:`/`blob:`/远程 origin；两个策略不再同时存在。
- 注入覆盖 `deviceSession()` 的 partition session 与默认 session。
- 视频刷新后保留播放位置。

### 12.6 Token 刷新

- 距 `expires_at` ≤30 秒时主动刷新。
- 请求前发现 token 已过期时不发送请求。
- 收到 401 强制刷新并重试一次；第二次 401 停止。
- 403 不刷新、不重试、不回退。
- 并发 10 个 401 只触发一次刷新（singleflight）。
- 切换账号或服务端后旧刷新结果被丢弃。
- 切换账号时 runtime 广播 `_monkeyai/auth/changed`；design-provider 清空进程内的 config、token、快照与探测结论，下一次取源用新身份重新签发 respub token，不沿用旧账号仍在有效期内的 token。切账号若直接停掉旧 runtime 再起新进程，设计进程不会收到这条广播，改为在宿主交来的 runtime 端点（地址或 token）变化时同样清空。
- 刷新失败且旧 token 已过期时返回鉴权错误，不重试。
- 取源探测失败按指数退避自动重试（封顶 60s）；成功前不把 unavailable 结论固定到进程生命周期。
- 日志和持久数据中不出现 token。

### 12.7 Web

- 设计系统选择器走远程目录。
- 风格缩略图不再拼 `/design-styles/`。
- taxonomy 接入筛选。
- 选中项持久化不含 token。

### 12.8 命令

```bash
pnpm --filter @monkeyai/protocol typecheck
pnpm --filter @monkeyai/design-provider test
pnpm --filter @monkeyai/design-provider typecheck
pnpm --filter @monkeyai/web test
pnpm --filter @monkeyai/web typecheck
go -C apps/runtime test ./...
node scripts/gen-go-methods.mjs --check
pnpm check:layers
pnpm contract
```

---

## 13. 验收场景

1. 配置 respub 后，模板、风格、系统、方向、taxonomy 都能从 hub 获取。
2. JSON/ZIP 请求带 Bearer；媒体带 query token；下载无 302。
3. 选择资源后，详情与下载固定同一 snapshot。
4. respub 断开时，MonkeyAI 有同摘要资源可继续；摘要不同提示重新选择。
5. JWT 过期后媒体可刷新；连续失败显示不可用，不无限重载。
6. 断网后旧会话已物化文件仍可读。
7. respub 发布新版本时，在途的旧 snapshot 选择下载内容不变。
8. 日志、任务文件、上下文、ZIP 中无 token/secret。
9. 切换账号后不再使用上一账号的 config/token/目录。

---

## 14. 实施顺序

1. 协议类型与 ACP 方法（D1）。
2. runtime config/token 与本地桥接（D2）。
3. 统一资源客户端与错误/回退（D3）。
4. 目录、taxonomy、Canvas 接线（D4）。
5. 模板/风格/系统远程物化（D5）。
6. Web 目录、媒体 token、CSP（D6）。
7. 生命周期、契约夹具、内置资源停用（D7）。
8. 本地端到端验收与记录（D8）。

---

## 15. 常见错误

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 请求打到 `https://hub/api/design/api/design/...` | 用 domain 拼了路径或重复拼 base | 只用完整 base + 相对后缀 |
| 请求变成 `https://hub/catalog/...` | 用 `new URL('/catalog', base)` | 手动拼接保留 base path |
| 图片 401 | 媒体没带 query token，或 token 过期未刷新 | 追加 token，401 刷新一次 |
| 下载 302 到 OSS | 使用了重定向模式 | 使用直出接口，`redirect: 'error'` |
| 目录为空但服务端有资源 | 把 HTML/WAF 页面当 JSON | 校验 Content-Type 与 code |
| 物化报 `invalid_id` | 目录名直接用了带点号/冒号的 ID | 用第 8 节 safe-slug + hash24 |
| 切换账号后看到旧资源 | 缓存未按账号/来源隔离 | 切换时清空 config/token/目录缓存 |
| 旧会话打不开 | 旧 ref 缺少 publisherId 被拒绝 | 读取时补当前 source publisher，保持向后兼容 |
---

## 16. 匿名公开目录兜底（design-prompt）

拿不到 hub 凭据时，客户端先用匿名公开目录，再回退服务端快照与内置资源。

- 触发条件只有两类：取 hub token 失败（`transport.token()` 抛错，无论原因是 `design_unauthorized` 还是服务端缺签发配置的 `design_unavailable`），或 hub 对现有 token 明确回 401/403。网络、超时、5xx、非 JSON 一律不触发，维持原有的服务端快照顺序。
- 判断发生在取 token 这一步：把它与随后的 hub 请求分开归类，否则 `design_unavailable` 会被当成普通不可用而绕过匿名目录。
- 来源标识是第三个 `DesignSourceKind`：`ohmyinspire`；界面角标按「正在使用 OhMyInspire 的公开设计资源」展示。
- base 是内置常量 `DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL`（`https://design-prompt.app.baizhi.cloud/openapi/v1`），匿名访问，不带 `Authorization`。
- 没有 `/catalog/snapshot`：快照身份取任意列表响应的 `asset_snapshot_id`，原样作为 `ref.version`；`DesignResourceSnapshot.assetSnapshotId` 保存它。
- 列表与详情不传 `snapshot` / `publisher_id`。`content_digest` 是裸 64 位 hex，客户端归一成 `sha256:<hex>`；详情返回的 `files[].sha256` 本来就是裸 hex，现有逐文件校验已兼容。
- 预览与下载地址是站点根相对路径（模板 `/gpt-image-2/...`、下载 `/openapi/v1/catalog/templates/<id>/download`），按 origin 补全后才做信任校验；封面图在 `storage.baizhi.cloud`。
- 没有媒体端点，也没有短期 token：`mediaUrl` 只校验 origin，`media` 直接按 origin 解析路径。
- 没有 taxonomy：`taxonomy('ohmyinspire')` 返回空词表，不做 `primary/secondary` 适配。
- 设计系统包带 `design-system-<id>/` 包装层，物化时剥掉，保证目录根就是 `DESIGN.md` / `tokens.css` / `components.html`。
- 模板包与响应层一致：ZIP 内是 `catalog-template-<id>/`，沿用现有的前缀剥离；匿名下载没有 `ETag`，跳过容器比对，仍逐文件与业务摘要校验。
- CSP 静态放行 `https://design-prompt.app.baizhi.cloud` 的 img/media，不放开脚本与 `default-src`。

