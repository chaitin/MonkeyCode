# Desktop 设计资源双源获取实施计划

> **面向执行代理：** 使用 `executing-plans` 按任务执行并设置检查点；仅在用户明确选择子代理方式后使用 `subagent-driven-development`。步骤用复选框追踪。本文件是实施计划，不表示已实现。

**目标：** 统一模板、风格、设计系统和 taxonomy 的远程获取，优先 respub、失败回退当前 MonkeyAI，保证资源身份、内容和快照一致。

**架构：** runtime 保管当前 MonkeyAI 的 OAuth 并提供受限请求桥接；design-provider 负责资源源选择、快照绑定、下载与物化；Web 经 capability 加载目录并使用带短期 query token 的媒体 URL。媒体不强制经过本机代理，保留用户要求的直接 URL token 认证。

**技术栈：** TypeScript/Node、Go runtime、React、MCP capability、现有 ZIP 与文件校验逻辑。

> **2026-10-21 新决策：** `respub.base_url` 和 `MONKEYAI_DESIGN_RESPUB_URL` 都表示完整 base（示例 `https://hub.monkeycode-ai.com/api/design`），Desktop 不再从 domain 拼 `/api/design`。为避免打断现有开发步骤和计划中的变量名，保留 `MONKEYAI_DESIGN_RESPUB_URL`，只改语义，不新增另一个 base 变量。MonkeyAI 本地资源 base 为完整 `/api/v1/design-resources`，资源后缀与 respub hub `/api/design` 相同。控制面为 `GET /api/v1/design-resources/config` 和 `POST /api/v1/design-resources/token`，与 catalog 同前缀但属于控制面；不复用 hub 设计 JWT 调用管理面。`/openapi` 不作为 Desktop 新路由，本期也不保留兼容别名（当前无旧 Desktop 消费者）。

---

## 0. 路径、依赖和范围

工作目录：`/data/dev/projects/ct/inno/monkeyai-desktop`。

设计文档：`/data/dev/projects/ct/inno/monkeyai-respub/docs/superpowers/specs/2026-10-16-design-resource-distribution-design.md`。

上游交付：respub R1 契约和最小夹具、MonkeyAI M4 控制面契约。复制确定版本的夹具到 `apps/design-provider/test/fixtures/design-contract/v1/`，验证 SHA256SUMS，测试不访问线上或跨仓库运行依赖。

先检查 git status 和各层 guidelines.md。只计划接入设计资源链路，不改 AI 图片/视频生成网关。用户未要求时不 Git 提交、不清理已有内置文件、不执行线上导入。

### 0.1 固定 base、路径映射与 URL 规则

| 用途 | respub hub | MonkeyAI 本地 |
| --- | --- | --- |
| 完整 base | `https://hub.monkeycode-ai.com/api/design` | `https://<server>/api/v1/design-resources` |
| snapshot | `{base}/catalog/snapshot` | `{base}/catalog/snapshot` |
| list/detail | `{base}/catalog/{templates,design-systems,styles,directions}[/{id}]` | 同 respub 相对后缀 |
| template download | `{base}/catalog/templates/{id}/download` | 同 respub 相对后缀 |
| system download | `{base}/design-systems/{id}/download` | 同 respub 相对后缀 |
| media | `{base}/catalog/{previews,style-assets}/{id}/*path` | 同 respub 相对后缀 |
| taxonomy | `{base}/catalog/taxonomy` | 同 respub 相对后缀 |
| 控制面 config | 无 | `GET /api/v1/design-resources/config`（固定绝对路径） |
| 控制面 token | 无 | `POST /api/v1/design-resources/token`（固定绝对路径） |

路径选择：snapshot、list、detail、模板下载、media、taxonomy 全部追加到 base 的 `/catalog/...`；系统下载保持 hub 的兄弟路径 `/design-systems/{id}/download`，不要为了统一把所有路径改成 `/catalog/...`，这样切源只替换完整 base。URL join 必须保留 base path：先去掉 base 尾斜杠，再拼接以 `/` 开头的相对后缀，恰好一个斜杠；禁止 `new URL('/catalog/...', base)` 这类会丢弃 `/api/design` 或 `/api/v1/design-resources` 的写法。配置 base 必须是绝对 URL、带完整 path、无 userinfo/query/fragment；尾斜杠归一化。trusted origin 检查只能到 origin，但实际请求 pathname 必须位于配置 base path 之下。config/token 的 URL 不由 respub base 推导，也不受其影响。

