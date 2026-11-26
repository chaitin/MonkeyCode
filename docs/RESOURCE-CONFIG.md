# 资源下发与通知（规则 / 技能 / MCP / 专家）

> 本文是 `resource_config` 的权威契约：字段语义、磁盘布局、下发时机、通知链路与失败语义。
> 边界与不变量见 [ARCHITECTURE.md](ARCHITECTURE.md)；文件归属与写入方见 [LOCAL-STORAGE.md](LOCAL-STORAGE.md)。
> 要改本文描述的任何形状，先改本文再改代码。

## 0. 四条不变量

多设备职责（2026-10-17）：资源定义、连接器授权和凭据、分享归服务端账号；执行设备保留目录缓存、资源物化结果和自身的执行偏好。应用资源页面复用现有服务端接口，Desktop 可经本机 runtime 代理。目标会话选择与资源准备仍向目标 runtime 提交，不因为账号页面共享而改成本机配置。

资源编辑成功后，各 runtime 通过原有同步机制取得更新。界面分别展示服务端保存结果与目标执行端同步结果；同步失败不重发已确认的创建或修改。技能 ZIP／文件夹从控制端选取并上传到服务端；聊天附件使用目标 runtime 的上传协议。

1. **三类资源都不作为消息正文注入。** 规则、技能、MCP、专家一律经 `resource_config` 下发，不进 prompt 附件、不生成规则上下文缓存。
2. **资源正文物化成文件，资源引用只给「路径 + 版本 + 开关」。** 版本目录名就是内容摘要，所以换版本永远是新建目录 + 原子 rename，不存在原地改写；部署展示身份是独立的结构化 `identity`，不是规则正文。
3. **全量下发。** 三个资源列表都是整个账号目录，每项自带 `enabled`；不是增量 patch，也不是只发选中的。
4. **生效状态只以引擎快照为准。** 运行时不臆断资源是否装载成功，`ResourceSnapshot` 是唯一真相来源，客户端的展示与阻塞判断都基于它。

组装与下发集中在两个文件，其它模块不得自行拼 `resource_config`：

| 文件 | 职责 |
|---|---|
| `apps/runtime/internal/session/library.go` | 账号、本机与能力资源编目，目录快照、专家与规则选择 |
| `apps/runtime/internal/session/library_packages.go` | 本机资源读写与校验，技能与专家包按内容版本发布 |
| `apps/runtime/internal/session/library_connectors.go` | 连接器解析、凭证绑定清理与专家工具范围 |
| `apps/runtime/internal/session/library_configuration.go` | 编目与解析结果 → 引擎 `resource_config` |
| `apps/runtime/internal/session/library_lifetime.go` | 资源包租约、持久会话引用与版本回收 |
| `apps/runtime/internal/session/resources.go` | 会话级协调：激活时下发、变化时热更新、快照合并、状态广播 |

## 1. 磁盘布局

根目录 `<R>` = `<profileDir>/runtime/ohmyagent`（`store/resource-paths.ts`），既是引擎的工作目录，也是所有 `path` 字段的落点。

```text
<R>/
  rules/
    .monkeyai-managed.json                受管文件索引；清理时只删索引里的路径
    .catalog.json                         人类可读清单，永不作为离线权威或引擎配置
    .directory.json                       规则目录的冷启动缓存（见 §5 规则）
    team/<uuid>.md                        团队规则正文
    user/<uuid>.md                        个人服务端规则正文
    user/local/my-rules.md                「我的规则」
  skills/
    .packages.json                        独立技能包缓存索引
    team|user|shared/<skillId>/<package_sha256>/    独立服务端技能包（解压后）
    user/local/<name>/
      resource.json                       { id, name, description, version, origin, scope }
      <version>/SKILL.md …                本机导入的技能包
  experts/
    .packages.json                        专家与依赖包的引用记录（见 §6 回收）
    .skill-packages.json                  专家私有技能缓存索引
    team|user|shared/<expertId>/skills/<skillId>/<package_sha256>/  专家私有技能缓存
    user/local.json                       本机专家定义（LocalExpertDefinition[]）
    team|shared/<uuid>/<version>/         运行时现编的专家包
    user/local/<id>/<version>/
      expert.json                         schema_version 1
      agents/expert.md                    prompt
      rules/<n>.md                        专家私有规则（不在 resource_config.rules 里）
      skills/<n>/SKILL.md …               专家自带技能，整包拷入
  connectors/user/local.enc.json          本机 MCP，AES 加密；凭据不进 renderer
  <kind>/.catalog.json                    每类一份人类可读清单
  .resource-versions.json                 GC 账本：运行时曾经发布过的版本目录
```

目录名里的 `team | user | shared` 由 `resourceGroup()` 从 `ResourceCategory` 映射（`mine` 写成 `user`）；本机资源多一层 `local`。
非法字符的 id 经 `storageId()` 换成 `sha256(id)`，所以目录名永远安全。

写入全部走「临时路径 + rename」：`publishPackage()` 写 `<path>.<uuid>` 再 rename，`syncRuleFiles()` 写 `<path>.<uuid>.tmp` 再 rename，内容相同不重写。
删除只允许发生在 `ResourceLibrary.owned()` 匹配的路径上（`(skills|experts)/(team|user|shared)/(local/)?<id>/<64 位十六进制>`），用户手放进去的文件不会被误删。

## 2. `resource_config` 字段表

权威定义在 `apps/runtime/internal/engine/types.go`（`ResourceConfig`）与 `packages/protocol/src/runtime-resources.ts`。序列化后原样作为 `session/create.resource_config` 与 `session/resources/update.resource_config`。

| 字段 | 类型 | 必填 | 语义 |
|---|---|:--:|---|
| `revision` | number | ✓ | 每会话单调递增，从 `(meta.resourceRevision ?? 0) + 1` 起。引擎在快照里回显生效到哪一版 |
| `identity` | `string` | | 客户端构造的完整身份说明；服务端只提供产品名与团队名数据，不提供任意提示词或凭据；不作为可关闭的规则 |
| `rules` | `EngineResourceRef[]` | ✓ | 全量。团队规则在前、个人在后，保留各组内的源顺序 |
| `skills` | `EngineResourceRef[]` | ✓ | 全量，但排除当前专家自带的技能（已打进专家包） |
| `experts` | `EngineResourceRef[]` | ✓ | 全量，选中的那个排在数组末尾 |
| `builtin_tools` | `ToolFilter` | ✓ | 内置工具白/黑名单 |
| `mcp_config.servers` | `EngineMcpServer[]` | ✓ | 本机 MCP + 已解析的服务端 connector，按 `name` 去重 |

