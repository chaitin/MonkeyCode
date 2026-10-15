# MCP 工具名与服务名技术方案

状态：已实施（2026-10-15），基线 `e0001773`。第 2 节的链路分析与行号是实施前（2026-10-14，`0eb91454`）的现状；与方案不同的实施细节见第 12 节。

范围：desktop，即 runtime、web、协议包和契约测试。服务端与 OhMyAgent 的改动不在本方案内，只在第 8、9 节列出需要对方配合的约定。

## 1. 现象

用户在会话里用「查找工具」一次装载了 20 个连接器工具，下一次请求被模型接口拒绝：

```text
API error 502 (Bad Gateway): ... Invalid 'tools[38].name': string too long.
Expected a string with maximum length 128, but got a string with length 130 instead.
```

- 此后这个会话每一轮都失败，用户再发「测试大模型」也一样。
- 界面提示「模型服务暂时不可用，稍后重试。」，但重试不会好。
- 「查找工具」的结果在界面上只显示了第一个。

事件日志里能完整看到的那个工具名有 113 个字符。报错的 130 个字符的工具在其余 19 个结果里，名字结构相同。

## 2. 完整链路

路径约定：runtime 相对 `apps/runtime/internal/`，引擎相对 `vendor/ohmyagent/internal/`，前端相对 `apps/web/src/`。

### 2.1 下行：名字怎么拼出来、怎么到模型

```text
控制面  /api/v1/connectors、/api/v1/resources/resolve
        connector.id、connector.tools[].name（本例自带 cs-…__wanzhong__wanzhong__ 前缀）、mcp_gateway.url
          │
runtime Library.Configuration（session/library.go:1751-1795）
        本机 MCP：服务名 = 用户填写的名字
        服务端连接器：服务名 = store.ConnectorName(id) = "c" + base36(uuid)；白名单 = tools[].name
        Capabilities.Decorate 再追加宿主能力的服务（session/capabilities.go:552）
          │ session/create、session/resources/update 的 resource_config.mcp_config.servers
引擎    ResolveConfig（mcp/policy.go:58）：服务名不能含空白、/、__，不能重名；有一个不合格，整份配置被拒
          │ 连接服务，tools/list
        注册为延迟工具 "mcp__" + 服务名 + "__" + 工具名（mcp/runtime.go:227），不校验长度和字符
          │ ToolSearch、ToolLoad、预加载、模型直接调用
        提升为已装载（tools/search.go:84、agent/loop.go:3625），常驻会话注册表（tools/mcp_catalog.go:39-77）
          │ 之后的每一次请求
        ToolRegistry.Definitions() → 各协议原样转换（provider/openai_responses.go:402）
          │
模型接口 Responses 协议的 tools[i].name 上限 128，请求被拒（invalid_request_error），网关包成 502
          │
引擎    error 事件 "API error 502 …"
runtime EngineErrorReason（store/display.go:200-228）按状态码 ≥ 500 归为 upstream_unavailable
web     「模型服务暂时不可用，稍后重试。」
```

报错路径是 `tools[38].name`，对应 Responses 协议的请求体；Chat Completions 的写法是 `tools[i].function.name`。

### 2.2 回程：调用、审批、展示、上报

| 环节 | 位置 | 用到的名字 |
|---|---|---|
| 执行 | 引擎按注册名找到适配器，用原始工具名调用服务（`mcp/runtime.go:227`）；不在注册表的延迟工具被自动提升（`agent/loop.go:3625`），否则把 unknown tool 错误回给模型（`agent/loop.go:3739`） | 完整工具名 |
| 审批记忆 | 「总是允许」按完整工具名写入 `<项目>/.ohmyagent/settings.json`（`transport/stdio.go:2743`、`config/rules.go:17`） | 完整工具名 |
| 工具卡片 | runtime `ToolTitle`（`store/display.go:71`）；web 对 MCP 工具退回原名（`entities/tool-call/presentation.ts:122-167`），详情直接显示 `call.name`（`ToolDetails.tsx:222`） | 用户看到的是 `mcp__ccy6t9…__cs-…` |
| 用量上报 | 轮次开始时冻结快照和「服务名 → 连接器 ID」表（`reporting/service.go:244`、`session/reporting.go:65-70`）；工具调用按 `__` 切出服务名查表（`reporting/collect.go:120-134`）；本机服务的 `resource_key` 取服务名（`reporting/types.go:221-230`） | 服务名 |
| 事件正文 | 工具结果事件截到 500 字（`agent/loop.go:3695`），所以界面只看到 20 个结果里的第一个；模型拿到的是完整列表 | — |

