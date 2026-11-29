# 会话上报与使用统计实施规格

> 2026-10-09 实施更新：客户端一期已落在 Go runtime。当前职责和存储见 [ARCHITECTURE.md](ARCHITECTURE.md#会话统计上报一期)、[LOCAL-STORAGE.md](LOCAL-STORAGE.md#会话统计的提交与恢复) 与 [上报模块地图](../apps/runtime/internal/reporting/guidelines.md)。下文保留原始设计，旧 TypeScript 路径、资源字段、溢出队列和回收区安排不代表当前实现。

> 2026-11-17 轮次专家：客户端新增 `turns[].expert_id`。本次只修改客户端；后端接收、存储和统计仍须单独适配。

客户端在开轮时固定执行专家，随 `pending`、封存上下文和最终报告持久保存。后续切换、资源刷新、报告构建和重试不重读当前专家。字段语义如下：

| `turns[].expert_id` | 含义 |
| --- | --- |
| 非空字符串 | 本轮执行专家；与本轮资源快照中的专家 `id` 使用同一归一规则 |
| `null` | 本轮明确未选择专家，即通用助理 |
| 缺字段 | 旧报告没有采集专家，身份未知 |

服务端 UUID 转为小写；`expert/server/<uuid>` 归一为 UUID。内置专家保留 `monkeyai-design` 等字符串，本机专家保留自身 ID。名称和版本可从该轮资源快照关联，不从当前目录回填。

```json
{"turn_index":1,"expert_id":"monkeyai-design"}
```

以上为轮次字段片段。批次仍使用 `facts_version: 1`，接口和确认游标不变。会话 PUT 的 `expert_id` 保留原契约，仅接收服务端 UUID。轮次新增字段不改变会话元数据。

普通会话和临时会话均记录自身专家。子代理借用父资源快照时，只沿用父专家的技能命名空间，不把父专家当作子代理的执行身份。切换本身不生成轮次；输入未发出或引擎明确以 busy 拒收时，回滚该轮及已捕获的专家身份。传输失败无法证明未执行，仍按既有规则收尾。

引擎成功切换后先发布新资源快照，再开放自动轮次。自动开轮可能早于切换回执及本机状态提交。若资源修订与待确认切换一致，本轮使用该切换的目标专家；仅有切换意图不能提前改变归属。子代理借用父专家技能时使用同一判断。

旧 `pending`、封存上下文和成品报告均不回填专家。缺字段不能从当前会话、启用目录或父会话推断。通用助理的 `null` 在落盘、克隆与重启后保留。

本次核对的后端 `session/decode.go` 忽略未知字段，`turnInput` 尚无 `expert_id`。因此合法报告仍可被确认，但新增专家字段不会入库。客户端按既有确认规则回收报告，后端以后升级不会自动补传已确认轮次。专家使用统计需要后端同时接入解析、存储、幂等摘要和聚合；新增可选字段时须兼容旧报告的摘要与缺字段语义。

> 2026-10-30 MCP 工具发现修复：服务归属与开启状态仍在开轮时固定。资源通知按快照对应的已生效配置核对归属，允许热更新后为原服务补充工具名。普通、子代理和临时会话均保留服务名与模型命名空间。写入失败时保留内存重试，并尝试保存本机恢复文件；后台自动重试，封存和重启时合并。恢复文件按轮次序号与开始时间隔离。若状态和恢复文件均不可写，进程退出前仍未成功的数据无法保证恢复。已封存报告不回写。

当前资源通知只提供 MCP 原始工具名。引擎生成的超长名称短别名仍需可信原名映射；本次修复不按前缀猜测，也不回填已经合并的历史空名统计。
原始设计状态：2026-09-29 设计稿；当前一期实现见上方说明。历史核对日期：2026-09-29。依据本地 MonkeyAI `1fa1ba0` 与 MonkeyCode `5e083386`。服务端范围是 `MonkeyCode/monkeyai/backend`，使用面向 Agent 的用户接口。

这份文档给实现看。目标、决策、流程与接口概貌在 [SESSION-REPORTING-PLAN.md](SESSION-REPORTING-PLAN.md)；两者冲突时以本文为准。三轮架构评审 R01 到 R11、N01 到 N08、Q01 到 Q05 的落点见第 6 节。

协作边界：本仓只修改 MonkeyAI 客户端、运行时及其测试。MonkeyCode 后端与 OhMyAgent 引擎保持只读；它们的改动在 3.9、3.10、4.6 节列为需求。

2026-10-09 标题契约调整：一期 `stats` 也上传会话标题及来源，服务端适配由用户另行安排。PR #1380 原始服务端拒绝标题，必须先更新接收校验、保存逻辑和接口定义，再启用本客户端版本；否则会话上报返回 `invalid_state` 并暂停该会话的同步。客户端不通过移除标题来改写同一 `state_seq` 的重试内容。

2026-10-12 轮次契约调整：轮次报告新增 `input.text`、`input.text_truncated`、`title`、`title_source`。`input.text` 是开启本轮的输入正文（用户输入，或子代理与一次性 Agent 收到的父 Agent 提示词），不含附件与画布节点行，最多 2000 个码点；`title` 是封存本轮时会话采用的标题。服务端需先放开轮次接收校验并加列；否则轮次 POST 返回 400，该会话记 `turn_held` 并每 5 分钟重试一次，服务端放开后自动补传；会话 PUT 不受影响。

## 0. 常量与限制

设置只下发开关与级别，见 2.5 节。其余数字是客户端常量，服务端用状态码强制上限：

| 客户端常量 | 值 |
| --- | --- |
| 轮次批次 | 最多 50 轮，压缩后目标 1 MiB、上限 4 MiB，`Content-Encoding: gzip` |
| 轮次输入正文 | 最多 2000 个码点，超出截断并置 `input.text_truncated` |
| 会话同步节流，当前实现 | 每次会话同步完成后，下一次最早在 2.1 秒后开始；不是每轮固定发送，也不是逐次 HTTP 请求的间隔 |
| 同时在途会话数，当前实现 | 每账号 1 个，单个会话内 PUT 与 POST 串行；没有独立的 PUT 去抖计时器 |
| 退避 | 5 秒起指数增长到 5 分钟，带抖动；被拒的会话快照和轮次报告固定按 5 分钟重试；版本不支持、单轮超限与本机报告文件缺损搁置到 runtime 重启 |
| 游标对账 | 启动时全量；之后每 10 分钟对活跃会话 |
| `reporting.json` 内置队列上限 | 100 条报告或 1 MiB，超过的部分溢出到 `reporting-overflow.jsonl` |
| 本地积压告警阈值 | 未确认报告 50 MiB，或最老未确认报告 7 天 |
| 设备登记 | 启动后一次、信息变化时、之后每 24 小时 |
| 第二期：记录批次 | 最多 50 条，压缩后上限 8 MiB |
| 第二期：字段外置阈值、单条记录上限、单文件上限 | 256 KiB、1 MiB、20 MiB |
| 第二期：`running` 报告 | 有工具完成时最多每 5 秒一次，否则每 60 秒一次 |
| 第二期：失联判定 | 最新轮次未结束且 3 分钟无心跳 |

| 服务端限制 | 值与响应 |
| --- | --- |
| 限速，按用户 | 会话每分钟 60 次；轮次每分钟 30 批与 4 MiB；设备每小时 10 次；第二期记录每分钟 30 批与 8 MiB、文件每分钟 64 MiB、`running` 每分钟 20 次。超过返回 429 与 `Retry-After` |
| 体积 | 超过批次或记录上限返回 413 |
| 版本 | 报告带 `facts_version`，记录带 `replay_version`；不支持的版本返回 422 `unsupported_version` 并附 `supported` 列表 |

性能边界，作为验收项：任何大小的上报积压都不能改变流式事件的落盘延迟、`meta.json` 的写入量和会话列表的冷加载时间。

## 1. 现状核对

2026-10-10 补核对：本地 MonkeyCode `4588aa41` 没有 internal/endpoint、endpoints 表或 runtime bridge；internal/session 仅有 doc.go，app 尚未接入会话路由。下表其他条目保留原历史基线，不据此声明线上状态。远程接入以 [服务端交付契约](REMOTE-RUNTIME-BACKEND.md) 为准。

### 1.1 服务端已有与规划缺口

| 能力 | 位置 | 说明 |
| --- | --- | --- |
| `sessions` 表 | `migrations/000001_initial_create_schema.up.sql:395` | 「任务」实体，含 owner、expert、title、session_type、client_type、client_name、device_id、turn_count、failure_code、started/last_active/ended_at；`last_active_at` 非空且无默认值，约束 `last_active_at >= started_at` 与 `ended_at >= started_at`。`internal/session` 只有 `doc.go`，没有接口写这张表 |
| 模型网关落 `model_calls` | `internal/proxy/usage.go`、`internal/billing/query.sql:888` | 含 token、状态、起止时间；`X-Session-ID` 写入 `session_id`，没有轮次标识。用户自建模型走 `internal/model/query.sql:294`，不写 `session_id` |
| MCP 网关落 `mcp_tool_calls` | `internal/mcp/gateway.go:189` | 含连接器、工具、状态、错误码；`duration_ms` 从不填 |
| 生图网关落 `image_calls` | `internal/imageproxy/` | 不读 `X-Session-ID`，没有 `session_id` 列 |
| 会话归属校验 | `internal/billing/transaction.go:99` | 带头时要求会话存在且属于当前用户，否则 403 `invalid_session` |
| 管理端统计 | `internal/stats/`、`design/statistics.md` | 任务统计、历史、实时全部只读 `sessions`，实时活跃用户已含「有模型或 MCP 调用」；新部署为空 |
| 设置接口 | `internal/setting/agent.go`，`GET /api/v1/settings` | 返回 `{ version, settings }`，支持 ETag；runtime 的计费客户端已按 ETag 轮询 |
| 分组快照 | `billing_transactions.group_id` | 计费流水快照分组；`sessions` 没有 |
| 设备元数据登记（规划） | 当前 checkout 无 `internal/endpoint/` 与 `endpoints` 表 | 第 2.7 节保留统计设备元数据契约；不代表已有桥接或远程执行授权 |
| 对象存储、审计 | `internal/resource/storage.go`、`internal/audit/middleware.go:59` | 存储已在用；审计只记写操作 |

### 1.2 客户端已有

| 能力 | 位置 | 说明 |
| --- | --- | --- |
| 会话投影 `replay.jsonl` | `store/session-projector.ts:56` | 轮次收尾时一次性写出本轮全部消息，同轮记录 `from_seq/to_seq` 相同；消息 id 唯一，形如 `u-turn-<seq>`、`a-steer-<seq>`；工具输出不截断。子会话没有自己的 `turn/stopped`，收尾只改 meta 与投影，从原始事件重建后子会话的多轮可能合并成一段 |
| 元信息与热路径 | `store/sessions.ts:203`、`:545`、`:574`、`:582`、`:716` | `record()` 在流式期间约每 300 ms 刷一次检查点，`persist()` 每次同步序列化并原子替换整个 `meta.json`，会话列表冷读时完整解析每个 meta；进行中的轮次只在内存 |
| 事件日志覆盖范围 | `engines/ohmyagent/engine.ts:129`、`store/sessions.ts:146` | 资源变更与 `session/switchModel` 不进事件日志，凭它恢复不了历史模型与资源 |
| 资源快照 | `protocol/src/runtime-resources.ts`、`sync/resource-library.test.ts:123`、`server/session-resources.ts:165`、`engines/ohmyagent/engine.ts:110` | 有配置 `revision` 与状态 `state_version`，同一 revision 下状态可从 preparing 变 ready；快照只在 `LiveSession` 内存里，引擎启动与退出时清空 |
| 轮次结束事件 | `transport/protocol.go` 的 `TurnStoppedParams` | stop_reason、usage、subagent_usage、context；`engine.ts:213` 转发时丢了 `subagent_usage` |
| 错误归一 | `engines/ohmyagent/errors.ts:37` | 认不出的错误原样返回原文 |
| 技能与连接器目录 | `sync/resource-library.ts`、`session-manager.ts:1228` | 带 id 的目录，服务端技能在快照里是 `skill/server/<uuid>`，本机技能是 `skill/local/<名字>`；`/命令` 发送前已解析到技能 id；MCP 服务器名由运行时派生（`session/servernames.go`），引擎接受配置时记下服务名到服务键的对照，连接器的服务键是 `server/<uuid>` |
| `Skill` 工具 | `tools/skill_tool.go:36` | 接受任意字符串，找不到时原样回显 |
| 请求头通道 | `engines/types.ts`、`sync/resource-library.ts:371` | 引擎把 `RuntimeModelConfig.headers` 挂到全部模型请求；MCP 配置已按会话下发 headers；都还没放会话头 |
| 其它调用入口 | `media/backend.ts:12`、`media-service.ts:21`、`session-manager.ts:177` | 生图只带 `X-Api-Key`，操作里有 `sessionId`；画布分层 Agent 用临时引擎会话 |
| 设置读取 | `server/billing-client.ts:99` | 已按 ETag 拉取 `GET /api/v1/settings` |
| HTTP 封装、退出 | `server/api.ts:57`、`apps/desktop/src/main/runtime.ts:235` | 错误响应只留状态码；退出最多等 5 秒 `logout/done` |
| 引擎接受指定会话 id | `transport/stdio.go:1327` | `session/create` 有 `session_id` 时采用；普通会话今天不传，设计会话用 `engine.prepareSession()` 返回的 id |

### 1.3 缺口

会话 id 由引擎生成，服务端不知道；没有稳定设备 id；客户端没有上报通道、没有队列、进行中的轮次没有持久化上下文；会话头不发，生图与临时 Agent 没有归属；服务端没有会话写入接口、轮次表、资源统计、分组快照。技能加载的三条路都不经过服务端，但 runtime 都能观察到：模型经 `Skill` 工具，用户经 `/命令` 由引擎改写正文，工作流经 `Workflow complete_step`。

## 2. 两期共用的规则

### 2.1 会话 id 与设备 id

会话 id 由 runtime 在 `session/new` 时生成 UUIDv4，经 `session/create` 传给引擎，本地、引擎、服务端同值，终身不变；设计会话沿用 `engine.prepareSession()` 返回的 id。不由服务端签发：引擎会话与本机目录在服务端应答前就要有 id，子代理的 id 由引擎在 loop 内部同步生成无法先申请，服务端签发的 POST 重试仍要客户端幂等键，服务端已有客户端生成 UUID 的先例。服务端校验格式与版本位、按 token 决定归属、拒绝他人 id、限制每用户会话数。

Desktop 在全新账号目录的 `auth.json.machineId` 保存设备 ID，旧目录沿用安装级 `prefs.json.machine_id`。宿主经 `HostInit` 交给 runtime。退出或切换账号保留各自的设备 ID；删除整个账号目录后再登录会生成新 ID。设备资料上报独立于会话，见 2.7 节；会话上报不依赖设备资料是否上传成功。

按[设备与运行时的定义](DEVICE-RUNTIME-DEFINITIONS.md)，owner/machine 定位设备，runtime 是该设备上的执行服务。sessions.device_id 继续表示执行安装；操作来源由 input.origin 表达。机器标识不是私钥证明，资料上报不能取得远程控制权。

### 2.2 子代理

子代理在引擎和 runtime 里都是独立会话，服务端也是。已核对：子 loop 的 id 由 `internal/agent/loop.go:455` 生成；子代理事件带 `parent_session_id`，runtime 在 `session-manager.ts:386` 收养；子代理目前沿用父会话的 provider 与 MCP 客户端，请求头随之继承；引擎不给子会话发 `turn/stopped`，用量汇总进父会话该轮的 `subagent_usage`；子代理工具表没有 `Agent`，暂无嵌套。

规则：子会话上报自己的会话与轮次，会话带 `parent_session_id`，登记时机是收养时刻，靠占位会话归位；一次子代理运行是一轮，`usage` 为 null，收尾时由父会话生成报告；任务统计只数顶层会话，费用经 `parent_session_id` 归到顶层会话汇总，当前没有嵌套，一层足够；引擎改动后子代理的每个模型与 MCP 请求带两个头，`X-MAI-Session-ID` 是子会话 id，`X-MAI-Parent-Session-ID` 是父会话 id，网关据此在建占位时就挂上父子关系；改动合入前只带父会话的 `X-MAI-Session-ID`，记在父会话名下，按顶层会话汇总结果相同；`Agent` 工具的 `model` 参数在 MonkeyAI 下回落到父 provider，引擎改动时新建的子 provider 也要带两个头。

### 2.3 请求头、调用入口与占位会话

请求头统一用 `X-MAI-` 前缀，避免与代理、网关或第三方组件的同名头冲突：会话归属用 `X-MAI-Session-ID`，父会话用 `X-MAI-Parent-Session-ID`，宿主标识用 `X-MAI-Machine-ID`。服务端今天读的是 `X-Session-ID`，见 `internal/proxy/proxy.go:179` 与 `internal/mcp/gateway.go:189`，改为优先读 `X-MAI-Session-ID`；`X-Session-ID` 是已发布在 `api/agent.yaml` 里的名字，作为旧名继续接受，两者同时出现时以 `X-MAI-` 为准，MonkeyAI 客户端只发新名。仓库里已有的 `X-MonkeyAI-Resource-Version` 一并改为 `X-MAI-Resource-Version`：服务端不读它，它只是让引擎的 MCP 客户端把目录变化当作新的连接身份，改名是纯客户端改动，落点是 `sync/resource-library.ts:371`、`server/resource-flow.test.ts:325`，以及 `docs/LOCAL-STORAGE.md` 与 `docs/RESOURCE-CONFIG.md` 里的名字。

| 入口 | 位置 | 头的取值 | 独立会话 |
| --- | --- | --- | --- |
| 普通会话的模型请求 | `models.ts:61` 的 `runtimeConfig()`，创建与切换模型都带 | 本会话 | 是 |
| 连接器的 MCP 请求 | `sync/resource-library.ts:371` | 本会话 | 随所在会话 |
| 子代理 | 引擎改动后 `X-MAI-Session-ID` 为子会话，另带 `X-MAI-Parent-Session-ID`；改动前只有父会话的头 | 见 2.2 | 是 |
| 生图与图片编辑 | `media/backend.ts`，`MediaService` 各操作带 `sessionId` | 发起调用的会话 | 随所在会话 |
| 画布分层 Agent 的临时引擎会话 | `session-manager.ts:177`，`sessionConfig()` 加会话参数 | 发起它的设计会话 | 否，归入设计会话，不登记 |
| 新增模型的发现与试调用 | `_monkeyai/config/models/discover`、`test` | 不带头 | 无会话调用 |

网关只能把调用关联到会话，没有轮次标识：精确的 Token、积分、时延统计到会话级为止；轮次级用量是报告里的引擎口径，管理端标注口径差异。若将来需要逐轮账单，要给每次请求补稳定的轮次关联，不能按时间窗口推断。

网关处理带头的调用：缺失照旧记录；非法 UUID 返回 400；已存在且属于当前用户则归入；属于他人返回 403 `invalid_session`；不存在则建占位会话再归入。占位会话 `owner_user_id` 取自调用密钥，`group_id` 按 2.6 节快照，`placeholder=true`，`device_id` 为空，`title` 为空串，`client_type` 为 `unknown`，`started_at` 与 `last_active_at` 都取当前时间且标 `started_at_provisional`。用 `INSERT … ON CONFLICT DO NOTHING` 建立，每用户占位上限，超时 24 小时未补齐的单列为数据质量问题且不进统计。生图网关同样处理并写 `image_calls.session_id`。请求带 `X-MAI-Parent-Session-ID` 时，父会话存在且属于同一用户才采用：建占位时直接写 `parent_session_id`，已有行的 `parent_session_id` 为空时补上，非空时不覆盖；父会话不存在或属于他人则忽略该头。会话 PUT 仍是父子关系与代理类型的权威来源。

### 2.4 宿主与多端控制

谁持有会话，谁上报。上报绑定在宿主 runtime，多端控制只是多个 ACP 客户端连到同一个 runtime，服务端桥接只转发。每次会话级写入带 `X-MAI-Machine-ID`。首次会话 PUT 在同一事务里校验归属并以 `UPDATE … SET device_id = $machine WHERE id = $id AND owner_user_id = $user AND device_id IS NULL` 认领空宿主，占位会话因此可被后到的宿主认领；绑定后其它机器的写入返回 409 `not_host`，普通 PUT 不能改宿主，客户端不重试并标记。游标冲突只是同一宿主的续传信号，不承担排他。「这条输入是谁发的」由轮次的 `input.origin` 回答，本机取宿主标识，桥接来的取桥接注入的 `source`，需要在 `initialize` 处理里保存 `clientInfo`。引擎的 `session/handoff` 目前不使用。

会话登记与轮次上传使用有效登录凭据并核对账号、宿主和会话归属。两项操作均无需业务 scope。X-MAI-Machine-ID 用于宿主一致性检查。已验证设备继续要求可信身份，服务端适配状态见[服务端设备证明契约](REMOTE-RUNTIME-BACKEND.md#4-设备证明与后续独立授权)。

独立运行补充：会话 `client.type=runtime` 描述执行宿主，Desktop 托管为 desktop；控制端来源继续使用 input.origin。服务端会话枚举、数据库 CHECK、统计筛选和管理端展示均需接受 runtime。2026-10-22 的缺口与验收清单见[独立会话上报补齐](REMOTE-RUNTIME-BACKEND.md#101-独立运行会话上报补齐2026-10-22)。独立客户端登录后即可读取上报策略、登记会话和上传轮次。网关密钥和设备资料仍等待设备证明。

### 2.5 设置与开关

`GET /api/v1/settings` 不是会话上报协议的一部分，它是 runtime 启动后按 ETag 读取并轮询的现有设置接口。本方案在 `settings` 里新增一段：

```json
"session_reporting": { "enabled": true, "level": "stats" }
```

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `enabled` | boolean | 为真才启用会话与轮次上报和会话头；整段缺失等同为假，旧服务端因此行为不变 |
| `level` | `stats` 或 `full` | `stats` 是第一期，含会话标题与统计；`full` 是第二期，增加记录、文件与执行中报告。认不出的值按 `stats` 处理 |

runtime 启动路径读出这一段交给同步模块，ETag 变化时热应用；设备登记不看它。级别对轮次的作用在轮次开启时锁定，写进 `pending_turn.level`，一轮之内不变，见 4.1 节。没有其它字段：批次、频率、退避、阈值是客户端常量，上限由服务端状态码强制，版本在报告里协商。旧会话在新轮次开始时补登记，只上报之后的新轮次，功能启用前的历史轮次不补传。

### 2.6 `sessions` 行的列归属与时间语义

| 写入方 | 列 |
| --- | --- |
| 建行者，网关占位或首次会话 PUT | `id`、`owner_user_id`、`group_id` 快照、`created_at`、`started_at`、`last_active_at` 初值等于 `started_at`。分组规则与 `billing_transactions.group_id` 一致 |
| 首次绑定宿主的会话 PUT | `device_id`，只写一次 |
| 会话接口 | `state_seq`、`title`、`title_source`、`session_type`、`expert_id`、`model_id`、`mode`、`workspace_kind`、`client_type`、`client_version`、`engine_version`、`runtime_version`、`parent_session_id`、`started_at`、`started_at_provisional=false`、`placeholder=false`、`client_deleted_at`、`state_received_at`、`clock_suspect` |
| 轮次接口 | `turn_count`、`ended_at`、`last_active_at`、`failure_code`、`last_stop_reason`、`active_seconds`、`resources_snapshot_id`、`acked_turn`、`facts_version`；第二期加 `last_heartbeat_at` |
| 记录入库，第二期 | `records_generation`、`records_acked_record_seq`、`replay_version` |
| 服务端任务 | `purged_at`、`records_retention_before`、`records_purged_at`、质量标记 |

`last_active_at` 由建行者初始化为 `started_at`，之后只由轮次接口推进，「尚无轮次」的含义是 `turn_count=0`。没有一列同时依赖两个写入方。`client_name` 由 `client_type` 与设备登记推得。轮次接口的会话列全部由轮次表重算，不做增量累加。第一期没有 `status` 列的客户端语义，「近期活跃」由网关活动判断。

业务发生时间与服务端收到时间分开保存，互不替换：`started_at`、轮次起止按客户端原样存，补传不改成今天；`state_received_at`、轮次的 `received_at` 是服务端时间。实时更新里两者相差超过 5 分钟置 `clock_suspect`，只标记。`ended_at >= started_at` 由客户端保证，违反返回 400。补传不算当前活动。

### 2.7 设备元数据登记（原规划）：`PUT /api/v1/endpoints/{machine_id}`

当前 Go 客户端已调用本节设备 PUT，核对的后端尚无此接口与表。设备资料上传不受 session_reporting 或远程访问开关控制。按[设备记录与字段职责](DEVICE-RUNTIME-DEFINITIONS.md#3-设备记录与字段职责) 创建 owner/machine 设备行，经过私钥证明的首次握手关联这条安装记录。设备 PUT 不作为远程上线的前置依赖，历史归因仍用会话与轮次快照。

元数据上报不授予远程控制权。发布执行设备还需确认 owner/machine、授权族和设备私钥证明；本节上报成功不自动开启远程访问。

此入口只允许设备资料字段，不写执行公钥、授权、撤销版本或在线租约。旧 runtime_version、engine_version 作为安装上报兼容快照，不能覆盖已认证执行连接的版本和能力。设备列表同时展示资料与经核验的执行状态。

| 字段 | 来源 |
| --- | --- |
| `client_type`、`client_name`、`client_version`、`channel` | 常量、`app.getVersion()`、更新渠道，未打包为 `dev` |
| `device_name` | `os.hostname()`，与调用密钥名称一致 |
| `platform`、`os_version`、`arch` | `process.platform` 按待实现的设备平台契约映射，Web 范围需明确；`process.getSystemVersion()`；`process.arch` |
| `locale`、`system_locale`、`timezone` | 设备级 `prefs.json` 经 `resolveLocale`；`app.getLocale()`；`Intl` 时区 |
| `runtime_version`、`engine_version`、`electron_version` | `RUNTIME_VERSION`；引擎就绪握手；`process.versions.electron` |
| `protocol_version` | 可选，桥接协议主版本 |

时机见第 0 节常量。主进程收集，经 `HostInit` 交 runtime，Go 上报模块独立调度设备 PUT；只更新设备资料与 `last_reported_at`。当前实现遇到 404 后默认延至正常 24 小时间隔再尝试；其他错误保留重试，服务端有效的 Retry-After 优先。设备上报失败不阻止会话与轮次上传，也不能改变执行端在线或授权状态。设备资料配额与远程连接配额分别计算。不含用户内容；`device_name` 可能含人名，与调用密钥名称的暴露面相同。

## 3. 第一期：统计上报

所有会话级接口用当前用户的 OAuth Bearer access token，身份由服务端确定；都带 `X-MAI-Machine-ID`；`{id}` 是 UUID。

### 3.0 接口职责与调用时机（当前 Go 实现）

会话 PUT 保存当前状态，轮次 POST 保存已完成的统计事实。
会话 PUT 的标题是当前名称；轮次报告另带封存本轮时的标题快照，不回写会话名称。
`state_seq` 表示元数据版本；`turn_index` 表示轮次，二者独立增长。
不要求每轮各发送一次 PUT 和 POST。

| 事件 | 会话 PUT | 轮次 POST |
| --- | --- | --- |
| 引擎创建新会话，runtime 登记同一 ID | 新建待上传快照；此时可没有标题 | 没有已完成轮次，不发送 |
| 首条输入生成临时标题，或引擎返回 `session_summary` | 本机采用的标题或来源变化时更新快照 | 不因标题变化发送；收尾封存时把当时采用的标题固定进本轮报告 |
| 手动改名、恢复自动标题；模型、模式等元数据变化 | 更新快照；关闭会话后改名也适用 | 不产生新轮次 |
| 正常完成、失败、取消或中断 | 不因轮次结束而强制 PUT | 先封存本轮，再由后台生成报告；已生成的连续轮次可以组批上传 |
| 恢复已登记会话 | 发现元数据差异时更新快照 | 继续上传未确认的报告 |
| 未登记旧会话开始新轮次 | 按当前策略补登记，保存当前会话快照 | 从当前日志游标开始采集，收尾后上报；历史轮次不补传 |
| 本机删除会话 | 更新 `client_deleted_at` 和快照版本 | 保留并继续上传未确认报告 |

表中的更新先写本机上报状态，再唤醒后台，不在标题或收尾回调中执行 HTTP。
发送要求组织已开启上报、客户端未暂停，且该会话未被清除或整体暂停；轮次错误只限制 POST。
策略确认指后台自动读取现有 `session_reporting.enabled` 开关，不增加用户授权步骤。
首次策略未知时暂存新创建会话或开始新轮次的旧会话，确认开启后才上传；关闭或暂停时不登记。
未登记的历史会话不因改名或恢复而补报；开始新轮次时补登记，从当前日志游标采集，不扫描历史轮次。
轮次服务自身兜底登记，单轮临时会话也适用；普通子会话开轮及临时会话创建、开轮共用父元数据补齐，不生成父会话的历史轮次。
已登记会话在重启后也暂存首次策略返回前的新轮次，不能因策略未就绪静默跳过。
暂存边界与日志区间持久保存，新轮次先封存，确认开启后生成；确认关闭只丢弃本次待确认轮次，既有积压和服务端确认游标保持不变。
丢弃决定写盘失败时保留在内存，后续开启仍先重试保存；保存成功才清理，清理可跨重启继续。
未决或清理失败时不上传这些轮次，也不删除仍需读取的普通会话日志。

标题生成与轮次收尾异步进行。若第 1 轮报告已上传，新标题稍后到达，客户端仍会单独排队 PUT；无需等第 2 轮。已封存的轮次不改写；当前引擎在 `turn/stopped` 之前返回 `session_summary`，所以本轮报告通常已带模型摘要。
标题和来源均未变时，不推进 `state_seq`。手动标题不会被后续自动摘要覆盖。
短时间内多次元数据变化可以合并为最新快照；已发出版本的重试内容保持不变。
一轮可能没有标题 PUT，也可能先上传临时标题、再上传自动标题；一次 POST 最多包含 50 轮。

当前发送顺序由 [sync.go](../apps/runtime/internal/reporting/sync.go) 实现：符合发送条件的会话 PUT 优先，随后 POST 已生成且尚未确认的轮次。上传线程不调用 `buildThrough`，也不等待生成器的锁；独立生成器推进 `built_through` 后唤醒上传。
每账号串行轮转会话；完成一次同步后至少等待 2.1 秒才启动下一次，实际等待还受调度、退避和其他会话积压影响。
PUT 与 POST 各自保存失败次数和退避时间，复用同一上传线程、认证和账号限速。
首次登记尚未确认时不发送 POST。会话已经登记后，元数据临时退避不阻止后续调度上传轮次。
子会话等待父会话登记；父会话已清除或整体暂停时，子会话也不发送。

| 错误范围 | 本机状态与后续行为 |
| --- | --- |
| 本地构建或恢复失败 | `build_error` 保留告警，生成器重试已封存报告；PUT 和已经生成的连续轮次仍可上传 |
| 轮次内容、快照或确认游标冲突，以及服务端拒绝报告的 4xx | 记 `turn_held`，按最大退避 5 分钟重试，runtime 重启后立即重试一次；422 版本不支持、单轮仍超限和本机报告文件缺损只在重启后再试；标题仍可 PUT；轮次 POST 成功或服务端确认游标越过该轮后清除 |
| 轮次请求临时失败 | 只退避 POST；PUT 成功不重置该退避 |
| 会话快照被拒（4xx）或响应无法解析 | 记 `held`，按最大退避 5 分钟重试，重启后立即重试一次，PUT 成功后清除；子会话等待父会话恢复 |
| 明确宿主或归属冲突，`not_host` 或 `session_owned_by_other` | `held` 停止整个会话，不重试；不能借标题更新绕过 |
| `403 device_identity_required` | 保留上报队列；设备绑定成功后提前重试上一次因缺少设备证明被拒的 PUT 或 POST，仍遵守账号限速 |
| 其他 403 | 保留原始原因，按请求范围记 `held` 或 `turn_held`，每 5 分钟自动重试；服务端恢复接收后自动补传 |
| 组织关闭、退出暂停、401 或 429 | 保留组织和账号级限制；429 遵守 Retry-After |
| 服务端 410 | 标记清除并终止整个会话及其子会话，不重新登记 |

PUT 确认只清理元数据请求的退避；POST 确认只清理轮次请求的退避及暂停。
构建全部已封存轮次成功后才清除构建告警，不能误清轮次上传冲突。
旧版将任意 403 写成永久 `held=forbidden`，原始原因和请求范围已丢失。恢复时只将本机 `acked_state` 置零，以原快照重新 PUT；服务端确认后继续传原报告，不修改会话序号、内容或宿主。
退出登录的限时排空不会因个别报告故障提前放弃待发送的标题，仍受调用方的时间预算约束。

### 3.1 会话：`PUT /api/v1/sessions/{id}`

完整快照。`state_seq` 单调递增，同序号重试内容相同，服务端只接受不小于已存值的序号；不做局部更新，因为局部更新加整行序号会让迟到的旧请求被拒而其中字段永远丢失。创建、元数据变化、删除时更新本机快照，后台发送尚未确认的版本；具体触发见 §3.0。

| 字段 | 说明 |
| --- | --- |
| `state_seq` | 单调序号 |
| `client` | `type`、`machine_id`、`version`、`engine_version`、`runtime_version`，创建时的快照；轮次级归因用轮次里的版本 |
| `session_type` | `conversation`；设计画布与定时任务按现有枚举映射 |
| `parent_session_id` | 子代理会话填父会话，顶层为 null |
| `title`、`title_source` | `stats` 也上传本机会话标题；来源为 `prompt`、`agent`、`user`。尚无标题时省略；清空标题且无自动标题时发送 `title=""`、省略来源，服务端应清空两者 |
| `expert_id`、`model_id` | 服务端资源 id；本机专家为 null |
| `mode`、`workspace_kind` | `default`、`plan`、`auto`、`bypassPermissions`；`chat`、`project`、`folder`，不传路径 |
| `started_at` | 业务时间，原样存 |
| `client_deleted_at` | 用户本机删除时间 |

响应 `200 { "state_seq", "acked_turn", "server_time" }`。首次 PUT 建行或补齐占位并认领宿主。错误：400 `invalid_state`、`time_order` 记 `held` 并按 §3.0 退避重试；401 等 token；403 `session_owned_by_other` 停止；409 `stale_state_seq` 用响应序号加一重发，`not_host` 停止并标记；429 按 `Retry-After`。

### 3.2 轮次：`POST /api/v1/sessions/{id}/turns`

第一期只上传已完成轮次。收尾先封存本轮，后台生成不可变报告并持久化，再按连续 `turn_index` 组批上传；每轮一份报告不等于每轮一次 HTTP 请求。报告按轮次序号幂等，只追加不替换，携带 `facts_version`，不含 `phase` 字段。第二期的 `started` 与 `running` 仍是待实现设计，见 4.4 节。

#### 3.2.1 本机的上报状态文件

上报状态不放进 `meta.json`：`meta.json` 在流式期间每 300 ms 随检查点整份重写，会话列表冷读也要解析它，任何会增长的队列放进去都会把上报故障变成聊天卡顿。上报状态单独放在会话目录下的 `reporting.json`，原子替换加 fsync，只在轮次开启、轮次收尾、服务端确认、删除标记这几个时机写，与 `meta.json` 的检查点互不依赖。功能关闭时不创建。

```json
{
  "state_seq": 12, "state_seq_acked": 12,
  "next_turn_index": 5,
  "pending_turn": { "turn_index": 5, "level": "stats", "input_seq": 133, "started_at": "…",
                    "model_id": "9a1e…", "thinking": { "enabled": true, "effort": "medium" },
                    "resources_snapshot_id": "sha256:7c1e…", "client_version": "26.928.1", "engine_version": "…",
                    "input": { "kind": "prompt", "origin": { "client_type": "desktop", "machine_id": "3f0c…" }, "command_skill_id": null, "attachments": 0, "canvas_nodes": 0 } },
  "pending_reports": [ { "turn_index": 4, "…": "finished 报告原样" } ],
  "overflow": null,
  "acked_turn": 3,
  "snapshots": { "sha256:7c1e…": { "acked": true, "revision": 7, "state_version": 9, "items": [ "…" ] } },
  "client_deleted_at": null,
  "held": null
}
```

| 字段 | 谁写、何时写 | 何时清 |
| --- | --- | --- |
| `state_seq`、`state_seq_acked` | 会话元数据变化时前者加一并 PUT；服务端 200 后写后者 | 不清 |
| `next_turn_index` | 轮次开启时加一，与 `pending_turn` 同一次写；一轮只加一次，收尾不再动 | 不清 |
| `pending_turn` | 轮次开启时、输入送给引擎之前写入 | 收尾时与报告入队同一次写清空；引擎同步拒绝这次发送时，同一次写回滚它和计数器 |
| `pending_reports` | 收尾时把 `finished` 报告入队，按 `turn_index` 升序 | 服务端确认该轮后出队 |
| `overflow` | 队列超过第 0 节上限时，最老的报告追加到 `reporting-overflow.jsonl`，这里记 `{ from_turn, to_turn, read_offset }` | 溢出文件排空后删除并置 null |
| `acked_turn` | 每次轮次接口响应后写服务端返回值；它是连续确认到的位置，不会跳过丢失的轮次 | 不清 |
| `snapshots` | 引擎给出新资源快照时按 `snapshot_id` 存全文与 `acked=false`；服务端确认后置 `acked=true`，全文保留 | 只在 `acked=true` 且不再被 `pending_turn`、`pending_reports`、溢出文件里任何报告引用时删除；当前轮次引用的快照永不删除 |
| `client_deleted_at` | 用户删除会话时写，目录随后进 trash | 随目录删除 |
| `held` | 服务端拒绝会话快照或归属冲突时写原因，界面据此提示 | 被拒的快照按 §3.0 退避重试，PUT 成功后清空；归属冲突不重试 |

快照的回收条件里「服务端已确认」和「本地仍被引用」是两件事：确认只解决上传时的引用，恢复时重新归一技能与工具身份仍要读本地全文，而引擎重启后内存快照会清空、当前目录也可能已变。所以下一轮复用已确认的快照 id 时，本地全文必须还在。第一期本机新增的文件只有这两个：`reporting.json` 常在，`reporting-overflow.jsonl` 只在积压超限时出现；`meta.json` 与 `replay.jsonl` 不改。

#### 3.2.2 轮次的开启、收尾与恢复

轮次开启：runtime 在把输入送给引擎之前写 `pending_turn` 与 `next_turn_index` 并 fsync。`pending_turn` 含本轮上下文，全部取自开启那一刻：级别、`input_seq`、`started_at`、模型、thinking、快照 id、客户端与引擎版本、输入类型与来源、解析到的技能 id、附件与画布节点计数。开启路径有四条：用户输入经 `session/sendMessage`；引擎同步拒绝时同一次写回滚，busy 重试沿用同一个 `pending_turn`；通知与定时触发的轮次由引擎主动开启，runtime 收到 `turn/started` 时补写 `pending_turn`，`kind` 为 `notification` 或 `cron`；子会话在收养时写 `pending_turn`，`kind` 为 `agent`。

轮次收尾：封存时把会话当时采用的标题及来源固定进本轮上下文，生成 `finished` 报告，入 `pending_reports`，同一次写清空 `pending_turn`。四条收尾路径走同一段代码：原生 `turn/stopped`、新输入打断、引擎退出或崩溃恢复、子会话由父会话收尾。收尾时用到的工具调用、审批计数、steer 与压缩次数不持久化，它们都在 `events.jsonl` 里，从 `input_seq` 之后的事件重算；输入正文同样从日志取：用户轮次与一次性 Agent 取 `session/sendMessage` 的消息，引擎内部子代理、通知与定时轮次取首条非 steer 的 `user_message`，去掉附件与画布节点行后截断到 2000 个码点。

恢复：`reporting.json` 有 `pending_turn` 而队列里没有该轮时，用 `pending_turn` 加 `input_seq` 之后的原始事件补报告；`events.jsonl` 先于任何状态文件落盘，事件里通常已有 `turn/stopped`，能补出完整的结局与用量；没有则记 `interrupted`、用量为 null；两种情况都标 `recovered=true`。身份归一读本地 `snapshots` 里该轮引用的快照，不读当前目录。报告的上下文不能从 `events.jsonl` 重建，因为模型切换与资源变更不在事件日志里，`pending_turn` 是它们唯一的持久来源；功能启用前的会话没有这些，不补传。

#### 3.2.3 资源快照身份与资源键

`snapshot_id` 是快照内容的规范化摘要：`items` 按 id 排序，每项只取 id、kind、name、source、version、digest、enabled、available、status、reason，序列化取 SHA-256，前缀 `sha256:`。它不依赖 `revision`、`state_version` 与引擎实例，同一配置从 preparing 变 ready 得到新 id，引擎重启后相同内容得到相同 id。报告里引用而服务端没确认过的快照，随批带全文。

快照项、工具聚合、技能事件在上传前都归一到同一个 `resource_key`，服务端按它连接开启与使用：服务端资源为 `<kind>:<uuid>`，例如 `skill:3f0c…`、`connector:9b7d…`、`expert:…`、`rule:…`；本机资源为 `<kind>:local:<名字>`，例如 `skill:local:review`、`connector:local:local-jira`。快照里的 `skill/server/<uuid>`、`skill/local/<名字>`、MCP 服务器名与 `mcp-tool/<server>/<tool>` 都在客户端映射成这个键（服务名先经已接受配置的对照换成服务键；本机服务名是派生的也仍用用户填写的名字），映射规则在 `packages/protocol` 里一处实现，快照项保留原始 `id` 供排错。

#### 3.2.4 请求与字段

请求体，查询参数 `after_turn` 为客户端认为的已确认轮次：

```json
{
  "facts_version": 1,
  "snapshots": [ { "snapshot_id": "sha256:7c1e…", "revision": 7, "state_version": 9, "items": [ { "id": "skill/server/3f0c…", "resource_key": "skill:3f0c…", "kind": "skill", "name": "excel", "source": "team", "version": "3", "digest": "sha256:…", "enabled": true, "available": true, "status": "ready" } ] } ],
  "turns": [
    { "turn_index": 4, "level": "stats",
      "input_seq": 101, "started_at": "2026-09-29T10:00:00+08:00", "ended_at": "2026-09-29T10:07:41+08:00",
      "stop_reason": "complete", "error_code": null, "recovered": false,
      "title": "在浏览器中打开网页", "title_source": "agent",
      "model_id": "9a1e…", "thinking": { "enabled": true, "effort": "medium" }, "resources_snapshot_id": "sha256:7c1e…",
      "client_version": "26.928.1", "engine_version": "…",
      "usage": { "input_tokens": 41200, "output_tokens": 3100, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 38000 },
      "subagent_usage": null, "context_used": 51200, "context_window": 200000,
      "input": { "kind": "prompt", "origin": { "client_type": "desktop", "machine_id": "3f0c…" }, "command_skill_id": "3f0c…", "attachments": 1, "canvas_nodes": 0, "steers": 0, "text": "打开网页" },
      "files_changed": { "created": 1, "updated": 2, "deleted": 0 }, "compactions": 0,
      "permissions": { "asked": 2, "allowed": 2, "denied": 0 },
      "tools": [
        { "category": "builtin", "name": "Bash", "calls": 7, "failed": 1, "duration_ms": 15400 },
        { "category": "builtin", "name": "Edit", "calls": 3, "failed": 0, "duration_ms": 120 },
      "title": "在浏览器中打开网页", "title_source": "agent",
        { "category": "skill", "name": "Skill", "resource_key": "skill:3f0c…", "resource_origin": "team", "resource_version": "3", "calls": 1, "failed": 0, "duration_ms": 400 },
        { "category": "connector", "resource_key": "connector:9b7d…", "resource_origin": "team", "target": "search", "calls": 4, "failed": 1, "duration_ms": 2310 },
        { "category": "local_mcp", "resource_key": "connector:local:local-jira", "resource_origin": "local", "target": "get_issue", "calls": 2, "failed": 0, "duration_ms": 880 }
      ],
      "skill_events": [
        { "resource_key": "skill:3f0c…", "name": "excel", "origin": "team", "version": "3", "digest": "sha256:…", "trigger": "user", "ok": true },
        { "resource_key": "skill:3f0c…", "name": "excel", "origin": "team", "version": "3", "digest": "sha256:…", "trigger": "model", "ok": true }
      ] }
  ]
}
```

| 字段 | 规则 |
| --- | --- |
| `turn_index` | 从 1 起，来自持久化计数器；只有 `prompt`、`notification`、`cron`、`agent` 类输入开启新轮次，steer 归入当前轮并计入 `input.steers` |
| `level` | 开启时锁定的级别，`stats` 或 `full`，第二期用它判断该轮有没有转录 |
| `input_seq` | 开启本轮的输入在 `events.jsonl` 里的序号，等于本轮投影记录的 `from_seq`，第二期用来对齐记录 |
| `stop_reason` | `complete`、`interrupted`、`error`、`max_turns`、`output_limit`、`unknown`；`unknown` 只用于收尾后报告丢失又无法判定结局的情况，统计单列为「结局未知」，不进完成率分母 |
| `error_code` | 只允许白名单机器码：`engines/ohmyagent/errors.ts` 的 `PATTERNS` 原因码与 `upstream_unauthorized`、`upstream_rate_limited`、`upstream_unavailable`；`engineErrorReason()` 认不出时返回原文，这类一律 null。`upstream_rejected`（网关把上游拒绝的请求包成 5xx）与 `tool_name_rejected`（工具名不被模型接受）目前只用于界面提示，服务端放开轮次校验后再加入白名单 |
| `model_id`、`thinking`、`resources_snapshot_id`、`client_version`、`engine_version` | 取自 `pending_turn` |
| `usage` 等 | 引擎 `turn/stopped` 原值；子会话与非原生收尾为 null。Token 以网关为准，这里用于按轮拆分与子代理占比 |
| `input.command_skill_id` | `requestedSkill()` 解析到的技能资源 id，没有解析到就是 null；命令词只作为 `input.text` 的一部分出现 |
| `input.text`、`input.text_truncated` | 开启本轮的输入正文：用户输入，或子代理与一次性 Agent 收到的父 Agent 生成的提示词，通知与定时轮次取触发消息；不含附件行、上传路径和原始文件名，NUL 在识别附件行之前去掉；超过 2000 个码点时截断并置 `text_truncated=true`，未截断时省略该标记；本轮没有输入事件时省略 |
| `title`、`title_source` | 封存本轮时会话采用的标题及来源，来源为 `prompt`、`agent`、`user`；尚无标题时省略，上传的标题去掉 NUL。当前引擎在 `turn/stopped` 之前返回 `session_summary`，所以通常是本轮的模型摘要；晚到的摘要与改名只更新会话 PUT，不改写已封存的轮次 |
| `tools[]` | 本轮工具调用按「类别加资源键加工具名」聚合，每组一条：`calls`、`failed`、`duration_ms` 之和。`category` 取 `builtin`、`skill`、`workflow`、`agent`、`connector`、`local_mcp`：`Skill` 与 `SkillSearch` 归 `skill`，`Workflow` 归 `workflow`，`Agent` 归 `agent`，`mcp__<服务名>__x` 且服务名在已接受配置里对应连接器（服务键 `server/<uuid>`）归 `connector`，其它 `mcp__` 归 `local_mcp`，其余 `builtin`。`resource_*` 只来自本轮快照，生成时固定。`target` 是连接器或本机 MCP 的工具名；`Skill` 一组不带 `target`，技能身份在 `skill_events` 里 |
| `skill_events[]` | 每次技能正文进入上下文一条。`user` 来自 `requestedSkill()`；`model` 来自 `Skill` 调用，先取结果首行 `# Skill: 名字`，再取输入 `skill`，在本轮快照的技能里精确匹配，匹配一个记键与名，多个记 `ok=false, reason=ambiguous`，匹配不到或结果以 `Skill not found` 开头记 `ok=false, reason=unresolved`，不记名字；`workflow` 来自 `Workflow complete_step` 结果里的 `# Skill:` 标题，同样必须精确匹配。`SkillSearch` 不产生事件。引擎里没有 `SkillLoad`，技能的 `paths` 不会按路径自动激活。不从模型输入或工具正文制造名字 |

服务端处理：`turns` 按 `turn_index` 严格递增且大于 `acked_turn`，不大于的视为重复忽略；`after_turn` 不一致返回 409 与实际值；入库在一个事务里写快照、写轮次、同轮的工具聚合与技能事件先删后插，再按 3.4 节重算会话列。服务端已确认的轮次不会被替换；本地状态与服务端不一致时以服务端已确认的为准，客户端从 `acked_turn` 之后继续。

响应 `200 { "acked_turn": 4, "accepted": 1, "duplicates": 0, "snapshots_acked": [...] }`。错误：404 `session_not_registered` 先 PUT 会话；409 `cursor_mismatch` 重置游标，`unknown_resources_snapshot` 随批带快照重发，`not_host` 停止并标记；413 按轮拆分，单轮 `tools` 超过 500 组只保留前 500 组并置 `truncated`；422 `unsupported_version` 记 `turn_held` 并提示，只在 runtime 重启后重试；429 按 `Retry-After`；5xx 与网络错误指数退避。

### 3.3 服务端表

`sessions` 新增列：`group_id`、`model_id`、`mode`、`workspace_kind`、`client_version`、`engine_version`、`runtime_version`、`parent_session_id`、`placeholder`、`started_at_provisional`、`clock_suspect`、`state_seq`、`state_received_at`、`resources_snapshot_id`、`acked_turn`、`facts_version`、`last_stop_reason`、`active_seconds`、`client_deleted_at`、`purged_at`。`device_id` 已有，占位时为空。

| 表 | 主键 | 列 |
| --- | --- | --- |
| `session_turns` | `(session_id, turn_index)` | `phase`，第一期恒为 `finished`、`level`、`input_seq`、`started_at`、`ended_at`、`stop_reason`、`error_code`、`recovered`、`model_id`、`thinking_enabled`、`thinking_effort`、`resources_snapshot_id`、`client_version`、`engine_version`、用量六列、`context_used`、`context_window`、`input_kind`、`input_client_type`、`input_machine_id`、`command_skill_id`、`attachments`、`steers`、`input_text`、`input_text_truncated`、`title`、`title_source`、文件改动三列、`compactions`、审批三列、`truncated`、`facts_version`、`received_at` |
| `session_turn_tools` | `(session_id, turn_index, ordinal)` | `category`、`name`、`resource_key`、`resource_origin`、`resource_version`、`target`、`calls`、`failed`、`duration_ms` |
| `session_skill_events` | `(session_id, turn_index, ordinal)` | `resource_key`、`name`、`origin`、`version`、`digest`、`trigger`、`ok`、`reason` |
| `session_resource_snapshots` | `(session_id, snapshot_id)` | `revision`、`state_version`、`first_seen_at`、`items jsonb` |
| `session_resource_snapshot_items` | `(session_id, snapshot_id, resource_key)` | `kind`、`enabled`、`available`、`status`、`reason`、`version`，由快照展开 |

索引：`session_turns (started_at)`、`(model_id, started_at)`、`(phase)`；`session_turn_tools (category, resource_key)`；`session_skill_events (resource_key, trigger)`；`session_resource_snapshot_items (resource_key, enabled)`；`sessions (owner_user_id, started_at)`、`(group_id, started_at)`、`(parent_session_id)`；`model_calls (session_id, started_at)`、`(user_id, started_at)`；`mcp_tool_calls (session_id)`、`(connector_id, started_at)`；`image_calls (session_id)`。`sessions.client_type` 允许 `unknown`；`image_calls` 增加 `session_id`。

设备表按[设备记录与字段职责](DEVICE-RUNTIME-DEFINITIONS.md#3-设备记录与字段职责) 创建 endpoints，主键为 owner/machine，接收字段见第 2.7 节；protocol_version 可选，Web 平台映射须在接口约定中明确。资料字段与执行授权有各自的写入权限，不能将当前后端的缺表状态当成只需加列。

### 3.4 轮次到会话列

只依赖 `phase='finished'` 的轮次，与会话 PUT 的到达顺序无关，第二期的 `started` 与 `running` 行不参与：

| 列 | 规则 |
| --- | --- |
| `turn_count`、`active_seconds` | `finished` 行的 `count(*)` 与 `sum(ended_at - started_at)` |
| `ended_at` | 最新 `finished` 轮次的 `ended_at`，含义是最后一轮何时结束；没有则 NULL |
| `last_active_at` | `finished` 轮次起止时间的最大值与建行初值中的较大者 |
| `failure_code`、`last_stop_reason` | 最新 `finished` 轮次：`complete`、`interrupted`、`unknown` 不写 `failure_code`，`error` 写 `error_code` 缺省 `error`，其余原样 |
| `resources_snapshot_id` | 最新 `finished` 轮次引用的快照，即「当前开启」 |

现有统计 SQL 里用 `ended_at IS NULL` 表示「运行中」的地方作废：第一期没有会话级运行状态，近期活跃由网关活动回答；「失败」仍是 `failure_code` 非空，中断不算失败。不写 `deleted_at`，因为现有统计与 `SessionOwned` 都过滤它。

### 3.5 开启与使用

| 指标 | 定义 |
| --- | --- |
| 当前开启会话数 | 最新 `finished` 轮次快照中该资源键 `enabled=true` 的会话数 |
| 窗口内曾开启会话数 | 窗口内至少一轮 `finished` 引用的快照中该资源键 `enabled=true` 的会话数，按会话去重；窗口前开启、离线期间的开关都随轮次到达 |
| 可用率 | 曾开启轮次中快照里 `available=true` 的比例；`reason` 给原因分布 |
| 使用会话数、使用率 | 窗口内 `session_turn_tools` 或 `skill_events` 出现该资源键的会话数；除以同窗口曾开启会话数 |
| 调用次数、失败率 | 技能按 `skill_events` 分用户、模型、工作流，只数 `ok=true`，解析失败单列；连接器与本机 MCP 按 `session_turn_tools` 的 `calls` 与 `failed` |
| 已授权未使用 | `resource_access_grants` 有授权但窗口内无使用 |

没有轮次的开启不进「曾开启」，因为没有轮次就没有使用。资源改名、删除、升级后历史按固定的资源键与版本聚合，展示用当前名并标注已删除。团队连接器的调用次数、成功率、时延以网关 `mcp_tool_calls` 为准，轮次里的聚合只补本机 MCP 和对账。专家用会话数、轮次数、完成率、花费。

### 3.6 统计接口

- `statistics/tasks` 改为轮次维度为主：轮次数、完成率即 `complete` 占已知结局的比例、耗时 P50 与 P95、失败原因、结局未知数、平均每会话轮次；会话维度保留会话数与 `active_seconds`，只数 `parent_session_id IS NULL AND placeholder = false AND purged_at IS NULL`；去掉会话级「运行中」。
- `statistics/realtime` 的活跃用户口径不变；「活跃任务」改名为「近期活跃任务」，定义是窗口内有 `model_calls`、`mcp_tool_calls` 或 `image_calls` 的顶层会话数，子会话经 `parent_session_id` 归并到顶层后去重，靠 `model_calls (session_id, started_at)` 索引。它会命中刚结束的任务，也可能漏掉长时间只跑本机工具或等待审批的任务，界面文案按此表述。`statistics/history` 无标题时按用户、分组、专家、模型筛选。
- 新增 `statistics/resources`，按 `kind` 与窗口返回 3.5 的指标、趋势、最近使用、已授权未使用。
- 新增 `statistics/clients`：平台、系统版本、语言用 `endpoints` 关联；客户端、引擎版本、渠道用轮次里的版本，回答「某版本实际执行的失败率」。
- 按用户与分组用 `sessions.group_id` 快照。会话列表与详情 `GET /api/admin/v1/sessions[/{id}]`，详情含元数据、每轮报告与其快照、工具聚合、技能事件、子会话、该会话的网关调用。
- 费用按顶层会话汇总模型、MCP、生图三类调用，子会话的调用经 `parent_session_id` 归到顶层会话；精确的 Token、积分、时延止于会话级，轮次级用量是引擎口径，见 2.3 节；技能给「用过它的会话总花费」并标注为相关性。

### 3.7 限速、指标、对账与清除

限速见第 0 节。指标：轮次入库延迟即 `received_at - ended_at` 的分布、`recovered` 与 `unknown` 数、占位存量与超时数、游标不一致与 `not_host` 与未知快照次数、拒收按原因码、每用户字节，不含内容。对账任务每天找出有网关调用没轮次的会话、有轮次没网关调用的轮、`clock_suspect` 会话。清除：`DELETE /api/admin/v1/sessions/{id}` 与按用户清除，删轮次与第二期数据，行保留墓碑标 `purged_at`，写审计；与保留期清除分开。

### 3.8 客户端改动

| 层 | 改动 |
| --- | --- |
| `packages/protocol/src/session-reporting.ts`（新增） | 会话、轮次报告、快照、`reporting.json` 的类型与校验；快照摘要、资源键映射、工具聚合与分类、技能事件归一、错误码白名单的纯函数及测试；`SyncStatus`；第 0 节常量 |
| `packages/protocol/src/device.ts`（新增） | 设备登记的类型与校验 |
| `packages/protocol/src/methods.ts` | `_monkeyai/sync/status`；`_monkeyai/sync/drain` |
| `packages/runtime/src/server/api.ts` | 错误响应解析白名单字段：`code`、`state_seq`、`acked_turn`、`current`、`staging`、`records_retention_before`、`retry_after`、`supported`；不把任意正文写进日志；补测试 |
| `packages/runtime/src/store/session-projector.ts` | 四条收尾路径生成报告，工具调用按类别与资源键聚合；技能事件只认本轮快照的本地全文 |
| `packages/runtime/src/store/reporting-store.ts`（新增） | `reporting.json` 与 `reporting-overflow.jsonl` 的读写：原子替换加 fsync，开启、收尾、确认、删除四个写入时机，队列上限与溢出，快照引用计数回收，恢复流程；不接触 `meta.json` 的检查点路径 |
| `packages/runtime/src/store/sessions.ts` | `deleteSession` 未同步完成时移入 trash；`meta.json` 与 `replay.jsonl` 不改 |
| `packages/runtime/src/server/session-sync.ts`（新增） | 同步循环：会话快照 PUT、报告队列上传；游标、批次、退避、告警、排空；从现有 settings 拉取里取 `session_reporting` 段，ETag 变化时热应用；只依赖 `AgentApi` |
| `packages/runtime/src/server/device-registration.ts`（新增） | 启动后、信息变化时、每 24 小时登记设备；404 后本次运行不再尝试；由 `index.ts` 在创建 `ConfigSync` 的位置一并创建 |
| `packages/runtime/src/server/session-manager.ts` | `session/new` 生成 id 并先 PUT 会话；四条开启路径写 `pending_turn`；引擎同步拒绝时回滚；引擎退出与子会话收尾产生报告；`sessionConfig()` 加会话参数，临时分层 Agent 用设计会话的头 |
| `packages/runtime/src/media/backend.ts`、`media-service.ts` | 生图请求带发起会话的头 |
| `packages/runtime/src/runtime.ts`、`server/client-registry.ts` | `initialize` 保存 `clientInfo` 与桥接来源；注册 sync 方法 |
| `packages/runtime/src/models.ts`、`sync/resource-library.ts`、`server/resource-flow.test.ts` | 模型与 MCP 配置带头；快照交给 `reporting-store` 计算摘要与资源键；`X-MonkeyAI-Resource-Version` 改名为 `X-MAI-Resource-Version`，测试同步 |
| `packages/runtime/src/engines/ohmyagent/engine.ts` | `turn/stopped` 保留 `subagent_usage` 与 `source` |
| `packages/runtime/src/index.ts`、`apps/desktop/src/main/runtime.ts`、`accounts.ts`、`prefs.ts` | 两阶段退出握手，`revokeDeviceKey()` 拆成排空与撤销，排空不设上限、可取消；设备级 `machine_id`；主进程收集设备信息经 `HostInit` 传 runtime，信息变化时重发设备段；移除账号前检查未同步数量 |
| `apps/web` | 账号设置不展示统计说明、同步状态或最近成功时间；运行时保留诊断接口 |

第一期不改 `ReplayRecord` 与 `REPLAY_VERSION`；同步模块只依赖 protocol，`scripts/check-layers.mjs` 会守。

生命周期：

| 时机 | 动作 |
| --- | --- |
| runtime 启动后、设备信息变化、每 24 小时 | 后台登记设备；设备登记独立于会话创建 |
| `session/new` | 由引擎生成 ID 并创建目录；runtime 保存上报快照，后台排队 PUT |
| 轮次开启，四条路 | 保存 `pending` 上下文与 `next_turn` 后再送引擎；明确的 busy 拒绝回滚本轮 |
| 收尾，四条路 | 保存终态、事件区间和 sealed 文件后清除 `pending`；后台生成报告，再组批 POST |
| 标题、来源、模型、专家、模式变化、删除 | 更新会话快照和 `state_seq`，后台按 §3.0 节流发送 PUT |
| 收养子代理会话 | 保存子会话快照和轮次上下文；父会话已登记后排队 PUT 子会话 |
| 退出登录 | 两阶段握手 |
| 移除账号并清除本机数据 | 有未同步内容时确认框显示数量 |

当前 Go 同步循环：每账号一个上传工作线程，同一时刻同步一个会话，流程见 §3.0。会话版本未确认时 PUT 完整快照；已生成报告超过确认游标时，按连续 `turn_index` 组批 POST 并携带资源快照。确认游标先落盘，再回收已确认报告。状态与报告位于 `runtime/reporting/<id>/`，不使用原始设计中的 `reporting.json`、trash 或溢出文件；实际目录见 [LOCAL-STORAGE.md](LOCAL-STORAGE.md#会话统计的提交与恢复)。超过告警阈值只告警，`_monkeyai/reporting/status` 返回积压和暂停原因。模型调用使用调用密钥，上报使用 OAuth token。

trash：`runtime.ts:1081` 的 `deleteSession` 在引擎收尾后检查 `reporting.json`，第一期完成条件是会话与报告都已确认；未完成的目录移到 `runtime/trash/<id>`，同步循环视为只读队列，追平后删除，列表不显示。

退出登录两阶段：主进程先发 `logout/prepare`，runtime 停止接收输入、暂停队列、等在途轮次结束或由用户取消、排空同步并经 `_monkeyai/sync/status` 报进度，界面可取消；然后主进程发 `logout`，runtime 撤销调用密钥并回 `logout/done`，这一步保留 5 秒上限，之后撤销 OAuth 凭证。取消后剩余内容留在 profile，下次登录续传。账号设置不展示会话统计说明或同步状态，后台上报继续按组织策略运行。

### 3.9 引擎，OhMyAgent 仓库

当前锁定 `ca72915`，其中 `26acb59` 已补齐辅助模型与 MCP 的调用归属；下表更新原始设计的引擎改动清单。

| 能力 | 当前实现 |
| --- | --- |
| 主模型与子代理归属 | 通过每次请求的 `ChatParams.SessionID` 和 `ParentSessionID` 设置头，无需按子会话复制 provider |
| 标题与工具小结归属 | 辅助模型请求也携带上述两个字段，归入发起会话 |
| MCP 归属 | `WithCallInfoAndParent` 传递调用方身份；HTTP 调用和通知读取上下文，设置当前会话及父会话头 |
| 技能统计 | 保持现有工具事件与资源快照推断；结构化加载事件不属于本期必需改动 |

会话 PUT、轮次 POST、持久化与重试由 MonkeyAI runtime 完成。引擎不持有统计上传队列。

### 3.10 服务端

| 优先级 | 需求 | 验收 |
| --- | --- | --- |
| P0 | 会话与轮次两个接口、设备登记接口、`settings.session_reporting` 段：`X-MAI-Machine-ID` 宿主校验与首次认领、轮次只追加、快照按摘要去重、多 `facts_version` 归一、资源键；登记到 `internal/session`、`internal/endpoint`、`internal/setting`、`app.go`、`router.go`，补 `api/agent.yaml` | 幂等语义与错误码按第 3 章 |
| P0 | 迁移：`sessions` 新增列与 `group_id` 快照、建行时 `last_active_at` 初值、五张轮次相关表与索引、按设备安装定义创建或复用 `endpoints`、`image_calls.session_id`、`model_calls (session_id, started_at)`、枚举放开 | 空库 up、down、up 通过；现有统计 SQL 仍可运行；设备表与远程登记共用 |
| P0 | 列归属与入库事务：2.6 节归属与时间语义、3.4 节只依赖 `finished` 的重算；全量重算命令 | 会话 PUT 与轮次以任意顺序到达结果一致；补传不改 `started_at` |
| P0 | 网关占位会话 `ON CONFLICT`、每用户上限、超时单列；读 `X-MAI-Parent-Session-ID` 并校验同一用户后写 `parent_session_id`；模型、MCP、生图三个网关优先读 `X-MAI-Session-ID`，`X-Session-ID` 作为旧名兼容；生图网关写 `image_calls.session_id` | 并发首批只建一行；先调用后登记最终归位并被宿主认领；他人 id 仍 403 |
| P0 | 口径：轮次维度、近期活跃任务按顶层会话去重、只数已登记顶层会话、`active_seconds`、按顶层会话汇总三类调用、按 `group_id` 快照、两个开启口径基于轮次快照与资源键 | 一个任务带 3 个子代理只算 1 个，费用等于 4 个会话之和；调组后历史不变；关闭技能后历史使用率不变；窗口前开启窗口内使用进分母 |
| P0 | 用户自建模型路径写 `model_calls.session_id`；`mcp_tool_calls.duration_ms` 填充 | 带头调用后 `session_id` 非空 |
| P0 | 轮次接收放开 `input.text`、`input.text_truncated`、`title`、`title_source`，`session_turns` 加四列；会话详情按轮展示输入正文与当时标题 | 带新字段的轮次 POST 返回 200；不带这些字段的旧客户端仍可入库 |
| P0 | 会话列表与详情、`statistics/resources`、`statistics/clients`、历史页无标题筛选 | 详情显示每轮报告与工具聚合；开启、使用、失败三组不相加 |
| P0 | 限速、指标、对账、管理员清除 | 超限 429；清除后墓碑保留、统计按已清除处理并有审计 |

### 3.11 管理端

任务统计页改为轮次维度并显示结局未知数；实时页「活跃任务」改为「近期活跃任务」并按顶层会话去重；历史页接详情并支持无标题筛选；新增资源统计页与客户端分布页；技能、工具、专家页面加「使用」页签，展示两个开启口径与解析失败数；轮次级用量标注为引擎口径。

### 3.12 验收

1. 正常网络下，新会话第一次发送前服务端已有 `sessions` 行；`model_calls`、`mcp_tool_calls`、`image_calls` 带会话 id；设计任务的分层 Agent 与生图费用记在设计会话；子代理调用记在子会话且占位时已挂父会话，按顶层会话汇总与父会话 `subagent_usage` 一致，引擎改动未合入时记在父会话，汇总相同。
2. 一轮结束后 10 秒内，详情能看到该轮用量、结局、工具聚合、技能事件、审批计数，看不到正文、命令、路径、原始错误文本；模型把路径当技能名调用失败后，报告里没有这个路径。
3. 任务统计页的轮次数、完成率、耗时分布与本机生成的报告一致；会话数只含已登记顶层会话；`active_seconds` 等于各轮时长之和。
| P0 | 轮次接收放开 `input.text`、`input.text_truncated`、`title`、`title_source`，`session_turns` 加四列；会话详情按轮展示输入正文与当时标题 | 带新字段的轮次 POST 返回 200；不带这些字段的旧客户端仍可入库 |
4. 技能的开启与使用分别正确，三种触发分开；昨天开启今天只使用的会话进今天的分母；离线期间开启、使用、关闭后恢复上传，使用率正确；资源改名删除后历史归属不变；服务端技能、本机技能、连接器、本机 MCP 的开启与使用按同一个资源键连接；团队连接器次数与 `mcp_tool_calls` 一致，本机 MCP 单列。
5. 同一配置从 preparing 变 ready、连接失败到恢复、引擎重启后，当前快照与本机一致，历史快照按内容去重。
6. 设备登记后，分布页按平台、版本、语言正确分组；升级后旧轮次仍按当时版本统计；调组后历史不变；设备登记 404 或 409 不影响会话与轮次上报。
7. 轮次执行途中崩溃，重启后该轮以 `recovered=true` 上报，模型、快照、输入来源与开启时一致；收尾与状态文件写入之间崩溃时，事件里已有 `turn/stopped` 的轮次补出完整报告，没有的记 `interrupted`，都不重复不缺失；引擎意外退出与子会话收尾都产生报告。
8. 快照已确认、下一轮复用同一快照、执行途中崩溃、此时目录已变化，恢复出的报告里技能与工具身份仍来自那份快照，不来自当前目录。
9. 四条开启路径各自正确：引擎同步拒绝的发送不产生轮次也不消耗序号；busy 重试不产生第二个 `pending_turn`；通知与定时触发的轮次、子会话的轮次都有报告；`acked_turn` 连续推进，不跳过丢失的轮次。
10. 断网期间的报告留在本机队列，恢复后补齐，`acked_turn` 与本机一致；确认后的报告出队；本地状态与服务端不一致时以服务端为准。
11. 单会话积压 5,000 条报告时，流式事件的落盘延迟、`meta.json` 每次写入的字节数、会话列表冷加载时间与无积压时相同；超出队列上限的报告进溢出文件并按序上传。
12. 会话 PUT 超时、后一次先成功、旧请求迟到，最终一致；同序号重试内容相同。
13. 轮次报告先于会话元数据变化到达或反之，`ended_at`、`turn_count`、`last_active_at` 都正确且满足数据库时间约束，之后无需后续流量；只有占位或只有会话 PUT 的行满足 `last_active_at >= started_at`。
14. 超过 24 小时的补传不改 `started_at`，不违反时间约束，不算当前活跃；时钟偏差只产生 `clock_suspect`。
15. 实时页的近期活跃任务等于窗口内有网关调用的顶层会话数，父子会话不重复计数。
16. 未同步完成时删除会话，服务端最终收齐；`client_deleted_at` 非空且统计不变。
17. 退出登录先停止输入并排空，可见可取消；取消后下次登录续传；主进程不在排空前撤销凭证。
18. 占位会话被首次会话 PUT 认领；第二个宿主的写入被 `not_host` 拒绝。
19. 设置段缺失或 `enabled=false` 时不发头、不同步，现有测试通过；`level` 从 `stats` 切到 `full` 不改变任何统计数值。
20. 服务端数据库无对话正文，关键字抽查。
21. 超限 429 后退避补齐；积压超阈值只告警不丢。

### 3.13 测试

protocol：会话、轮次报告、快照、`reporting.json`、设备的校验；`snapshot_id` 对字段顺序不敏感、对状态变化敏感；资源键映射覆盖服务端技能、本机技能、连接器服务器名、`mcp-tool` 项；工具聚合与分类；技能事件对用户、模型、工作流、找不到、歧义、路径伪装；错误码白名单；`command_skill_id` 对非技能斜杠词；设置段缺失、关闭、未知 `level`。存储：`pending_turn` 在送引擎前落盘且引擎拒绝时回滚；四条开启路径与四条收尾路径；steer 计入当前轮；模型与快照在开启时固定；收尾与写入之间崩溃的恢复；快照引用计数回收与第 8 条验收路径；队列上限与溢出文件的写入、读取、排空；`meta.json` 写入量在积压下不变。runtime：HTTP 替身贯通同步，覆盖登记失败后补登记、`stale_state_seq`、`unknown_resources_snapshot`、`cursor_mismatch`、`not_host`、413、422、429、崩溃续传、以服务端为准、trash、两阶段退出与取消、设备登记 404 与 409、告警阈值；`api.ts` 错误字段解析与不泄漏。桌面：`machine_id`、设备信息与 `HostInit`、两阶段退出、移除账号确认。界面：设置页与退出对话框。先跑相关测试再 `pnpm check`，不发起真实付费调用。

## 4. 第二期：审计层

### 4.1 开关与级别的作用范围

服务端把 `session_reporting.level` 置为 `full` 后：轮次接口增加 `started` 与 `running`；桌面投影记录原样上传，附件与内联图片随之上传。标题已在一期上报。记录与执行中的报告只给人看，不参与统计。

级别按轮锁定：轮次开启时把当时的级别写进 `pending_turn.level`，一轮之内不变，报告带 `level`，服务端据此知道哪些轮次有转录。内容捕获从第一个 `level=full` 的轮次开始：客户端在 `reporting.json` 里持久化 `capture_from_input_seq`，记录上传只覆盖 `from_seq >= capture_from_input_seq` 的记录，默认不追溯 `stats` 阶段的正文。`full` 切回 `stats` 后新轮次不再上传记录，再切回 `full` 从新的轮次开始，中间的空档在服务端表现为 `level=stats` 的轮次，管理端在转录里标注「此段未采集」。切换发生在一轮执行途中时，该轮按开启时锁定的级别处理。整会话回填正文不作为开关的隐含行为，需要时由管理员显式触发。

这一期改变了 `docs/ARCHITECTURE.md` 第 5 节「本地文件内容不出机器」的边界，先改架构文档再改代码，写明按部署开启。

### 4.2 记录：`POST /api/v1/sessions/{id}/records`

记录是 `replay.jsonl` 里的 `ReplayRecord` 原样，带 `replay_version`，不支持的版本返回 422。身份分三层：消息身份 `message.id`；传输游标 `record_seq`，即本地投影代次里的行号，只负责传输，查询参数 `after_record`；`from_seq/to_seq` 与 `message.at` 是来源事件区间与业务时间，`from_seq` 等于该轮的 `input_seq`，用来在转录旁显示该轮用量、来源、审批。

```json
{ "replay_version": 11, "generation": "…",
  "blobs": [ { "uri": "uploads/attachment-8f/a.png", "sha256": "…", "size": 48213, "mime": "image/png", "name": "a.png" } ],
  "records": [ { "record_seq": 118, "record": "…ReplayRecord 原样…" } ] }
```

大记录：任何超过 256 KiB 的字符串字段，含用户正文、助手正文、思考、工具输入与输出，外置为文件，原位置换成 `{ "$blob": "<sha256>", "length": n }`；外置后仍超 1 MiB 的拒绝并标 `record_too_large`。`file:` 绝对路径改写为工作区相对路径。

代次：`generation` 是 `replay_generation`。服务端每会话维护当前代次与至多一个暂存代次，各有游标，响应都返回。普通追加发当前代次。投影重建后：首批 `replace=true` 带新代次建暂存；按行号追加，期间新产生的记录也追加到暂存，因为本地只有这一份；追平本地当时行数 N 时发 `final: { "record_count": N, "skipped_before_retention": K }`，服务端校验已存行数加 K 等于 N 且行号连续后在一个事务里切换，旧代次异步清理，N 之后已到的保留；空投影允许 `record_count: 0`；`final` 重试幂等；24 小时未 `final` 的暂存回收，之后 410 `generation_expired`，客户端换新代次从头重传，这是要重传的 410，不是完成；切换前管理端读旧代次。

保留期与清除按业务时间，不按行号：投影重建会改变记录数与边界，同一行号在两个代次里不是同一段历史，子会话尤其如此。服务端为会话维护 `records_retention_before`，保留期清除删除 `message.at` 早于它的记录与只被它们引用的文件；上传时 `message.at` 早于它的记录返回 410 `records_purged_before` 与边界，客户端把这些记录计入 `skipped_before_retention`、把只被它们引用的附件标为完成，其余照常上传；边界之后的新记录照常接受，隔很久继续使用的会话仍能保存新内容。附件清单与 `session_blobs` 记引用记录的最早 `message.at`。管理员整会话清除设 `purged_at`，此后任何上传 410 `session_purged`，客户端停止并视为完成。恢复已清除正文需管理员显式操作。

`records` 按 `record_seq` 严格递增且大于对应代次已确认行号，`after_record` 不一致返回 409；`blobs` 只是映射，文件未到仍接受记录并显示占位，超限或不存在标 `missing`。响应 `200 { "current": { "generation", "acked_record_seq" }, "staging": null, "retention_before": "…", "accepted", "duplicates" }`。

已知限制：子会话没有自己的 `turn/stopped`，从原始事件重建后多轮可能合并成一段记录，`from_seq` 与轮次的对齐对子会话是尽力而为，管理端按 `message.at` 落到最近的轮次。

### 4.3 文件：`PUT /api/v1/sessions/{id}/blobs/{sha256}`

原始字节，`Content-Type`、`Content-Length` 必填，`X-Blob-Name` 百分号编码。`201 { "sha256", "size" }`，已存在 200；`HEAD` 探测。409 `sha256_mismatch` 重算重传一次再失败登记缺失；410 `session_purged` 停止；413 登记缺失。上传对象：`file` part 指向的 `.monkeyai/uploads/` 附件、被桌面内联渲染的图片，判定与 `AttachmentImage.tsx` 相同、外置的大字段。客户端在 `reporting.json` 里维护附件清单：uri、sha256、大小、引用记录的最早 `message.at`、状态 `pending`、`uploaded`、`missing`、`purged`；删除工作区前把 `pending` 复制到 trash。文件只从工作区读，不进 renderer。

### 4.4 轮次接口的执行中阶段

给 `POST /api/v1/sessions/{id}/turns` 增加两个阶段，`turn_index` 与 `finished` 同一个：

| 阶段 | 何时 | 内容 | 语义 |
| --- | --- | --- | --- |
| `started` | 输入送给引擎前，`pending_turn` 落盘后 | `pending_turn` 的内容 | 尽力发送，失败不重试；服务端建 `phase=started` 的轮次行并记心跳 |
| `running` | 运行中至少每 60 秒，有工具完成时最多每 5 秒 | `elapsed_ms`、`tool_calls`、`tool_calls_failed`、`current_tool`；加已完成的正文段 `message` 与已结束的工具调用 `tool_calls_detail`，输出截到 4,000 字符 | 尽力发送，不排队；服务端只写 `last_heartbeat_at`，每会话最多每 60 秒一次，内容留在内存经 SSE 推给正在看的管理员 |

三个阶段的状态机：

| 服务端已有 | 到达 | 处理 |
| --- | --- | --- |
| 无 | `started` | 建行 `phase=started` |
| 无 | `running` | 只写心跳，不建行 |
| 无 | `finished` | 建行 `phase=finished`，`started` 丢失不影响 |
| `started` | `started` 重复 | 忽略 |
| `started` | `running` | 写心跳 |
| `started` | `finished` | 同一行单向补齐为 `finished`，写入全部字段 |
| `finished` | 任何阶段 | 忽略，已确认的 `finished` 载荷不可变 |

统计、聚合、`acked_turn` 只认 `finished`：`turn_count`、`ended_at`、`last_active_at`、资源快照、开启与使用的全部口径按 3.4 与 3.5 节只读 `phase='finished'`，`started` 与 `running` 不推进 `acked_turn`，迟到的 `started` 或 `running` 不能把 `finished` 回退。执行中状态由单独的查询提供：最新轮次的 `phase`、`started_at`、`last_heartbeat_at`。开启 `full` 后统计数值必须与 `stats` 下相同，这是 3.12 第 19 条验收的内容。

在线与失联：最新轮次 `phase != finished` 且 `last_heartbeat_at` 在 3 分钟内为在线运行；超过 3 分钟为失联，只是展示状态，不写失败，runtime 重连后由 `finished` 和解。`sessions` 加 `last_heartbeat_at`，归轮次接口。

### 4.5 服务端

新增 `session_records (session_id, generation, record_seq, message_id, message_at, from_seq, to_seq, replay_version, record jsonb, bytes, received_at)`，主键 `(session_id, generation, record_seq)`，唯一 `(session_id, generation, message_id)`，索引 `(session_id, message_at)`；`sessions` 加 `records_generation`、`records_acked_record_seq`、`records_staging_generation`、`records_staging_acked_record_seq`、`records_staging_started_at`、`replay_version`、`records_retention_before`、`records_purged_at`、`last_heartbeat_at`；`session_blobs (session_id, sha256, uri, name, mime, size, object_key, created_at, first_message_at)`。管理端接口：`GET /api/admin/v1/sessions/{id}/records?after_record=&limit=` 返回当前代次记录并附文件地址与对应轮次；`GET …/blobs/{sha256}`；`GET …/live` 的 SSE。读取全部写 `audits`。保留期任务按 `records_retention_before` 清除。静态加密与数据驻留沿用部署策略。

### 4.6 各方

客户端：`session-reporting.ts` 增加记录批次、代次、文件映射、附件清单、执行中阶段的类型与大字段外置、路径改写；`session-sync.ts` 第二条车道按 `record_seq` 与 `replay_generation` 顺读 `replay.jsonl`，只上传 `from_seq >= capture_from_input_seq` 的记录，代次变化走替换协议，按 `retention_before` 跳过并计数，批次前处理附件清单，`generation_expired` 换代次重传，`records_purged_before` 与 `session_purged` 按完成处理，`started` 与 `running` 直发；`reporting-store.ts` 加记录游标、暂存代次、`capture_from_input_seq`、附件清单；`session-manager.ts` 的 `running` 节流与内容，审批与取消标注来源；`api.ts` 白名单加 `current`、`staging`、`retention_before`；`apps/web` 说明改为「本组织会保存你的会话记录，保留期由管理员设置」。删除会话的完成条件扩展为会话、报告、记录已确认或被策略清除、附件清单无 `pending`。引擎无新增改动。

服务端：P0 记录接口含双代次、按业务时间的保留边界、`skipped_before_retention` 的 `final` 校验、三种 410、`blobs` 映射、文件接口与 `HEAD`，验收覆盖普通对话、含 steer 的轮次、批次切在同轮之间、替换期间旧代次可读、提交响应丢失后重试幂等、保留期清除后重建重传能通过 `final`、保留期后新轮次仍能保存；P0 轮次接口的 `started` 与 `running` 状态机、心跳列、SSE、失联口径，验收 `running` 每会话每 60 秒最多一次数据库写且统计数值不随阶段行变化；P0 两张表与对象存储；P0 读取接口附轮次、文件下载、读取审计；P1 保留期按业务时间清除与暂存代次回收；P1 限速扩展到记录、文件与 `running`。管理端：转录页签、文件预览、实时过程、在线与失联、转录旁的轮次用量与来源、「此段未采集」、「用户已在本机删除」与「部分记录已清除」标记。

### 4.7 安全与隐私

上传内容等于桌面能展示的内容，不上传未引用的工作区文件、草稿、本机 MCP 的 headers 与 env、密钥。建议上传前做已知格式的密钥擦除，云厂商访问密钥、`sk-` 与 `ghp_` 前缀、`Authorization: Bearer` 值、PEM 私钥块、JWT，替换为 `[REDACTED:<类型>]` 并记次数，是待定项。只有管理员能读他人会话；服务端日志不记内容。「必须上传、服务端不删、内容全量、管理员可读」是很强的监控语义，合规上需要告知员工、限定谁能读、审计每次读取，不由工程侧默认拍板。

### 4.8 验收

开启后新一轮结束 10 秒内转录与桌面一致并显示该轮用量与来源，含 steer 的轮次每条消息都在；开启前的轮次不上传正文且管理端标注「此段未采集」，`full` 切回 `stats` 再切回后空档同样标注，执行中切换的轮次按开启时的级别处理；附件与内联图片一致，超限显示原因，超过 256 KiB 的正文外置后仍能完整查看；长任务每 5 秒内看到新完成的工具调用与输出预览，停止心跳 3 分钟显示失联而不是失败，恢复后和解；`started` 丢失、重复、迟到、`finished` 先到四种顺序下统计数值不变且行最终为 `finished`；保留期清除后统计不变，边界前重传得到 410 并计入跳过，重建重传能通过 `final`，之后新轮次仍保存；子会话重建后记录数变化不影响 `final` 通过与保留边界；`level` 来回切换统计不变；每次读取留审计；本机删除后服务端仍在并显示标记，附件未传完时删除仍能补齐，被策略清除的会话不卡 trash，`generation_expired` 后重传而不是视为完成；投影重建整份重传，中断恢复不留半份，提交响应丢失重试幂等，替换期间的新轮次切换后仍在；`running` 只写心跳时间。

### 4.9 测试

protocol：大字段外置、路径改写、`blobs` 映射、附件清单状态机、`level` 与 `capture_from_input_seq` 的边界。runtime：第二条车道的游标、暂存代次与切换、`generation_expired` 重来、`retention_before` 跳过计数、`HEAD` 与 `PUT`、缺失与超限、三种 410 处理、带内容的 `running` 节流、删除时附件随 trash 复制、两条车道互不阻塞、告警阈值、子会话重建后的重传。界面：设置页说明切换。

## 5. 兼容、容量与文档

服务端没有 `session_reporting` 段时一切照旧。第一期不改 `ReplayRecord` 与 `REPLAY_VERSION`；轮次报告有自己的 `facts_version`，服务端接受多个版本并归一，客户端升级后只用新版本追加。第二期原样上传投影记录，服务端不从记录推导统计，投影演进只需管理端渲染跟进。功能启用前的会话不上报。文档：`docs/ARCHITECTURE.md` 第 5 节「设备上报」改为 `PUT /api/v1/endpoints/{machine_id}`，「上报」改为会话与轮次并标注第二期，第 12 节同步；`docs/LOCAL-STORAGE.md` 增加 `reporting.json` 与 `reporting-overflow.jsonl`、`runtime/trash/`、设备级 `prefs.json.machine_id`；`docs/RELIABILITY.md` 第 7 节健康树可复用设备 id；`docs/LOCAL-STORAGE.md` 与 `docs/RESOURCE-CONFIG.md` 里的 `X-MonkeyAI-Resource-Version` 改为 `X-MAI-Resource-Version`。

容量。本机测量：58 个会话的 `events.jsonl` 合计 107 MB，`replay.jsonl` 含完整工具输出合计 2.0 MB，单个大会话分别为 14.94 MB 与 0.29 MB。第一期按 1000 人、每人每日 5 会话、每会话 10 轮计，每天 5 万轮；工具聚合后每轮报告约 0.5 到 2 KB，加技能事件、jsonb 与索引按 3 倍膨胀：

| 规模 | 每日新增 | 一年 |
| --- | --- | --- |
| 200 人 | 15 到 60 MB | 5 到 22 GB |
| 1000 人 | 75 到 300 MB | 27 到 110 GB |

需要保留策略：工具聚合与技能事件默认保留 13 个月，轮次表保留更久，一年后按月汇总表替代明细；按 `started_at` 月份分区。第二期按每会话 35 KB 记录估算，200 人 90 天约 3.2 GB，1000 人约 16 GB；jsonb 可行，量更大时记录本体移到对象存储，协议不变。

## 6. 评审意见的落点

| 编号 | 落点 |
| --- | --- |
| R01 | 4.2：`message_id`、`record_seq`、来源区间分离；4.8 验收含 steer 与批次切在同轮之间 |
| R02 | 3.1：会话完整快照、同序号重试内容相同；运行状态不再由客户端维护 |
| R03 | 3.2.4：`error_code` 白名单、`command_skill_id`、两期同一份报告 |
| R04 | 轮次只追加不替换；记录代次协议在 4.2；保留期 410 |
| R05 | 2.6：业务时间与收到时间分开、不钳制、`clock_suspect` |
| R06 | 3.2.2 与 3.2.3：资源身份与版本在开启时固定；快照身份与开启口径见 N02、N03 |
| R07 | 第一期近期活跃改用网关活动；心跳与失联口径随 `running` 在 4.4；四条收尾路径在 3.2.2 |
| R08 | 3.8：告警阈值、两阶段退出；4.3 附件清单与完成条件 |
| R09 | 3.8：`api.ts` 解析白名单错误字段 |
| R10 | 2.4：`X-MAI-Machine-ID` 与占位会话的首次认领 |
| R11 | 2.3：调用入口清单；`image_calls.session_id` |
| N01 | 3.2.1 与 3.2.2：`pending_turn` 与 `next_turn_index` 先落盘；报告与 `pending_turn` 在同一次原子写里更替；崩溃恢复与 `recovered`；旧会话不补轮次 |
| N02 | 3.2.3：`snapshot_id` 为内容摘要，随报告携带 |
| N03 | 3.5：「曾开启」按轮次引用的快照统计 |
| N04 | 3.4：会话列只由 `finished` 轮次推导，没有会话级运行状态，任意顺序收敛 |
| N05 | 3.2：只追加、多版本归一、以服务端为准、`unknown` 单列 |
| N06 | 3.2.4：技能名只来自本轮快照精确匹配，工具聚合不带未解析的名字 |
| N07 | 第 0 节与 3.8：预算改为告警阈值，不丢弃 |
| N08 | 4.2：按业务时间清除旧内容，之后照常接受，三种 410 |
| Q01 | 3.2.1：快照全文在被 `pending_turn` 或未确认报告引用期间保留，确认不触发删除；3.12 第 8 条验收 |
| Q02 | 3.2.1：上报状态移出 `meta.json`，`reporting.json` 只在轮次边界与确认时写，队列上限与溢出文件；第 0 节性能边界；3.12 第 11 条验收 |
| Q03 | 4.4：三阶段状态机，统计与 `acked_turn` 只认 `finished`，单向补齐，迟到忽略；3.4 明确只读 `finished` |
| Q04 | 4.2：保留边界改为业务时间，`final` 把被清除部分计入已处理，子会话重建的限制写明；4.5 列名与索引 |
| Q05 | 4.1：级别按轮锁定、`capture_from_input_seq`、不追溯、空档标注、执行中切换的处理 |
| 小项 | 2.3 与 3.6：近期活跃任务的定义与按顶层会话去重，网关只到会话级的下钻边界；2.6：`last_active_at` 初值；3.2.3：统一资源键；3.2.1 与 3.2.2：`acked_turn` 连续、计数器只加一次、四条开启路径；4.6：`reporting` 命名、`api.ts` 白名单、`generation_expired` 要重传 |

## 7. 依据

MonkeyCode：`backend/api/agent.yaml`；`internal/session/doc.go`；`internal/setting/agent.go`；`internal/billing/transaction.go`、`query.sql`；`internal/proxy/proxy.go`、`usage.go`；`internal/imageproxy/`；`internal/mcp/gateway.go`；`internal/model/query.sql`；`internal/stats/query.sql`；`internal/endpoint/`；`internal/resource/storage.go`；`internal/audit/middleware.go`；`migrations/000001_initial_create_schema.up.sql`；`design/statistics.md`、`admin-data-model.md`、`endpoint-bridge-design.md`、`billing-implementation-plan.md`。MonkeyAI：`packages/protocol/src/sessions.ts`、`runtime-resources.ts`、`methods.ts`；`packages/runtime/src/server/session-manager.ts`、`session-resources.ts`、`approvals.ts`、`engine-events.ts`、`api.ts`、`billing-client.ts`、`client-registry.ts`；`store/session-projector.ts`、`sessions.ts`、`jsonl.ts`；`sync/resource-library.ts`、`resource-library.test.ts`、`resources.ts`；`media/backend.ts`、`media-service.ts`；`models.ts`；`engines/ohmyagent/engine.ts`、`errors.ts`、`tool-display.ts`；`index.ts`、`runtime.ts`；`apps/desktop/src/main/runtime.ts`、`accounts.ts`、`prefs.ts`、`index.ts`；`docs/ARCHITECTURE.md`、`LOCAL-STORAGE.md`、`SESSION-STORAGE-AUDIT.md`、`CREDITS-INTEGRATION-PLAN.md`、`SESSION-REPORTING-REVIEW.md`。OhMyAgent：`cmd/ohmyagent/root.go`；`internal/transport/protocol.go`、`stdio.go`；`internal/agent/loop.go`；`internal/config/config.go`；`internal/provider/provider.go`、`headers.go`；`internal/resources/manager.go`；`internal/tools/skill_tool.go`、`skill_search.go`、`workflow_tool.go`、`subagent.go`；`internal/skills/message.go`、`skill.go`、`workflow.go`；`internal/mcp/status.go`、`transport.go`。