### 部署身份的传递与更新

Runtime 直接无凭据读取 `GET /api/auth/v1/branding`，只取现有 `product_name`、`workspace_name`，由客户端生成完整身份说明字符串，其中 JSON 使用 `product_name` 与 `team_name`，再写入引擎的 `resource_config.identity`；不跟随重定向，正文上限 64 KiB、请求上限 5 秒。缓存仅在当前账号的 Runtime 内存中；失败保留同服务器最后有效值，首次失败及空产品名使用与界面一致的默认品牌，空团队名表示未指定。

普通/单轮会话创建、恢复及普通用户输入前重新读取；配置定时刷新也独立读取，品牌变化不依赖模型目录版本。`resources.go` 在最终配置中加入身份，并把身份纳入配置指纹和失败重试戳：只改品牌也会递增 revision 更新所有活动顶层会话，不能错误复用旧请求。单轮临时会话使用创建时的身份快照。

客户端负责身份区块的标题、JSON 转义及身份约束；引擎只接收 `identity` 字符串并动态注入每次模型请求，不解析品牌字段、不生成品牌说明，不改变固定系统提示的签名边界，不写入聊天历史。`workspace_name` 只保留在服务端品牌接口边界，不出现在身份说明中。前台/后台及保留后经 SendMessage 续跑的子 Agent 读取同一实时身份；包括 `explore`、`plan`、`verification`、`code-reviewer`、`ohmyagent-guide` 等省略项目规则的类型。品牌更新在下次模型请求生效，已发出的请求不会被改写。恢复与模型切换重新使用当前配置，不从旧对话里的产品名推断身份。

产品身份不替换专家职责或子 Agent 的工作名/类型，不推断组织所有权、模型供应商或额外能力，也不自动套用到用户作品的品牌。引擎版本、目录、工具名称及包名仍是技术标识，不随品牌改名。

### `EngineResourceRef`