### 2.3 长度构成

| 段 | 本例 | 长度 | 谁决定 |
|---|---|---|---|
| `mcp__` 与 `__` | | 7 | 引擎固定 |
| 服务名 | `ccy6t9i7xwzqradlmo4kl8txy` | 25（最长 26） | desktop |
| 网关前缀 | `cs-5523262c2b45d5b38433c2757e__wanzhong__wanzhong__` | 51 | 服务端 |
| 原始工具名 | `wzcrmbusinesschancehistorylist` | 30（报错的那个推算为 47） | 上游 MCP |
| 合计 | | 113（报错的那个 130） | |

### 2.4 名字规则

模型接口对工具名的要求（第 11 节有来源）：

| 协议 | 规则 |
|---|---|
| OpenAI Chat Completions | `^[a-zA-Z0-9_-]{1,64}$`（官方 API 参考） |
| OpenAI Responses | 文档未写明；这次报错实测上限 128 |
| Anthropic Messages | `^[a-zA-Z0-9_-]{1,128}$`（官方文档，2026-09 由 64 放宽） |

经网关转发时，实际上限还取决于网关背后的上游，可能比协议文档更严。

desktop 送进引擎的服务名有三个来源：

| 来源 | 名字 | 现有约束 |
|---|---|---|
| 服务端连接器 | `c` + base36(uuid)，最长 26 | 由 uuid 生成 |
| 本机 MCP | 用户填写 | 只禁止空白、`/`、`__`（`store/localconfig.go:455`、`LocalToolDialog.tsx:42`）；中文、`.`、任意长度都能保存 |
| 宿主能力 | `monkeyai_browser`、`monkeyai_browser_ui`、`monkeyai-render`、`monkeyai-canvas`、`monkeyai-media`、`monkeyai-design` | 清单规则 `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`（`capability/manifest.go:130`） |

### 2.5 连接器服务名还被当成什么用

| 用途 | 位置 | 形式 |
|---|---|---|
| 引擎服务名，即模型看到的工具名前缀 | `library.go:1795` → `mcp/runtime.go:227` | `mcp__<名字>__<工具>` |
| 偏好里的开关键（全局 `prefs.json` 与每个会话的 `meta.resourcePreferences`） | `library.go:1294、1302、1431、1486-1496、1659、1856`，`store/localconfig.go:734-739` | `mcp/<名字>` |
| 偏好里的单工具开关 | `library.go:1869`，`store/localconfig.go:736` | `tool_states[<名字>]` |
| 给前端的 `runtimeName` | `app/resources.go:849` | 前端既用它拼偏好键（`ToolsSection.tsx:51、105-121`，`store.ts:321`，`capability-choices.ts:63-72`），又用它对齐引擎快照（`capability-choices.ts:136-153`） |
| 引擎资源快照 | `resources/manager.go:520-536` | `mcp-server/<名字>`、`mcp-tool/<名字>/<工具>` |
| 能力开关反查 | `session/manager.go:1605-1606` 把 `mcp/` 后面那段当服务名找宿主能力 | `mcp/<名字>` |
| 用量上报 | `session/reporting.go:65-70` → `reporting/types.go:221-230` | 名字 → uuid；对不上就记成本机 MCP |
| 审批记忆 | 见 2.2 | 完整工具名 |
| 契约测试与文档 | `packages/contract/test/resources.test.ts:26`、`goldens/resources.json`、`RESOURCE-CONFIG.md` §2 §9、`SESSION-REPORTING-SPEC.md` | `<connector-name>`、`c<base36>` |

偏好这两行已经落盘在全局偏好和全部历史会话里，这个名字一直改不动的原因就在这里。同一份偏好里的 `connector_bindings` 倒是一开始就按 uuid 存。

### 2.6 核对过、不受影响的地方