## D1. 协议：来源身份、快照与媒体描述

**文件：** 修改 `packages/protocol/src/{design,design-canvas,methods,index}.ts`；新增 `packages/protocol/src/design-resources.ts`，补 package.json 导出；新增 `apps/design-provider/test/resource-protocol.test.ts`；修改 `apps/runtime/internal/app/methods_table.go`，生成方法文件由 `scripts/gen-go-methods.mjs` 维护。

- [ ] 为 ref 往返写测试：带 publisherId 的新 ref 不丢字段，旧 ref 仍可读取已经物化的会话；不把 token/媒体 URL 混入持久 ref。运行 `node --test apps/design-provider/test/resource-protocol.test.ts`，先确认新测试失败。
- [ ] 增加协议类型，现有 DesignResourceRef 增加可选 publisherId，不改变 kind/id/version/digest 的既有含义：

```ts
export interface DesignResourceSource {
  kind: 'respub' | 'monkeyai'
  // 完整 base，例如 https://hub.monkeycode-ai.com/api/design
  // 或 https://<server>/api/v1/design-resources；不得只存 domain。
  baseUrl: string
  publisherId: string
}
export interface DesignResourceSnapshot {
  publisherId: string
  releaseId: string
  schemaVersion: 1
  digestSchema: 'design-content-v1'
}
export interface DesignMediaRef {
  source: DesignResourceSource
  snapshot: DesignResourceSnapshot
  resource: { kind: 'template' | 'style'; id: string; digest: string }
  path: string
}
```

- [ ] 为 DesignCatalogItem 增加可选 previewMedia/previewVideoMedia 描述及持久无 token 的来源信息；`previewUrl` 仅作为内存展示值，不允许序列化到选中 ref。新增 catalog taxonomy 类型，不把 direction 强行加成用户任务必选项。
- [ ] 新增 runtime ACP `_monkeyai/design/resources/config`、`_monkeyai/design/resources/token`（ACP 方法名，不是 HTTP 路径；HTTP 仍是 `/api/v1/design-resources/config` 与 `/token`）；新增 UI MCP 工具 `design_resource_media` 获取/刷新媒体 URL。同步协议工具名、输入 schema 和 provider 声明。
- [ ] `design_resource_media` 仅返回短期签名URL及 expires_at，原始 token 不作为独立 UI 字段；所有 ref 序列化保留 publisherId，明确删除 token、签名URL及运行时凭据。
- [ ] 执行 `node scripts/gen-go-methods.mjs` 后运行 `node scripts/gen-go-methods.mjs --check`、`pnpm --filter @monkeyai/protocol typecheck` 及新测试，预期通过。

## D2. runtime 控制面配置、短期凭据和受限桥接

**文件：** 新增 `apps/runtime/internal/controlplane/{design.go,design_test.go}`、`apps/runtime/internal/app/{design.go,design_test.go}`；修改 `app.go`、`methods.go`、`methods_table.go`；修改 `apps/runtime/internal/httpserver/server.go`，新增 `design_test.go`；修改 `apps/runtime/cmd/monkeyai-runtime/main.go`，对应 guidelines.md。

- [ ] 写 fake MonkeyAI 测试，断言配置走当前 ServerURL、Token 请求使用 runtime opts.MachineID；切账号清空缓存；旧请求迟到不写入新账号。运行 `go -C apps/runtime test ./internal/controlplane ./internal/app -run TestDesign -v`，先确认失败。
- [ ] 在 controlplane API 上封装以下固定接口，不接受 Web 指定任意服务器或机器身份：

```text
GET /api/v1/design-resources/config
POST /api/v1/design-resources/token
body: {"machine_id":"runtime.opts.MachineID","target":"respub或monkeyai-media"}
response: {"token":"短期JWT","expires_at":"RFC3339时间"}
```

`config` 必须解析 `respub.base_url`（未配置时 `respub:null`）、`monkeyai.base_url`（完整 `/api/v1/design-resources`）、`publisher_id`、`monkeyai.available/snapshot`；不缓存 secret。`token` 端点属于 MonkeyAI 控制面，不复用 hub 设计 JWT 调用管理面，也不受 respub base 影响。给 hub 签 token 用 `target=respub`，本地媒体用 `target=monkeyai-media`；两者不混用。