| 字段 | 类型 | 语义 |
|---|---|---|
| `id` | string | 见 [§9 键空间](#9-id-与键空间速查) |
| `path` | string | 绝对路径。规则是 `.md` 文件，技能/专家是**版本目录** |
| `version` | string | 规则 = `sha256(正文)`；技能/专家 = 包内容摘要（= 目录名） |
| `enabled` | boolean | 本会话是否启用 |

### `EngineMcpServer`

| 字段 | 类型 | 语义 |
|---|---|---|
| `name` | string | 引擎服务名，也是模型看到的 `mcp__<name>__<工具>` 前缀，由运行时派生、不持久化：本机 MCP 的名字只含字母、数字、`_`、`-` 时原样用，否则为 `l` + 哈希；服务端 connector 为 `c` + 6 位哈希，撞名逐档加长（`session/servernames.go`，见 [MCP 工具名方案](MCP-TOOL-NAME-PLAN.md)） |
| `display_name / description` | string | 工具发现的展示名称与用途；本机保留原始名称，服务端从解析结果取值、缺失时按 ID 从账号目录补齐。不改变工具身份、权限或预加载策略 |
| `transport` | `'stdio' \| 'streamable-http'` | |
| `command` / `args` / `env` | string / string[] / Record | stdio 用 |
| `url` / `headers` | string / Record | streamable-http 用 |
| `connector` | `{ id?, provider }` | 服务端 connector 才有，当前两个值都是 connector uuid |
| `tool_filter` | `ToolFilter` | 服务器级白/黑名单 |
| `enabled` | boolean | 运行时一定覆盖写 |
| `tool_states` | `Record<string, boolean>` | 单个工具开关，运行时一定覆盖写（可能是 `{}`） |

`ToolFilter` = `{ whitelist?: string[]; blacklist?: string[] }`。`builtin_tools` 经 `toolFilter()` 校验：去重排序、两个键都在，拒绝 `mcp__` 前缀与 `CapabilitySearch` / `ToolSearch` / `ToolLoad` / `SkillSearch` / `SkillLoad` / `Skill` / `Workflow` / `StructuredOutput` 这些基础设施工具名。界面不提供它们的开关；读取旧账号、会话和专家配置时移除历史黑白名单中的这些名称，新写入仍严格拒绝。

Desktop 使用 Agent 进程内的能力索引，按会话下发 `resource_config`。`CapabilitySearch` 同时发现工具与技能，每条结果包含 `type`、`id`、`generation` 和 `load_with`：工具交给 `ToolLoad`，技能交给 `SkillLoad`，版本从对应结果取值。界面区分两种结果并展示加载目标。`ToolSearch` / `SkillSearch` 仍用于明确类型的搜索，`Skill` 保留为历史别名。

当前引擎的 `ToolSearch` 说明展示已授权 MCP 的精简来源目录：服务标识、展示名称和用途，不枚举所有工具或完整参数。名称与用途也参与工具索引检索，使派生的短服务名不丢失业务语义。目录按服务名稳定排序，总预算 16 KiB，展示名称/描述分别最多 256/1024 字节，UTF-8 安全截断，超限明确提示；元数据以 JSON 转义并标记为数据而非指令。连接地址、headers/env 不作为来源字段，误填进名称或描述的已知连接凭据及常见认证值先脱敏再索引。用户点名业务系统或请求相关内部业务数据时，指引优先使用已加载的业务工具或通过 `ToolSearch` 发现，不拿公开网页搜索代替私有数据；已有公开研究工具的普通网页检索不强制增加工具搜索。

来源目录、索引与主/子 Agent 共用最新权限视图；禁用、删除、改名及用途更新在后续模型请求/搜索生效。只改展示元数据不重连；新增连接器仍需完成连接与 `tools/list` 才能发现具体工具。远端工具目录版本变化通过 `X-MonkeyAI-Resource-Version` 变化触发重连发现；仅上游静默新增工具、没有目录同步/连接刷新，不保证立即可见。

创建和恢复会话时，Runtime 可同时传顶层 `preload_tools`（Engine 接口中的 `preloadTools`）。预加载清单来自本会话明确设为 true 的 MCP 单工具开关，并经过服务器启用状态、白名单、黑名单和专家约束过滤；默认启用整个连接器不代表预加载它的全部工具。Desktop 浏览器还预加载已授权的 `browser_tabs` 入口，其余浏览器工具按需加载。宿主 MCP 配置在创建/恢复请求中即下发，拿到真实 Session ID 并确认引擎接受后才登记浏览器执行权限。预加载只发现和装载 Schema，不执行工具，不制造聊天记录；指定工具不存在或连接失败时沿用引擎创建失败语义。

资源变化仍通过递增 revision 的 `session/resources/update` 全量下发，Agent 通过 `session/resources/changed` 返回实际状态。`preload_tools` 只用于创建/恢复；热更新不会为抢先加载工具而重建会话。索引发现与刷新由 Agent 维护。账号级全局 Catalog 更新不用于覆盖各会话的选择、专家或凭证。

`ResourceSnapshot` 可带 `capability_index`：`catalog_id`、可选 `view_id`、`resource_revision`、`generation`、`status`、`document_count`。运行时在创建响应、资源查询和变更通知中保留该字段，兼容未返回它的旧引擎；它用于诊断，不替代资源项的可用状态，也不进入聊天消息。会话之间仍各自维护资源版本、开关及凭证绑定。

旧白名单若只含基础设施工具，保留原有限制，待用户选择实际工具后再清理；不能把它迁成表示“不限”的空白名单。

### 五条组装规则

1. **只有后台标 `required` 的规则恒 `enabled: true`。** 会话开关改不了，`validateRuleChange()` 直接拒绝（`必选规则始终生效，不能在会话中修改`）。其余规则按优先级取值：**会话内的选择 > 设置页的新会话默认（`resourcePreferences.enabled[rule/…]`）> 专家的 `rule_ids` > 默认关闭（不区分团队、个人或收到的规则）**。后两档是 `ruleDefault()`，只在前面都没有表态时生效；会话创建时 `capturePreferences()` 把结果固化进这个会话自己那份偏好，之后改默认不影响它。设置页开关一旦动过就是显式默认，会盖过专家引用——用户仍可在那次对话里单独打开。
2. **专家自带技能不出现在顶层 `skills`。** 它们随专家包一起下发，客户端把它们显示为锁定项（快照里 `source: 'active_expert'`）。
3. **专家私有规则不出现在 `rules`。** 只有"对话里可见"的规则（服务端规则 + 我的规则）走 `resource_config.rules`，这样个人规则在会话里仍可单独开关；其余留在专家包的 `rules/<n>.md` 里，属于专家自己的指令。
4. **选谁当专家不在 `resource_config` 里。** 由 `session/create.expert_id` 决定；`experts[]` 只负责把整个候选目录交给引擎。
5. **专家声明的工具过滤与显式过滤求交集。** 显式 `tool_filter` 在 OMA 内部会覆盖专家默认值，所以运行时先在 `configuration()` 里取交集；交集为空则整个 server 置 `enabled: false`。

普通规则改为默认关闭时，不迁移历史会话。已保存的规则开关继续参与上述优先级计算。历史会话缺少某条规则的开关，或完全没有资源偏好时，按当前选择逻辑恢复，可能关闭此前依赖默认值启用的团队规则。

此次默认值变更要求客户端与执行目标的运行时同步升级。不增加新旧规则默认值的协商或兼容逻辑；连接尚未升级的运行时时，不保证界面默认选择与实际启用状态一致。

## 3. 下发样例

场景：选了团队专家「后端评审」，启用 1 条团队规则 + 1 个服务端技能，关掉「我的规则」和本机技能，接了 1 个本机 stdio MCP 和 1 个服务端 connector。摘要值为可读性做了截断，真实值是 64 位十六进制；`<R>` 是绝对路径。

### `session/create`

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "session/create",
  "params": {
    "cwd": "/Users/max/dev/demo",
    "model": "0a91f4c7-2e5d-4b18-9c33-77ab01de2f40",
    "permission_mode": "auto",
    "model_config": {
      "name": "0a91f4c7-2e5d-4b18-9c33-77ab01de2f40",
      "model": "claude-sonnet-5@0a91f4c7-2e5d-4b18-9c33-77ab01de2f40",
      "type": "anthropic",
      "base_url": "https://gateway.example.com/v1",
      "api_key": "<网关调用密钥>",
      "context_window": 200000,
      "max_output": 64000,
      "supports_images": true,
      "thinking": { "enabled": true, "effort": "medium" }
    },
    "resource_config": {
      "revision": 1,
      "rules": [
        {
          "id": "rule/server/7f3a9c1e-4b2d-4f8a-9e10-2c5b6d7a8f01",
          "path": "<R>/rules/team/7f3a9c1e-4b2d-4f8a-9e10-2c5b6d7a8f01.md",
          "version": "75663772b51b41a5…469f8ad0",
          "enabled": true
        },
        {
          "id": "rule/local/my-rules",
          "path": "<R>/rules/user/local/my-rules.md",
          "version": "3ab0c4915de27f8b…a1c9",
          "enabled": false
        }
      ],
      "skills": [
        {
          "id": "skill/server/2b8e4d10-9a71-4f0c-b2e6-5d8c31a09b44",
          "path": "<R>/skills/team/2b8e4d10-9a71-4f0c-b2e6-5d8c31a09b44/9c2f77ba…e310",
          "version": "9c2f77ba…e310",
          "enabled": true
        },
        {
          "id": "skill/local/changelog",
          "path": "<R>/skills/user/local/changelog/41d0e88c…7a52",
          "version": "41d0e88c…7a52",
          "enabled": false
        }
      ],
      "experts": [
        {
          "id": "code-reviewer",
          "path": "<R>/experts/user/local/code-reviewer/be71a04f…2d19",
          "version": "be71a04f…2d19",
          "enabled": true
        },
        {
          "id": "b41d7c02-5e93-41a8-8f77-0c6d2e14bb90",
          "path": "<R>/experts/team/b41d7c02-5e93-41a8-8f77-0c6d2e14bb90/ea3c9017…8b44",
          "version": "ea3c9017…8b44",
          "enabled": true
        }
      ],
      "builtin_tools": { "whitelist": [], "blacklist": ["WebSearch"] },
      "mcp_config": {
        "servers": [
          {
            "name": "fs",
            "transport": "stdio",
            "command": "npx",
            "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/max/dev"],
            "env": { "LOG_LEVEL": "info" },
            "tool_filter": { "whitelist": [], "blacklist": [] },
            "enabled": true,
            "tool_states": { "write_file": false }
          },
          {
            "name": "cy2aal7",
            "transport": "streamable-http",
            "url": "https://mcp.example.com/gateway/9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f",
            "headers": {
              "Authorization": "Bearer <网关调用密钥>",
              "X-MonkeyAI-Resource-Version": "5e1d93af…0c77"
            },
            "tool_filter": { "whitelist": ["search_issues", "create_issue"], "blacklist": [] },
            "connector": {
              "id": "9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f",
              "provider": "9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f"
            },
            "enabled": true,
            "tool_states": {}
          }
        ]
      }
    },
    "expert_id": "b41d7c02-5e93-41a8-8f77-0c6d2e14bb90",
    "interactive": true,
    "execution_mode": "interactive"
  }
}
```

响应：

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "session_id": "sess_9f2c1a4b",
    "model": "claude-sonnet-5@0a91f4c7-2e5d-4b18-9c33-77ab01de2f40",
    "context_window": 200000,
    "expert_id": "b41d7c02-5e93-41a8-8f77-0c6d2e14bb90",
    "resources": { "revision": 1, "state_version": 3, "items": [] }
  }
}
```