- 专家的连接器依赖：`connector_providers.identifier` 是连接器 uuid（`library.go:1151`），引擎按 `Connector.Provider` 匹配（`mcp/policy.go:95-125`），与服务名无关。
- 会话 meta 的 `resourceIds` 只含规则、技能、专家（`resources.go:673-681`）；草稿只有正文和附件（`store/profile.go:57-65`）。
- 连接器白名单、工具开关的内层键都是原始工具名，不带前缀。
- 引擎不校验历史消息里的工具名是否还在当前工具列表里；会话中途关掉连接器已经是这种情况。
- 上报给服务端的 `resource_key` 是 `connector:<uuid>`，`target` 只含工具名。

## 3. 问题清单

| # | 问题 | 后果 |
|---|---|---|
| P1 | 连接器服务名把整个 uuid 编进去，同时还是偏好键、`runtimeName`、上报依据 | 前缀白占 25 个字符；名字改不动 |
| P2 | 本机 MCP 名字直接进工具名，不检查字符和长度 | 中文、`.`、超长名字保存成功，工具一装载整轮就失败 |
| P3 | `Configuration` 的去重（`library.go:1797-1803`）只跳过后续处理，没有去掉重复项，而引擎遇到重名会拒绝整份配置 | 名字一旦重复，会话起不来 |
| P4 | 超出上限的工具没有定义好的处理 | 一个工具拖死整个会话 |
| P5 | 报错只按状态码分类 | 请求被拒显示成「暂时不可用，稍后重试」 |
| P6 | 界面直接显示引擎里的完整工具名 | 用户看到一串哈希 |

## 4. 身份模型

一个 MCP 服务有三种身份，各管各的，不再混用：

| 身份 | 本机 MCP | 服务端连接器 | 宿主能力 | 用在哪 |
|---|---|---|---|---|
| 服务键：偏好里的身份，持久化 | 名字 | `server/<uuid>` | 名字 | `enabled["mcp/" + 键]`、`tool_states[键]`、`mcp_tool.server`、前端连接的 `id` |
| 引擎服务名：运行时派生，不持久化 | 合规就用名字，否则 `l` + 哈希 | `c` + 哈希 | 名字 | `resource_config` 的 `name`、模型看到的前缀、引擎快照、配置视图的 `runtimeName` |
| 显示名 | 名字 | 目录里的 `name` | 能力名 | 界面 |

- 连接器的服务键改为 `server/<uuid>`，与 `rule/server/<uuid>`、`skill/server/<id>` 同一个写法；本机名字不能含 `/`，所以不会和本机的键混淆。
- `runtimeName` 保持字面意思：引擎里的服务名。它的值从旧编码变成新的短名，只用于对齐快照、工具调用和上报，前端不再拿它拼偏好键。
- 引擎服务名以后可以随时再换，不涉及任何持久化数据。

## 5. 设计

### 5.1 引擎服务名分配

规则：

- 本机名字只含 `A-Z`、`a-z`、`0-9`、`_`、`-` 且不含 `__`，直接用原名，不限长度。
- 其余派生：前缀字母（本机 `l`，连接器 `c`）+ base36(大端 uint64(sha256(种子) 前 8 字节) mod 36^n)，左补 0 到 n 位。种子：本机是名字，连接器是小写 uuid。n 依次取 6、8、12；12 位仍冲突（概率可以忽略）就取 sha256 的前 32 位十六进制。
- 分配顺序：合规的本机名先占位，再派生不合规的本机名，最后派生连接器。同一档 n 上，候选与已占用的名字或其他候选相同的，整组进入下一档，所以结果与输入顺序无关。
- 全集：本机全部服务（含停用的）加上账号的连接器目录（再并上解析结果里目录外的连接器），而不是单个会话启用的子集。这样同一账号下各会话的名字一致。
- 宿主能力名由我们定，按约定都是 `monkeyai-*` 或 `monkeyai_*`，带 `-` 或 `_`，而派生名只含小写字母和数字，两者不会相撞。万一相撞，`Capabilities.Decorate` 现有的撞名逻辑（`capabilities.go:556-567`）会停用该能力并报 `mcp_name_conflict`。清单校验不另加规则，免得 Go、TS 的 `parseCapabilityManifest` 与清单 Schema 三处不一致。