- [ ] 令牌只在 runtime/provider 内存缓存，提前30秒续期，同目标刷新 singleflight。runtime 自身 OAuth 继续由现有 identity 管理，不传给 Web 或 design-provider。
- [ ] 为 design-provider 的本地 MonkeyAI JSON/ZIP 请求增加 `{monkeyai.base_url}/` 流式桥接；放在 httpserver 的 Host/Origin 和本机 Bearer 检查之后。仅接受 GET/HEAD 和约定 `/catalog/...`、`/design-systems/{id}/download`，不把控制面 `/config`、`/token` 当资源路径，也不接受 `/openapi/...`。不接受 URL 参数指定任意目标，不透传调用者 Authorization；路径必须位于 config 返回的完整 base 之下。
- [ ] 桥接通过 controlplane.API.Fetch 给当前 MonkeyAI 加 OAuth，限制响应大小/超时、保留文件 Range/ETag，去掉 Set-Cookie 等无关头。媒体 UI 仍直接请求服务端 query token URL；此桥接不替代媒体设计。
- [ ] controlplane.API.Fetch 对非2xx返回结构化 Error；桥接据此保持 HTTP 状态并输出脱敏的兼容错误，不把原始 HTML/鉴权正文或控制面 OAuth 写入响应。GET 的JSON上限4 MiB、ZIP上限100 MiB，目录20秒、ZIP60秒超时；跨域重定向拒绝。
- [ ] main.go 注入 Options.DesignResources handler，退出/换账号取消在途请求并清缓存；运行 `go -C apps/runtime test ./internal/httpserver ./internal/controlplane ./internal/app`，预期越权路径拒绝、二进制不经 base64 ACP、OAuth 不泄露。

## D3. provider 统一资源客户端和回退状态机

**文件：** 新增 `apps/design-provider/src/catalog/{resource-client,resource-client.test,resource-errors}.ts`；修改 `capability.ts`、`index.ts` 依赖注入；新增协议夹具。

- [ ] 用本地 HTTP fake 写状态测试：respub 首选、超时/500 回退、401 仅刷新一次、403 不回退、404 不替换、发布者不同拒绝、回退摘要不一致拒绝。运行 `node --test apps/design-provider/src/catalog/resource-client.test.ts`，先确认失败。
- [ ] 补伪造媒体描述测试：Web 传入恶意 baseUrl/path 不能让 provider 向任意主机带 JWT；实际 URL 只从 runtime 可信配置与已验证快照中的媒体路径生成，不信任描述中的 baseUrl。
- [ ] 将网络和身份依赖显式注入，避免库内读取全局服务器配置：

```ts
interface ResourceTransport {
  config(): Promise<ResourceConfig>
  token(target: 'respub' | 'monkeyai-media', refresh?: boolean): Promise<ShortToken>
  monkeyAI(path: string, init?: RequestInit): Promise<Response>
  remote(url: string, init?: RequestInit): Promise<Response>
}
// ResourceConfig/ShortToken 为 D2 响应的显式 TypeScript 类型，定义在本文件。
// ResourceConfig 保存完整 respub.base_url 与 monkeyai.base_url，
// 不从 domain 拼 /api/design，也不把 token 端点和资源 base 混在一起。
// monkeyAI 由 capability 组合根通过受限 runtime 本机桥接实现。
```

- [ ] 客户端提供 `snapshot()`、`list(kind,params)`、`detail(ref)`、`download(ref)`、`media(ref,refresh)`；snapshot 先绑定 publisher/release，响应时验证固定版本。所有 JSON 解析做字段检查，不把 HTML/WAF 页面当空目录。请求 URL 统一经 0.1 的 join 规则生成；respub 源追加到 `respub.base_url`，MonkeyAI 源追加到 `monkeyai.base_url`，token 调用固定为 config 所在控制面的 `/api/v1/design-resources/token`。
- [ ] 回退先查 fallback 当前快照，再按 publisher/kind/id 比较 content_digest；相同才以回退版本完成下载。原始选择摘要保持不变，执行来源单独记录，不能仅篡改原 ref.version 绕过校验。
- [ ] 为探测设置明确20秒目录超时、单请求一次鉴权刷新，单次操作不在两端无限跳转。multipart/AI网关不经过此客户端。测试验证失败原因可见且无 token 日志。