恢复会话走同一个方法，只是 `cwd` 换成 `resume: <sessionId>`；引擎不支持 `sessionResources` 能力时 `createSession()` 直接拒绝，提示重新构建 OhMyAgent。

### `session/resources/update`

```json
{
  "jsonrpc": "2.0",
  "id": 31,
  "method": "session/resources/update",
  "params": {
    "session_id": "sess_9f2c1a4b",
    "resource_config": { "revision": 2, "rules": [], "skills": [], "experts": [], "builtin_tools": {}, "mcp_config": { "servers": [] } }
  }
}
```

整包替换，不是 patch。结果被运行时忽略，紧接着一定会发一次 `session/resources/list` 取真实状态。允许在轮次进行中调用。

## 4. 引擎回传的 `ResourceSnapshot`

同时是 `session/resources/list` 的结果、`session/create` 结果里的 `resources`，以及 `session/resources/changed` 通知的 params（通知多一个 `session_id`）。定义在 `packages/protocol/src/runtime-resources.ts`。

```ts
interface ResourceSnapshot {
  revision: number        // 生效到哪一版 resource_config
  state_version: number   // 单调递增；小于等于已有值的快照直接丢弃
  items: RuntimeResourceItem[]
}

interface RuntimeResourceItem {
  id: string
  kind: 'rule' | 'skill' | 'expert' | 'tool' | 'mcp_server'
  name: string
  source?: string      // 'active_expert' = 专家自带，客户端锁定不可关
  parent_id?: string   // MCP 工具 = 'mcp-server/<urlencode(server name)>'
  version?: string
  digest?: string      // 规则必须 digest === version，否则视为未生效
  enabled: boolean
  available: boolean
  status: string
  reason?: string
}
```

item 的 id 约定（客户端就是按这个匹配的）：

| kind | 匹配方式 |
|---|---|
| `rule` / `skill` / `expert` | `id` 与 `resource_config` 里的 `id` 一致 |
| `tool`（内置） | `id` 前缀 `builtin-tool/`，`name` 是工具名 |
| `mcp_server` | 按 `name` 匹配 server 名 |
| `tool`（MCP） | `parent_id` = `mcp-server/<urlencode(server name)>` |

`status` 与 `reason` 的已知取值（`apps/web/src/widgets/capabilities/capability-choices.ts` 的 `problem()` 是唯一解释方）：

| 值 | 位置 | 客户端表现 |
|---|---|---|
| `preparing` / `connecting` | status | 显示"正在连接/准备" |
| `draining` | status | 显示"正在收尾" |
| `session_policy` / `filtered` | reason | 显示"受限"，并锁定开关 |
| `duplicate_skill_name` | reason | 技能命令重名，需要先在设置里解决 |
| `not_discovered` | reason | MCP 工具没被发现 |
| `resource_disabled` / `tool_disabled` | reason | 用户自己关的，不报错 |
| `workflow_internal` | reason | 内部技能，不在选择列表里出现 |
| 其余 `enabled && !available` | — | 显示"不可用" |

样例：

```json
{
  "session_id": "sess_9f2c1a4b",
  "revision": 2,
  "state_version": 17,
  "items": [
    { "id": "rule/server/7f3a9c1e-4b2d-4f8a-9e10-2c5b6d7a8f01", "kind": "rule", "name": "团队编码规范",
      "version": "75663772…8ad0", "digest": "75663772…8ad0", "enabled": true, "available": true, "status": "ready" },

    { "id": "skill/server/2b8e4d10-9a71-4f0c-b2e6-5d8c31a09b44", "kind": "skill", "name": "pdf-report",
      "version": "9c2f77ba…e310", "enabled": true, "available": false, "status": "preparing" },
    { "id": "skill/local/changelog", "kind": "skill", "name": "changelog",
      "enabled": false, "available": true, "status": "ready", "reason": "resource_disabled" },
    { "id": "skill/expert/review-checklist", "kind": "skill", "name": "review-checklist",
      "source": "active_expert", "enabled": true, "available": true, "status": "ready" },

    { "id": "expert/b41d7c02-5e93-41a8-8f77-0c6d2e14bb90", "kind": "expert", "name": "后端评审",
      "version": "ea3c9017…8b44", "enabled": true, "available": true, "status": "ready" },

    { "id": "builtin-tool/Bash", "kind": "tool", "name": "Bash",
      "enabled": true, "available": true, "status": "ready" },
    { "id": "builtin-tool/WebSearch", "kind": "tool", "name": "WebSearch",
      "enabled": false, "available": true, "status": "ready", "reason": "tool_disabled" },

    { "id": "mcp-server/fs", "kind": "mcp_server", "name": "fs",
      "enabled": true, "available": true, "status": "ready" },
    { "id": "mcp-tool/fs/read_file", "kind": "tool", "name": "read_file",
      "parent_id": "mcp-server/fs", "enabled": true, "available": true, "status": "ready" },
    { "id": "mcp-tool/fs/write_file", "kind": "tool", "name": "write_file",
      "parent_id": "mcp-server/fs", "enabled": false, "available": true, "status": "ready", "reason": "tool_disabled" },

    { "id": "mcp-server/c9bbhb2cv7pv6fqyg5jcxh2rtr", "kind": "mcp_server", "name": "c9bbhb2cv7pv6fqyg5jcxh2rtr",
      "enabled": true, "available": false, "status": "connecting" }
  ]
}
```