本机名字只按字符决定要不要派生，不按长度：

- 能不能通过，取决于「服务名 + 工具名」的总长和当前模型的上限。只看服务名长度定一个上限，既不充分（名字短、工具名长照样超），也不必要（名字长、工具名短也能过），定多少都是拍脑袋。
- 字符是唯一能静态判定的硬性要求：中文、`.`、空格在任何协议下都不合法。
- 长度放到知道完整工具名的地方判断（5.5）。
- 这样合规的本机名字一个都不变，不会引发审批重问、历史对不上。

也考虑过本机名一律派生：前缀固定 14，最省长度；但所有本机工具都会改名，模型也看不到 `github` 这类有意义的服务名。服务名长到导致超限的情况很少，不值得。

结果：连接器前缀固定 14（`mcp__` + 7 + `__`），只有冲突时才变长；本机前缀是 7 加名字长度，派生的同样是 14。本例连接器的 uuid 是 `061374c2-09a3-41e2-aea3-d41f98e18e96`，得到 `coqwcog`，工具名从 113 降到 95；报错的那个从 130 降到 112。

用 sha256 而不截取 uuid：如果服务端用时间序 uuid（v7），相近时间创建的连接器前几位会相同。

实现：新文件 `session/servernames.go`，`Library` 提供 `ServerNames()`，按当前的本机 MCP 与连接器目录现算两张表：本机名字 → 引擎名、连接器 ID → 引擎名。

### 5.2 偏好迁移

旧键 `mcp/<旧名>`、`tool_states[<旧名>]` 存在两处：全局 `prefs.json` 的 `resources`，以及每个会话 meta 的 `resourcePreferences`。迁移做到精确，不靠猜：

```go
// MigrateConnectorKeys 把按旧服务名记的连接器偏好改记到服务键下，返回是否有改动。
// 只处理 ids 里的连接器：旧名由 ID 算出；新旧键并存时以旧键为准，旧键一律删除。
func MigrateConnectorKeys(p ResourcePreferences, ids []string) (ResourcePreferences, bool)
```

- **ID 从哪来**：账号连接器目录、偏好里 `connector_bindings` 的键（本来就是 uuid）、专家依赖的连接器 ID。每个需要连接器偏好的地方本来就是按 ID 查的；目录还没同步下来时，能被解析的连接器也只有绑定和专家依赖里的这些，它们的 ID 都已知。
- **全局偏好**：`LocalConfig.ResourcePreferences()` 读出时转换，ID 来源由组合根注入（`app/app.go:104-136`，接到 `ResourceSync.Connectors()`）；有改动就在 `LocalConfig.mu` 下写回一次。
- **会话偏好**：`Resources.preferences(s)`（`resources.go:429-448`）是会话偏好的唯一读出口，在这里转换，有改动就经 `writeState` 写回。没再打开过的旧会话保持原样，打开时再转。
- **为什么不反解旧名**：反解 base36 会把以 `c` 开头、全是小写字母数字的本机名字误当成连接器；按已知 ID 正向计算旧名就没有这个问题。已删除连接器留下的旧键认不出来，留着不影响任何逻辑。
- **降级影响**：迁移写回后，回退到旧版本时旧键已不在，连接器开关回到默认值。

### 5.3 runtime 改动