## D4. 目录、taxonomy、Logo 工具统一接线

**文件：** 修改 `apps/design-provider/src/catalog/{catalog,catalog.test}.ts`、`src/{ui,capability}.ts`、`src/canvas/{tools,service}.ts`；修改 `packages/protocol/src/design.ts` 目录参数与 UI 工具 schema；测试 `apps/design-provider/test/design-session.test.ts`。

- [ ] 增加目录金样测试：列表/详情 publisher、id/version/digest 一致，styles 和 systems 不读 bundled；Logo 池、Logo 搜索/详情与 UI 使用同一个客户端。运行 `node --test apps/design-provider/src/catalog/catalog.test.ts`，先确认新断言失败。
- [ ] 替换 catalog.ts 的固定 base 与 safeMediaUrl 基准；从 resource-client 解析响应，保留已有 localizedPrompt 等兼容字段。
- [ ] 移除 resource=style/design-system 直接返回本地 JSON 的分支，按分页拉完整目录；不要仅替换 CatalogGet 后仍让内置分支提前返回。
- [ ] 提供 taxonomy capability 查询，保留分类原始 ID、多对多关联和计数。UI/工具的 mode 映射共享显式表：slide_deck→deck，prototype→prototype，image/logo→image，不从中文标题推断分类 ID。
- [ ] CanvasTools 的 catalogGet 注入点升级为同一客户端；saveCatalogPreview 验证当前来源 origin/路径，去固定 storage 域名；下载 Reference 时使用选定快照和对应 token，保留5 MiB/图片格式限制。针对性测试 PASS。

## D5. 模板、风格和设计系统异步准备

**文件：** 修改 `apps/design-provider/src/task/{template,task}.ts`、`src/catalog/design-resources.ts`、`src/capability.ts`、`src/ui.ts`；新增 `src/catalog/remote-resources.test.ts`；修改现有模板/设计资源及会话测试。

- [ ] 写远程准备测试：系统 ZIP 含 DESIGN.md/tokens.css/components.html；点号 ID 可物化；包字节错误不写上下文；本地已物化旧会话无需联网。运行 `node --test apps/design-provider/src/catalog/remote-resources.test.ts`，先确认失败。
- [ ] 用以下异步准备与同步写入边界，避免把现有同步 task 初始化函数偷偷改成未等待 Promise：

```ts
interface PreparedResourceSet {
  style?: PreparedDesignResource
  designSystem?: PreparedDesignResource
  template?: PreparedDesignTemplate
}
// prepareResources(selection) 先完成验证与文件准备；
// initializeDesignTask(..., preparedResources) 再同步写上下文。
// persistDesignStyleDecision/persistDesignSystemSelection 接受已准备资源。
```

- [ ] task/template.ts 通过客户端拿来源/版本、下载哈希与 ZIP，保留 redirect:error、同源可信校验、路径/数量/大小和 symlink 限制。校验业务摘要与下载产物摘要各自含义，不混用。
- [ ] 风格使用远程完整详情生成 STYLE.md；系统按 metadata 的角色验证三文件；物化目录用 publisher/kind/id/digest 的哈希，原始 id 写 manifest，避免点号或特殊 ID 破坏 safePath。
- [ ] capability 创建阶段和 UI 后续选风格/系统阶段先 await 准备成功，再更新持久上下文和任务文件；失败时保持旧选择。缓存键包含账号/发布者/类型/ID/摘要，token 不落盘。
- [ ] 运行 provider 的 `pnpm --filter @monkeyai/design-provider test`；预期旧任务文件继续可读，新远程选择不经过 bundledRef 校验。

## D6. Web 目录与媒体 token URL

**文件：** 修改 `apps/web/src/features/sessions/{DesignResourcePicker,DesignTaskPicker}.tsx`、`design-system-catalog.ts`、`store.ts`、`apps/web/src/services/design/index.ts`；新增 `apps/web/src/features/sessions/design-resource-media.ts`、`apps/web/test/design-resource-media.test.ts`；修改有关 guidelines.md。

- [ ] 写 URL 纯函数测试，确保原 query 的 snapshot 保留，token 只出现一次，刷新会替换旧值：

```ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { withMediaToken } from '../src/features/sessions/design-resource-media.ts'
test('保留快照并替换媒体Token', () => {
  const u = new URL(withMediaToken('https://example.test/a?snapshot=r1&token=old', 'new'))
  assert.equal(u.searchParams.get('snapshot'), 'r1')
  assert.deepEqual(u.searchParams.getAll('token'), ['new'])
})
```

- [ ] 实现纯函数，运行 `node --test apps/web/test/design-resource-media.test.ts` 从失败到 PASS：

```ts
export function withMediaToken(value: string, token: string): string {
  const url = new URL(value)
  url.searchParams.set('token', token)
  return url.href
}
```

- [ ] DesignResourcePicker 的 design-system 分支也调用远程 designCatalog；删除运行时对 loadBundledDesignSystems 的调用。风格缩略图/建议卡片使用服务给定 URL，不再拼本地 `/design-styles/`。
- [ ] UI 经 `design_resource_media` 获取当前 URL；onError 时刷新一次，连续失败展示不可用，避免无限重载。视频保留 currentTime，更新 token URL 后 loadedmetadata 恢复可用播放位置。
- [ ] taxonomy 接入模板筛选器；模板选择项持久化仅保存 ref 与无 token 来源，图片/视频展示 URL 仅内存保存。已有 design-system-zh 翻译可作显示回退，但不能过滤远程未知 ID。
- [ ] 运行 `pnpm --filter @monkeyai/web test`、`pnpm --filter @monkeyai/web typecheck`，预期通过；用浏览器实际验证目录、图片和视频刷新。

## D7. 生命周期、契约金样和静态资源切换

**文件：** 修改 `apps/design-provider/src/catalog/resource-client.test.ts`、`apps/design-provider/test/design-session.test.ts`；新增 `apps/web/test/design-resource-selection.test.ts`、`apps/runtime/internal/controlplane/design_test.go`；更新 `docs/{RUNTIME-ARCHITECTURE,DESIGN-CANVAS-ARCHITECTURE}.md` 及受影响 guidelines.md。

- [ ] 测试账号/服务端切换：旧 JWT、旧本机桥接请求、旧目录返回不能污染新 profile；取消在途操作，旧选择要求新源重新校验。
- [ ] 测试 UI 选定 ref 经 sessions store、runtime 会话载荷、provider task.resourceRef 往返后 publisherId 不丢失；所有序列化拒绝 token URL。
- [ ] 读取两端响应金样验证 provider parser；原摘要不一致时错误必须为资源版本冲突，不伪装网络空目录。
- [ ] 审查内置三 JSON 与96张图片的实际引用。首期只停用新资源选择入口的 bundled 回退，保留有真实调用/打包用途的旧资源；只有确认无引用后另行清理，不能在本任务顺手删除用户文件。
- [ ] 运行 `pnpm --filter @monkeyai/design-provider typecheck`、provider test、web typecheck/test、`pnpm test:runtime-go`、`pnpm check:layers`；新增 ACP 方法同步契约夹具后运行 `pnpm contract`，预期通过。

## D8. 本地端到端验收与交付

**前置：** respub R8、MonkeyAI M1–M7，在专用测试环境准备同一发布夹具。

- [ ] 启动应用验证三种选择：模板、风格、系统；网络面板显示优先 respub，JSON/ZIP Bearer，媒体 query token，下载无302。
- [ ] 断开 respub，MonkeyAI 已导入相同内容时继续准备；已导入不同摘要时明确提示重新选择，任务上下文和文件不写入错误资源。
- [ ] 让 JWT 到期，图片/视频刷新后恢复；关闭两端网络，已物化旧会话继续可读，新资源获取明确不可用。
- [ ] respub 发布 R2 时保持一个 R1 选择操作在途，下载必须仍固定R1；日志/上下文/ZIP不含 token。
- [ ] 重跑 D7 命令并记录浏览器实际结果，更新 `docs/superpowers/plans/2026-10-16-design-resource-desktop.md` 的验收记录；若用户要求提交，仅提交本阶段文件。

**完成定义：** 新选择的目录与资源包不再依赖内置 catalog；两源同内容可回退，不同内容不静默替换；OAuth 和上游密钥不进入 provider/Web，媒体按用户指定 query JWT 方式访问。