快照在两处按 `state_version` 去重：引擎客户端的 `rememberResources()` 和会话侧的 `accept()`，旧快照一律丢弃，不会把过期状态盖回去。

## 5. 各类资源的物化细节

### 规则

`syncRuleFiles()`（`apps/runtime/internal/session/rulefiles.go`）把正文写成 Markdown，**与任何会话的开关无关**——目录里有的就物化，会话只决定 `enabled`。

- 文件名：服务端规则用小写 uuid，非 uuid 的 referenceId 用 `sha256(rule.id)`；「我的规则」固定 `user/local/my-rules.md`。
- `version = sha256(正文)`，内容没变不重写文件。
- 本机 `user/local/my-rules.md` 只由 `LocalConfig.SetMyRules` 保存和删除。同步不回写本机快照，旧索引中的该路径只移出清单，不删除正文。
- `.monkeyai-managed.json` 记录受管路径，使用共享文件工具原子替换；空清单写为 `[]`。只有服务端规则目录已就绪（`RulesReady()`）时才清理消失的规则，否则保留，避免网络故障期间删掉正文。
- 索引为空文件或 JSON 损坏时，记录诊断并从当前规则重建正文和索引。无法证明归属的旧文件保留，不扫描目录推断删除目标。真实读取、写入和删除错误仍记录操作与路径；清理失败不丢弃旧索引，下次同步继续重试。
- 所有会话共享同一份原文件，不按会话复制；引擎在接受资源更新前同步读取规则，每次模型请求动态生成系统提示。
- 目录本身缓存在 `rules/.directory.json`（只有元信息与正文，没有凭据）。`rulesReady()` 的语义是"这台机器知不知道账号有哪些规则"，它一旦为假就会拦住所有会话发送（见 §8），所以不能让一次请求失败等于"不知道"：拉取失败时退回这份缓存，正文本来也还在磁盘上。从来没成功拉过的情况仍然为假——那才是真的不知道。每次刷新按 page/page_size 读取完整分页目录后覆盖；仅有首页的旧缓存不能作为完整规则目录。
- 规则目录缓存与 `experts/.packages.json` 仅在原子保存成功后更新内存保存指纹。写入失败记日志，下次刷新或保存即使内容不变也重试；规则目录返回 304 时同样重试。成功后相同内容不重复写盘，缓存写入失败不撤销已获取的目录就绪状态。

### 技能

两个来源，落点都是「内容摘要目录」：

- **服务端**：`ResourceSync.ensureSkill()` / `ensureExpert()` 按显式需求调用 `SkillPackages`。目录刷新不下载；点击技能详情缺少缓存时只准备该包，不改变默认或会话选择；相同账号、授权上下文和包版本合并任务。网络并发 4、异步解包并发 2，校验 ZIP SHA-256，限制 20 MiB ZIP、50 MiB 展开及 512 KiB manifest，唯一临时目录校验完再原子发布。
- **本机导入**：`importSkill()`（`engines/ohmyagent/config.ts`）。要求根目录就有 `SKILL.md`，frontmatter 的 `name` 必须匹配 `[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}`；`publishPackage()` 按内容摘要建版本目录，旁边写 `resource.json`。

`skillMeta()` 从 frontmatter 取 `name` / `description` / `visibility`；`invokable = visibility !== 'internal' && name 不含空白和斜杠`，决定这个技能能不能当 `/命令` 用。技能包读取有指纹缓存（文件名 + 大小 + mtime），总量上限 64 MiB，按最久未用淘汰。

### 专家

专家包是运行时**现编**的（`resource-library.ts` 的 `refresh()`），不是服务端下发的成品：

```text
expert.json        { schema_version: 1, id, name, description, category, tags,
                     prompt_file: 'agents/expert.md', default_model, builtin_tools,
                     rules: [{ name: 'rule/<id>', path: 'rules/<n>.md' }],
                     skills: [{ path: 'skills/<n>' }],
                     connector_providers: [{ identifier, required, tool_filter }] }
agents/expert.md   prompt 原文
rules/<n>.md       专家私有规则（对话里可见的规则被剔除，走 resource_config.rules）
skills/<n>/…       专家自带技能，整包拷入
```

编包失败（规则或技能不可用、专家本身 `available: false`）时该专家 `enabled: false` 并带 `error`，路径指向 `.unavailable/<hash>`，不会让整个目录组装失败。本机专家 id 与服务端专家 id 冲突时 `refresh()` 直接抛错。

版本号按编包输入缓存：`[定义, 私有规则正文摘要, 每个技能包的版本]` 没变就沿用上次算出的版本，跳过对整包字节的重新哈希——`refreshCatalogs()` 在每次设置写入和每次新建会话都会走到，不能每次都把所有专家包重算一遍。版本目录被回收过也能按同一版本原样重建，因为指纹涵盖了包里的全部内容。

### MCP

宿主浏览器是独立资源来源：`SessionResources` 经能力编排（`runtime/capabilities/sessions.ts`）在最终引擎配置中追加 `monkeyai_browser`，使用会话偏好的 `mcp/monkeyai_browser` 与 `tool_states.monkeyai_browser` 开关；会话没有表态时默认开启，显式关过的会话保持关闭。其 endpoint / bearer 仅来自 main 注册的能力清单，保留在内存，不保存到用户 MCP 文件，也不进入配置视图。新建和恢复均在 `session/create` 之后通过资源更新加入该 server，触发引擎的工具发现。资源重试戳包含能力注册表的 revision，旧凭据不会通过失败重试重新下发。关闭资源先撤销宿主执行权限，扩大范围在引擎更新成功后生效。细节见 [浏览器控制](BROWSER-CONTROL.md)。

`configuration()` 把两个来源合并：

- **本机**：`connectors/user/local.enc.json`，AES 加密。客户端看到的是遮蔽视图——`headers` / `env` 的值一律空串，`maskedKeys` 告诉编辑器哪些键在磁盘上有值（不变量 5）。
- **服务端 connector**：先经 `POST /api/v1/resources/resolve` 解析，再拼成 streamable-http server。只有同时满足「有网关调用密钥」和 `isCallableConnector()`（`mcp_gateway.authentication = api_key`、`transport = streamable_http`、`required_scope = mcp:invoke`、`capabilities` 含 `invoke`、`authorization_status ∈ {authorized, not_required}`、URL 是 http(s)）才会进入 `servers`。