| 位置 | 改动 |
|---|---|
| `store/localconfig.go:58-63` | 删除公开的 `ConnectorName`；新增 `ConnectorServerKey(id)`（`server/<uuid>`）、`ConnectorEnabledKey(id)`（`mcp/server/<uuid>`）、`MigrateConnectorKeys`；旧编码改为包内私有，只供迁移使用 |
| `store/localconfig.go:205-225` | `ResourcePreferences()` 读出时迁移，ID 来源可注入 |
| `store/localconfig.go:725-739` | `connector_credential` 用新键：清 `tool_states[server/<uuid>]`，开 `mcp/server/<uuid>` |
| `engine/types.go:80` | `MCPServer` 加 `PreferenceKey string \`json:"-"\``，即服务键，不发给引擎 |
| `session/servernames.go`（新） | 5.1 的分配规则 |
| `library.go:1294、1302、1431、1486、1491、1496、1659` | 换成 `store.ConnectorEnabledKey` |
| `library.go:1751-1795` `Configuration` | 本机服务 `Name` 取派生表、`PreferenceKey` 取原名；连接器 `Name` 取派生表、`PreferenceKey` 取 `ConnectorServerKey(id)` |
| `library.go:1797-1810` | 去重真正去掉重复项；`policyDisabled` 按 `Connector.ID` 比较，不再比名字 |
| `library.go:1856、1869` | 开关和单工具开关按 `PreferenceKey` 查 |
| `capabilities.go:607` | 宿主能力服务的 `PreferenceKey` 等于名字 |
| `resources.go:429-448` | 会话偏好读出时迁移并写回 |
| `resources.go:684、1124、1287`（及 `1586` 清空处） | 这三处记录已生效配置的指纹，同时记下「引擎服务名 → 服务键」；抽成一个函数 |
| `session/reporting.go:65-70`、`reporting/types.go:205-230` | 上报改用记下的表：服务键是 `server/<uuid>` 的记 `connector:<uuid>`，其余记 `connector:local:<服务键>`。本机名字被派生时，上报仍是用户的原名 |
| `session/manager.go:1605-1606` | 这里把服务键当成服务名去查宿主能力：对宿主能力成立；连接器的键是 `server/<uuid>`，查不到能力，结果也对。改为显式跳过 `server/` 开头的键，并注明这个前提 |
| `app/resources.go:843-850` | 连接器行的 `runtimeName` 取派生表 |
| `app/resources.go:912-918` | 本机 MCP 行加 `runtimeName` |

### 5.4 前端与协议改动

| 位置 | 改动 |
|---|---|
| `packages/protocol/src/runtime-resources.ts` | 导出 `connectorServerKey(id)`；注释写明 `tool_states` 的键与 `mcp_tool.server` 是服务键 |
| `features/settings/store.ts:98` | `ServerConnector.runtimeName` 注释改为「引擎里的服务名，只用于对齐快照与工具调用」；本机 MCP 的视图类型加 `runtimeName` |
| `features/settings/store.ts:321`、`ToolsSection.tsx:51、105、108、121`、`capability-choices.ts:63-72` | 连接器偏好键改用 `connectorServerKey(connector.id)` |
| `capability-choices.ts:129-168` `toolChoices` | 连接以服务键为身份，快照经 `runtimeName` 换回服务键，见下 |
| `ConversationCapabilities.tsx:89` | 不用改：`connection.id` 已是服务键 |

```ts
// toolChoices：连接以服务键为身份；快照与工具调用里出现的是引擎服务名，先换回服务键
const keyOfRuntime = new Map<string, string>([
  ...config.mcp.map(s => [s.runtimeName, s.name] as const),
  ...config.server.connectors.map(c => [c.runtimeName, connectorServerKey(c.id)] as const),
])
const keyOf = (runtimeName: string) => keyOfRuntime.get(runtimeName) ?? runtimeName  // 宿主能力：键就是名字
const keys = new Set([...config.mcp.map(s => s.name), ...config.server.connectors.map(c => connectorServerKey(c.id))])
for (const item of items) {
  if (item.kind === 'mcp_server') keys.add(keyOf(item.name))
  if (item.parent_id?.startsWith('mcp-server/')) keys.add(keyOf(decodeName(item.parent_id.slice('mcp-server/'.length))))
}
const connections = [...keys].map(key => {
  const catalog = config.server.connectors.find(c => connectorServerKey(c.id) === key)
  const local = config.mcp.find(s => s.name === key)
  const runtimeName = catalog?.runtimeName ?? local?.runtimeName ?? key
  // 快照项与子工具按 runtimeName 匹配；selected、tool_states、change 一律用 key
  …
})
```

### 5.5 超出上限的工具（P4）