`connector_bindings` 只用于 `authorization_mode = independent`。目录就绪后，`none`（免授权）和 `centralized`（统一授权）连接的旧绑定会被移除；连接器仍按会话选择和专家依赖参与解析。目录未就绪时保留原绑定。先读取就绪状态，再读取目录，避免首次发布期间误删绑定。关闭全部 MCP 仍保留有效凭证选择，解析请求只发送启用连接的绑定。若服务端返回 `400/credential_binding_unsupported`，新建、恢复、热更新和专家切换各自最多刷新目录并重试一次，再按最新授权方式清理绑定。其他 400 不触发这次重试。专家切换重新校验目标；成功后启用目标必需 MCP，失败保留原选择。

`X-MonkeyAI-Resource-Version` = `sha256([credential_id, credential.revision, credential.config_revision, connector.tools_version, connector.tools])`。OMA 在只有 tool_filter 变化时会复用旧连接，这个头变了才会重连并重新发现工具——重新授权或 schema 变更靠它生效。

`enabled` 的最终值 = `!policyDisabled && (prefs.enabled['mcp/' + 服务键] ?? 默认值)`，其中 `policyDisabled` 表示解析结果里这个 connector 一个可用工具都没有。白名单只放只含字母、数字、`_`、`-` 的工具；会话模型是 Chat Completions 时，完整名 `mcp__<name>__<工具>` 还要在 64 以内（超过 128 字节的由引擎缩成别名，其余协议不用运行时管）。被去掉的工具同时进黑名单，全部被去掉的连接器停用，专家必需的连接器因此不可用时拦住发送；它们在会话资源状态里列为 `tool_name_unsupported`，换模型后按新上限重算。

**本机 MCP 的连接测试**（`_monkeyai/config/mcp/test`）不经引擎：引擎没有脱离会话的探测方法，而开会话又要模型和上下文。运行时收到一条遮蔽视图形状的配置，先按 `setMcp` 的合并规则用磁盘上的值补齐空的 header/env（`LocalConfig.resolveMcp`，不写盘），再用 MCP 官方 SDK 的客户端做一次 initialize → tools/list（`server/mcp-probe.ts`）。与引擎对齐的几点：stdio 继承完整进程环境去掉运行时凭据再叠加配置的 env、用登录 shell 的 PATH 找命令（`server/child-env.ts`）、每次 30 秒上限、错误文本和进程输出里抹掉配置里的凭据值。连不上是正常的测试结果（`ok: false` 带分类 `code`），只有配置本身不合法才是请求错误；结果里只有工具名和描述，不带凭据。设置页的编辑弹窗测的是当前填写的内容，列表行菜单测的是已保存的配置；无需授权的服务端连接器在行菜单里走控制面的 `/test`，需要凭证的仍在「凭证与工具」里按凭证测。

## 6. 下发时机与并发规则

只有两个时机，都在 `SessionResources`：

| 时机 | 调用 | revision |
|---|---|---|
| 新建会话 / 引擎重启后激活 | `session/create` 带 `resource_config` | 新建固定 1；激活用 `(meta.resourceRevision ?? 0) + 1` |
| 之后任何变化 | `session/resources/update` | `max(已生效, 本实例已发出过) + 1` |

revision 越过"已发出过"的值，而不只是"已生效"的值：一次失败之后重算出的配置内容不同，若沿用同一个 revision，引擎回的快照就分不清生效的是哪一份。激活会重置这个计数，因为引擎实例是新的。

热更新走 `queue()`，规则如下：

- **同会话串行。** 请求在途期间的改动只置 `resourceWanted`，当前请求结束后再跑一轮。
- **指纹去重。** 发之前算 `sha256(JSON.stringify({ ...config, revision: 0 }))`，与上次相同且没有错误就跳过——纯粹的 revision 自增不会产生请求。
- **重算前后校验版本。** 解析连接器是异步的，回来后若 `resourcePreferencesRevision` 或资源目录 `revision` 变了，丢弃这一轮重新算。
- **实例号作废在途请求。** 引擎退出、会话关闭、重新激活都会 `++instanceSeq`，旧的在途请求发现实例号不符直接返回。
- **失败保留原请求做幂等重试，但只在选择与目录都没动过时。** pending 带一个 `{ preferences, catalog }` 戳；对不上就作废重算。出错往往正是某个资源引起的，如果重试一直发那份出错的配置，用户"关掉它"的自救操作就永远发不出去。另外两种丢弃条件：引擎快照的 `revision` 已等于 pending 的 revision（其实已生效），或引擎回 `-32602`（参数被拒，重试无意义）。作废与丢弃都会释放那一版的租约。
- **租约保护版本目录。** `retain(sessionId + '/' + revision)` 登记应用期路径；`settled()` 只释放短期租约。会话接收过的源路径另写持久引用账本，直到删除会话才释放，以保护引擎直接读取及 Workflow 固定的旧版本。

专家私有技能原来混存在顶层 `skills/` 的缓存会在使用时异步复制到专家目录，先持久化新索引，再移除旧的独立技能索引条目。旧路径登记给引用回收器，活动及持久会话引用都释放后才删除；专家最终运行包仍包含自己的 `skills/<n>/` 依赖。

回收（`collect()`）的前提是 `canPrunePackages()`：技能与专家两个目录都已经发布到内存，此时 `packagePaths()` 才涵盖当前在用的全部包。清单缺失的专家**不**让整体回收停摆——它上一轮的技能包由 `experts/.packages.json` 里的归属记录继续保护（跨进程重启也有效），否则任何一个长期拉不到的专家清单都会让所有历史版本目录无声堆积。

会话引用账本还必须可信。`.session-resource-versions.json` 损坏或不可读时暂停回收并保留原文件。有历史会话但账本丢失时，只有有效的空资源版本账本可证明没有包引用，允许初始化空会话账本；否则暂停回收。当前账号目录无法还原历史引用，不能按空账本重建。正常账本原子保存失败时，资源下发返回错误；恢复存储后，相同配置仍重试保存。资源版本账本和专家编译索引仅在写入成功后更新内存保存标记。

## 7. 更新通知

### 四条触发链