- 引擎（`95da852` 起）会把超过 128 字节的完整工具名缩成「截断的名字 + 12 位哈希」的别名，仍可调用，但不按协议缩短、也不清理字符。所以运行时只替它守两件事：Chat Completions（文档上限 64）的长度，以及所有协议都不接受的字符。上限取自交给引擎的那份模型配置（`engine.ModelConfig.ToolNameLimit`：Chat Completions 64，Responses 与 Anthropic 为 0 即交给引擎，未知协议按 64），记在会话上，模型目录一时取不到或换模型途中都不会按别的模型算。服务端如果在模型目录里给出更严的上限，以它为准（第 8 节）。
- 连接器的工具名在组装配置时就已知（解析结果的 `tools[]`）。`Configuration` 生成连接器白名单时，去掉字符不合规或「前缀长度 + 工具名长度」超过上限的工具（连接器前缀一般是 14），同时把它们写进黑名单：引擎把空白名单当成不限，专家的白名单、能力的收窄规则也会改写白名单，只有黑名单挡得住。全部被去掉的连接器按「没有可用工具」停用。宿主能力的工具名由我们定（最长的完整名 50），不在运行时过滤。
- 被去掉的工具记在下发配置的服务上（`MCPServer.DroppedTools`，不发给引擎），引擎接受配置时由 `Resources.sent` 记成不阻塞的 `tool_name_unsupported`，界面按引擎实际收到的配置在对应工具上说明原因。专家必需的连接器一个工具都下发不了时，新建、激活和热更新都给出阻塞原因「工具名不被当前模型接受」，不让引擎带着停用的必需连接器跑。
- 切换模型时，如果上限变了，重新下发资源配置：上限计入配置戳与失败重试戳，`SetModel` 成功后排一次资源更新。
- 本机 MCP 的工具名要等引擎连上服务才知道，runtime 无法预先过滤：超过 128 字节的由引擎缩短；Chat Completions 上 65–128 个字符的、以及字符不合规的，仍会让请求被拒。desktop 内能做的是 5.6 的报错分类；模型接口的报错只给序号和长度、不给名字，点不出是哪个工具。根治要在引擎已有的别名逻辑上按协议取上限并清理字符（第 9 节）。

### 5.6 报错分类（P5）

- `store/display.go` 的模式表在状态码分类之前加一条：工具定义被拒（`Invalid 'tools\[\d+\](\.function)?\.name'`、`tools\.\d+\.(custom\.)?name`）归为 `tool_name_rejected`。5xx 里带 `invalid_request_error` 的归为 `upstream_rejected`；只看 5xx，因为 OpenAI 的 401（密钥错误）与部分 429 也带这个类型，仍要按状态码归为鉴权失败、限流。
- 前端 `shared/errors.ts` 的 `REASON_KEYS` 和中英文案对应新增，例如「有工具的名字不被当前模型接受，请在工具菜单里关掉相关连接后重试」。
- 这两个码先只用于界面提示，不进上报的 `error_code` 白名单（`reporting/types.go`）：服务端对轮次报告有严格校验，未知值会让整轮被拒、该会话的上报暂停。服务端放开后再加（第 8 节）。

### 5.7 界面显示（P6）

- 工具卡片和详情里，把 `mcp__<runtimeName>__<工具>` 显示为「<连接名> · <工具>」，按 `runtimeName` 在配置视图里找连接器或本机服务；找不到就显示原名。实体层不能读设置，映射经 `ServerLabelsContext`（`entities/tool-call/server-labels.ts`）传下，由设置层的 `ServerLabelsProvider` 在应用根部提供。
- `CapabilitySearch` 结果的 `tool:mcp:<服务>:<工具>`（`capabilityName`）显示为「<连接名> / <工具>」。
- 工具输出正文（例如 `ToolSearch` 的结果文本）是原样输出，不改。

### 5.8 考虑过但不采用

| 做法 | 不采用的原因 |
|---|---|
| 保留旧编码作偏好键，只换引擎名（本方案第一版） | 偏好继续绑在一种编码上，`runtimeName` 名不副实，两套名字长期并存；5.2 能做到精确迁移，没有理由保留 |
| 反解旧名去识别旧键 | 会误伤以 `c` 开头的本机名字；按已知 ID 正向计算就够了 |
| 用显示名生成可读的服务名 | 显示名多为中文，转不成合法字符；用户改名会让会话中途换名字。服务端以后若提供稳定的英文标识，只改 5.1 的种子即可 |
| runtime 代理网关的 MCP，在代理里改工具名 | 每次调用多一跳，重复网关的职责 |

## 6. 兼容性

| 对象 | 影响 |
|---|---|
| 全局偏好、历史会话的偏好 | 读出时迁移，用户的选择不丢；回退到旧版本后连接器开关回到默认值 |
| 继续旧会话 | 历史里是旧工具名，新一轮用新名字，等同于会话中途关掉一个连接器再打开一个；工具列表变了，这个会话的提示缓存失效一次 |
| 「总是允许」的审批 | 连接器工具、被派生改名的本机工具会再询问一次 |
| 手写了完整工具名的地方（如子代理定义的工具白名单） | 要改成新名字 |
| 用量上报 | `resource_key` 不变；本机名字被派生时，上报仍用原名 |
| 名字本来合规的本机 MCP、宿主能力 | 无变化 |

## 7. 测试与实施

测试：

- Go
  - `store`：`MigrateConnectorKeys` 覆盖旧键迁移、新旧并存时旧键优先、`tool_states` 迁移、未知旧键不动、重复执行无改动、没有旧键时不复制。
  - `session/servernames`：确定性；合规本机名不论长短都保留；字符不合规的派生；冲突逐档加长；连接器避开本机名。
  - `library`：`Configuration` 的名字与 `PreferenceKey`；去重；`policyDisabled` 按 ID；超长工具被过滤并产生 issue。
  - `resources`：会话偏好迁移后写回；三处记录服务名表。
  - `reporting`：短名记为 `connector:<uuid>`；本机派生名记为 `connector:local:<原名>`。
  - `display`：新的报错模式。
  - 现有测试里的 `store.ConnectorName`（`library_test.go:170、285`，`resources_test.go:163`）换成新键。
- Web
  - `toolChoices` 在 `runtimeName` 与服务键不同时，仍能对齐快照项、子工具和问题提示，产生的 change 用服务键。
  - 设置页开关、草稿偏好写的是新键。
  - 工具卡片显示映射。
  - 夹具补上本机 MCP 的 `runtimeName`。
- 契约
  - `resources.test.ts` 改用新键，并新增一例：先写旧键，读回来已迁移。
  - 重新生成 `goldens/resources.json`：快照项换成短名占位，偏好里是 `mcp/server/<connector>`。
- 真引擎冒烟：`pnpm --filter @monkeyai/desktop smoke:resources`。
- 手工
  - 造一个工具名 98 个字符的连接器，查找工具后继续对话。
  - 本机 MCP 用中文名字。
  - 在 Responses 和 Chat Completions 模型之间切换。
  - 旧版本数据升级后，检查连接器开关与会话选择。

实施顺序：

1. 服务键与迁移（runtime、前端、协议、契约）。引擎名暂时仍用旧编码，对模型和引擎不可见，可以单独验证迁移。
2. 引擎服务名分配、`runtimeName` 换值、上报表、界面显示映射。
3. 超长工具过滤、模型切换时重新下发、报错分类。
4. 文档：`RESOURCE-CONFIG.md` §2 §7 §9，`SESSION-REPORTING-SPEC.md` 第 69、279、328 行，本文状态。

## 8. 需要服务端配合

改完后，模型看到的连接器工具名长度 = 14 + 网关返回的工具名长度。

- 网关返回的工具名去掉 `cs-…__wanzhong__wanzhong__` 这类前缀。连接器在客户端已经单独成一个命名空间，网关再加一层全局唯一前缀是重复的。
- 工具名预算：不超过 114 能过上限 128 的协议；要兼容上限 64 的协议，不超过 50。
- 网关遇到上游拒绝请求时原样返回 4xx，不要包成 502。
- 轮次报告的 `error_code` 接收校验放开 `upstream_rejected`、`tool_name_rejected` 两个码；放开后客户端再把它们加进上报白名单。
- 模型目录如果能给出每个模型实际的工具名上限（例如中转到更严的上游时），runtime 优先使用它。

## 9. 需要引擎配合（不在本方案内）