| 起点 | 路径 |
|---|---|
| 服务端目录变化 | `ConfigSync` 每 5 分钟按 ETag 轮询 `/api/v1/models`、`/api/v1/{rules,skills,experts,connectors}` → 内容有变 `emit('changed')` → `SessionManager.applyConfigChange()` → `SessionResources.apply()` |
| 手动刷新 | `_monkeyai/config/sync` → `ConfigSync.refresh()` → `apply()` |
| 本机配置变化 | `_monkeyai/config/{mcp,rules,experts}/set`、`config/skills/import\|remove`、所有 `_monkeyai/resources/*` 写操作 → handler 内直接 `apply()` |
| 会话内改选择 | `_monkeyai/session/resources/set` → `change()` → 存 meta → `queue()` |

`apply()` 做三件事：`refreshCatalogs()` 重新物化并刷新内存视图 → 广播 `_monkeyai/config/changed` → 给**每个活动会话**排一次热更新。
`applyConfigChange()` 在此之上还会把各会话的模型配置标记为待应用，空闲会话立即 `session/switchModel`，运行中的挂到轮次结束。
`ConfigSync` 的 `status` 事件（同步中/失败/密钥轮换）也会单独广播一次 `_monkeyai/config/changed`。

各资源目录独立刷新：技能下载失败不会阻止模型或规则更新，错误汇总进 `ConfigStatus.error` 供设置页展示。
解析被服务端回 404 说明本地目录过期（目录只在启动时和每 5 分钟刷新），运行时会立即同步一次并按新目录重试一次，仍失败才给出「所选资源已在服务端删除或变更」。

### 引擎侧状态回流

```text
引擎  --session/resources/changed-->  Engine.dispatch  --'resourcesChanged'-->  SessionResources.accept()
                                                                                      |
运行时 --session/resources/list-->  引擎（每次 update 后补查一次）                      v
                                                          广播 _monkeyai/session/resources/changed
```

客户端另有两个入口：`_monkeyai/session/resources` 主动补查（返回同一个 `SessionResourceState`），以及 `_monkeyai/config/get` 里的资源目录视图。资源通知独立于对话事件日志，不进 `events.jsonl`、不占历史分页。

### `_monkeyai/session/resources/changed` 载荷

```json
{
  "sessionId": "sess_9f2c1a4b",
  "instance": 12,
  "updating": false,
  "error": null,
  "preferencesRevision": 4,
  "snapshot": { "revision": 2, "state_version": 17, "items": [] },
  "preferences": {
    "enabled": {
      "rule/server/7f3a9c1e-4b2d-4f8a-9e10-2c5b6d7a8f01": true,
      "rule/local/my-rules": false,
      "skill/server/2b8e4d10-9a71-4f0c-b2e6-5d8c31a09b44": true,
      "skill/local/changelog": false,
      "mcp/fs": true,
      "mcp/server/9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f": true
    },
    "tool_states": { "fs": { "write_file": false } },
    "builtin_tools": { "whitelist": [], "blacklist": ["WebSearch"] },
    "connector_bindings": { "9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f": "c0a5f731-8e44-4b19-9d02-6f3a7c15e880" }
  },
  "expert": {
    "id": "b41d7c02-5e93-41a8-8f77-0c6d2e14bb90",
    "name": "后端评审",
    "description": "评审 Go/TS 服务端改动",
    "skills": [{ "id": "skill/expert/review-checklist", "name": "review-checklist", "description": "评审清单", "invokable": true }],
    "ruleIds": ["7f3a9c1e-4b2d-4f8a-9e10-2c5b6d7a8f01"],
    "connectors": [{ "connector_id": "9d54e6b1-3a77-4c20-8f5e-1b0a2c3d4e5f", "required": true, "tool_allowlist": ["search_issues", "create_issue"], "tool_denylist": [] }],
    "scope": "team", "origin": "server", "ownership_type": "system"
  },
  "connectors": [],
  "connectorIssues": []
}
```

`expert` 是**安全摘要**：只含当前角色的名称、说明和自带技能，客户端不用候选目录猜测当前身份。
`updating: true` 表示有一轮热更新在途，界面据此显示"正在应用设置"。

### 会话内修改选择

`_monkeyai/session/resources/set` 的 `change` 有四种（`ResourcePreferenceChange`）：

```jsonc
// 规则 / 技能 / 整个 MCP server 的开关
{ "kind": "resource", "id": "skill/local/changelog", "enabled": true }

// MCP server 里的单个工具
{ "kind": "mcp_tool", "server": "fs", "name": "write_file", "enabled": true }

// 内置工具；whitelist 非空时才往 whitelist 里加，否则只动 blacklist
{ "kind": "builtin_tool", "name": "WebSearch", "enabled": false }

// 给 independent 授权的 connector 选凭证；会顺带启用该 server 并清掉旧的 tool_states
{ "kind": "connector_credential", "connectorId": "9d54e6b1-…", "credentialId": "c0a5f731-…" }
```

返回值就是上面的 `SessionResourceState`。会被拒绝的改动：后台标必选的规则、专家必需的 connector（`专家必需的工具不能关闭`）、未授权或不存在的凭证。
选择保存在会话 `meta.resourcePreferences`，`resourcePreferencesRevision` 自增；关闭、恢复与默认值变化都不会覆盖它。

### 新建会话时一次性带上选择

```json
{
  "method": "session/new",
  "params": {
    "cwd": "/Users/max/dev/demo",
    "_meta": {
      "projectId": "p_3f81",
      "mode": "auto",
      "model": "0a91f4c7-2e5d-4b18-9c33-77ab01de2f40",
      "profile": "b41d7c02-5e93-41a8-8f77-0c6d2e14bb90",
      "resourceChanges": [
        { "kind": "resource", "id": "skill/local/changelog", "enabled": false },
        { "kind": "mcp_tool", "server": "fs", "name": "write_file", "enabled": false }
      ]
    }
  }
}
```

`profile` 就是 expert id；`resourceChanges` 最多 1000 条，在首次 `session/create` **之前**逐条应用到默认偏好上。
桌面和手机设置通过 `_monkeyai/resources/preferences/change` 提交单个资源、工具或知识库开关。设备在锁内读取并合并最新默认值。配置视图的 `defaultResourceChanges` 标记该写入能力。旧客户端的整份替换接口 `_monkeyai/resources/preferences/set` 只改新会话的默认值，不影响已有会话；新会话创建时复制一份自己的选择（`capturePreferences()`）。

## 8. 失败与阻塞语义