- 引擎 `95da852` 已把超过 128 字节的工具名缩成别名。还差两步：别名的上限按当前模型的协议取（Chat Completions 64），并清理协议不接受的字符。做完之后本机 MCP、宿主能力、连接器的工具名都由引擎统一兜住，运行时对 Chat Completions 的长度过滤可以去掉。
- 工具结果事件截到 500 字，界面看不全查找结果；可以考虑给查找类工具单独放宽。

## 10. 待确认

1. 回退到旧版本后连接器开关回到默认值，这个影响是否可以接受。

## 11. 参考

- [OpenAI：Create chat completion](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)：函数名最长 64，只能含字母、数字、下划线和连字符。
- [Anthropic：Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)：工具名须匹配 `^[a-zA-Z0-9_-]{1,128}$`。

## 12. 实施记录

与第 5 节不同或补充的地方：

- 会话偏好迁移用的连接器 ID 取自 `Library.ConnectorIDs()`（资源库自己的目录来源），不直接依赖资源同步对象；全局默认值的 ID 来源仍由 `app/app.go` 注入。
- 「引擎服务名 → 服务键」的对照在引擎接受配置时由 `Resources.sent` 记在会话上（`serverKeys`），创建、激活、热更新三处共用；上报 `Begin.Servers` 直接用它。
- 工具名上限计入配置戳（`configurationStamp`），`SetModel` 成功后排一次资源更新：换到上限不同的协议时按新上限重算，没变就不重发。
- 超限的连接器工具除了不进白名单，还写进黑名单：引擎把空白名单当成不限，专家的白名单、能力的收窄规则也会改写白名单；全部超限的连接器按「没有可用工具」停用。
- 契约金样只改了偏好里的 7 个键：测试先按旧服务名写默认选择，之后读出的都已是 `mcp/server/<connector>`；引擎服务名仍用 `<connector-name>` 占位，值换成派生名。

测试：`store/connectorkeys_test.go`、`store/display_test.go`、`session/servernames_test.go`、`session/resources_test.go`（旧选择迁移）、`reporting/reporting_test.go`（派生的本机名上报原名）；前端 `connector-context.test.ts`、`tool-details.test.ts`；契约 `resources.test.ts`。Go、前端、契约与真引擎契约套件均通过。

审查后（2026-10-15）的修订：

- 引擎在 `95da852` 里给超过 128 字节的工具名起了别名，运行时不再按 128 丢工具，只守 Chat Completions 的 64 和字符；见 5.5。
- 超限的连接器工具写进黑名单，全部超限的连接器停用；专家必需的连接器因此不可用时给出阻塞原因。
- 工具名上限记在会话上，取自交给引擎的那份模型配置，并计入失败重试戳。
- 没下发的工具按引擎接受的配置记录（`Resources.sent`），不在每次广播状态时重算；会话资源状态里的连接器带上 `runtimeName`，目录没同步下来时客户端也能把开关写到连接器 ID 的服务键上。
- 迁移时新旧键并存以旧键为准；读选择的路径上没有旧形状的键就直接返回；新会话的默认选择先按目录与专家依赖迁移再补默认值；激活时先认专家再读选择。
- 以下划线结尾的本机名字改用派生名；服务名与工具名共用一条字符规则。
- 撤回了清单校验里新加的两条规则（派生名形状、能力工具名 64），它们只在 Go 里生效，与 TS 的解析和清单 Schema 不一致。
- 「请求被拒」只在 5xx 里认 `invalid_request_error`，401、429 仍按状态码分类；`upstream_rejected`、`tool_name_rejected` 暂不进上报白名单。
- 界面在 ToolLoad 的目标、加载结果与插话等待提示里也显示连接名。

第二轮审查（2026-10-15）的修订：

- 目录里的模型换了协议、由 `ensureActive` 应用延期的模型配置后，再同步一次资源：之前只更新了上限，引擎里的工具过滤仍按旧模型。
- 「专家必需的连接器一个工具都下发不了」改按可用工具与丢弃记录判断（`MCPServer.NameBlocked`），不看白名单：专家的白名单会把过滤器改回它自己的清单，白名单因此不为空。
- 目录外、只来自解析结果的连接器和目录一起分配服务名：之前逐个补名不登记占用，两个 6 位哈希相同的连接器会同名，去重时丢掉一个。