| 情况 | 行为 |
|---|---|
| 所选规则未生效 | `ruleProblem()` 报「规则尚未生效：…」，并**直接拦住 `session/prompt`**。判定条件：快照里该规则缺失、`!enabled`、`!available`、或 `version !== digest` |
| 规则目录拉不到 | 有冷启动缓存就用缓存的规则照常运行；从来没拉到过才报「规则尚未加载」并拦住发送。必选规则是强制的，不能悄悄以空规则跑起来 |
| 连接器有 blocking issue | `connectorProblem()` 给出可读原因（需要选凭证 / 需要重新授权 / 工具不可用 / 专家依赖不可用），同样拦住发送 |
| 资源热更新失败 | `state.error` 带上原因，界面提示；请求保留做幂等重试，不影响已有轮次 |
| 本机 MCP 读不出来 | 不阻止会话，作为非阻塞 issue `local_mcp_unreadable` 上报；**保存时拒绝覆盖**，避免拿空配置盖掉用户凭证 |
| 技能包未准备 | 目录仍可搜索和选择；所选资源由按需任务准备，未准备或未选择的引用不进入引擎配置；明确调用的准备失败只阻止该请求 |
| 引擎退出 | 实例号作废、快照与指纹清空、租约释放，等下次激活重新下发 |

## 9. ID 与键空间速查

| 资源 | `resource_config` 的 id | 偏好 `enabled` 的键 | path | version |
|---|---|---|---|---|
| 服务端规则 | `rule/server/<uuid>` | 同 id | `<R>/rules/{team,user}/<uuid>.md` | `sha256(正文)` |
| 我的规则 | `rule/local/my-rules` | 同 id | `<R>/rules/user/local/my-rules.md` | `sha256(正文)` |
| 服务端技能 | `skill/server/<id>` | 同 id | `<R>/skills/<group>/<id>/<pkg sha256>/` | `package_sha256` |
| 本机技能 | `skill/local/<SKILL.md name>` | 同 id | `<R>/skills/user/local/<name>/<version>/` | 包内容摘要 |
| 服务端专家 | `<uuid>` | —（由 `expert_id` 选定） | `<R>/experts/<group>/<uuid>/<version>/` | 编包内容摘要 |
| 本机专家 | `[a-z0-9][a-z0-9_-]{0,63}` | — | `<R>/experts/user/local/<id>/<version>/` | 编包内容摘要 |
| 本机 MCP | 引擎服务名（名字合规时就是名字） | `mcp/<name>` | — | — |
| 服务端 connector | 引擎服务名 `c` + 6 位哈希 | `mcp/server/<uuid>` | — | 目录指纹走 header |
| 内置工具 | — | 不用 `enabled`，走 `builtin_tools` | — | — |
| MCP 单个工具 | — | `tool_states[<服务键>][<tool>]` | — | — |

资源选择按**服务键**记：本机 MCP 与宿主能力是名字，服务端 connector 是 `server/<uuid>`（`connectorServerKey`）；`enabled` 的键是 `mcp/` + 服务键，`tool_states` 的第一层键与 `mcp_tool` 变化的 `server` 就是服务键。引擎服务名只出现在 `resource_config`、引擎快照（`mcp-server/<name>`）和配置视图的 `runtimeName` 里，客户端只拿它对齐快照与工具调用。`connector_bindings` 是 `connector uuid → credential uuid`。

旧版按引擎服务名 `c<base36(uuid)>` 记连接器选择。全局默认值与会话选择在读出时按已知的连接器 ID（目录、凭证绑定、专家依赖）把旧键迁到服务键并写回；新旧键并存时以旧键为准（新版每次读出都会迁移并删掉旧键，旧键再出现只能是降级后旧版写的），认不出的旧键原样保留。
`ResourcePreferences` 经 `validateResourcePreferences()` 校验：键非空且不超过 256 字节、值必须是布尔、`connector_bindings` 两端都必须是合法 uuid。

## 10. 代码索引

| 关注点 | 位置 |
|---|---|
| `resource_config` / 快照类型 | `apps/runtime/internal/engine/types.go`、`packages/protocol/src/runtime-resources.ts` |
| 目录 → 物化 → 组装 | `apps/runtime/internal/session/library.go`、`library_packages.go`、`library_connectors.go`、`library_configuration.go` |
| 会话协调、热更新、广播 | `apps/runtime/internal/session/resources.go` |
| 服务端目录拉取与技能下载 | `apps/runtime/internal/sync/resource_refresh.go`、`resource_preparation.go`、`skillpackages.go` |
| ETag 轮询与网关密钥 | `apps/runtime/internal/sync/configsync.go` |
| 规则文件与受管索引、版本目录发布 | `apps/runtime/internal/session/rulefiles.go`、`apps/runtime/internal/store/skillpackage.go` |
| 会话资源引用、租约与回收 | `apps/runtime/internal/session/library_lifetime.go` |
| 本机 MCP / 偏好 / 遮蔽 | `apps/runtime/internal/store/localconfig.go`、`packages/protocol/src/mcp.ts` |
| 本机 MCP 连接测试 | `apps/runtime/internal/discovery/`、`apps/web/src/pages/settings/sections/ConnectionTest.tsx` |
| 本机技能与专家定义 | `apps/runtime/internal/session/library_packages.go` |
| 引擎 RPC 与事件分发 | `apps/runtime/internal/engine/ohmyagent.go`、`apps/runtime/internal/engine/rpc.go` |
| ACP 扩展方法表 | `packages/protocol/src/methods.ts` |
| 快照 → 界面选择项 | `apps/web/src/widgets/capabilities/capability-choices.ts` |


## 技能按需准备补充（2026-09-22）

技能默认值缺省关闭，前端草稿和运行时使用相同语义。`resourceSkills` 是已经准备的执行摘要；完整可选目录仍在 `server.skills` 和本机 `skills`。命令候选合并可信目录元数据与执行摘要，显式调用在包就绪后仍检查引擎实际状态，同名歧义拒绝执行。

`SessionResources.prepareSkills()` 与引擎的 `resourceTask` 分离，等待只限当前会话选择。关闭开关、取消消息、关闭会话会释放对应需求。当前专家使用其固定包；未选择的专家不拉清单和依赖。来源、下载状态和引擎生效状态分别展示。完整方案见 [技能库与按需准备](SKILL-LIBRARY-ON-DEMAND-PLAN.md)。
