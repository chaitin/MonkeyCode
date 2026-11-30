# App 运行日志

设置 → 诊断和反馈 → 反馈问题提供「APP 运行数据」；日志实时写入应用数据目录下的
私有文件夹，不自动上传，用户主动点击才打包成 ZIP 并通过系统分享框导出。
保留策略与崩溃日志一致：最多 20 个日志文件，超出自动删除最旧的。

契约：事件名、字段与脱敏规则以本文为准；新增事件先改本文，再改代码。

## 1. 设计边界

三条判定原则，用来避免两种极端（全量采集会爆量泄敏，只采崩溃则在断链时一无所知）：

1. 用户可感知的失败必须记：新建没反应、任务进不去、消息发不出、一直「正在重连」。
2. 静默降级必须记：`.catch(() => undefined)` 的地方，例如读队列失败、状态回查失败、
   增量加载退回整页、模型目录同步失败。
3. 状态迁移记一次：连接阶段、前后台、重连与放弃重连。不记心跳、不记流式片段。

明确不做：屏幕录制、会话回放、原始 logcat / tombstone、内存 dump、请求与响应正文、
掉帧指标（另有独立指标通道，见后续工作）。

## 2. 记录格式

一行一条 NDJSON（UTF-8，`\n` 分隔）。原因是写入方崩溃时最后一行可能被截断，
按行解析只丢那一行；换成一个大 JSON 数组会整份不可读。

```json
{"ts":1763001234567,"event":"task.create.fail","level":"error","launch_id":"l-8f3a2c","app_session_id":"s-19","scope":"sessions","platform":"ios","os_version":"18.2","app_version":"26.1112.1","build":"2026111201","channel":"appstore","machine_id":"3f7c1a9b","server":"monkey.example.com","request_id":"r-77b2","stage":"connect","code":"device_offline","status":409,"ms":812,"model":"claude-sonnet","mode":"default","cwd_kind":"custom"}
```

### 公共字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `ts` | 是 | 毫秒时间戳，JS 侧用 `Date.now()` |
| `event` | 是 | 点分事件名，见第 4 节 |
| `level` | 是 | `info` / `warn` / `error` |
| `launch_id` | 是 | 原生在进程启动时生成，本次进程唯一 |
| `app_session_id` | JS 事件必填 | 一次前台驻留；切后台再回前台换新 |
| `scope` | 是 | 与 `createLogger` 的 scope 一致，如 `acp`、`sessions` |
| `platform` | 是 | `ios` / `android` / `harmonyos` |
| `os_version` | 是 | 系统版本 |
| `app_version` | 是 | 与 `src/build.ts` 同源 |
| `build` | 否 | 原生 build 号 |
| `channel` | 否 | `appstore` / `playstore` / `appgallery` |
| `machine_id` | 否 | 执行设备标识，**只取前 8 位** |
| `server` | 否 | 只留 `host[:port]` |
| `task_id` | 否 | 代码里的 `sessionId`（改名避免与 app 会话混淆） |
| `turn_id` | 否 | 一轮对话 |
| `request_id` | 否 | 本端生成，用于串起同一请求 |
| `method` | 否 | ACP 方法名或接口名 |
| `code` | 否 | 错误码，取自错误对象的 `code` / 服务端 `error.code` |
| `ms` | 否 | 耗时 |
| `attempt` | 否 | 第几次重试 / 重连 |
| `phase` | 否 | `idle` / `connecting` / `ready` / `reconnecting` / `failed` |
| `transport` | 否 | `local` / `relay` |

事件私有字段在各表列出。字段名统一 snake_case（与协议层一致），避免同一个含义
在不同事件里换名字。

## 3. 事件归属

- **原生负责**：`app.start`、`app.exit.summary`、`sys.memory.pressure`、
  `sys.network.change`、`sys.thermal`、`app.crash`。
- **JS 负责**：其余全部，含 `app.foreground` / `app.background`。

不重复记同一个事实。原生事件不带 `app_session_id`，与 JS 事件靠
`launch_id` + `ts` 对齐。

## 4. 事件清单

### 4.1 进程与系统

| 事件 | 产出方 | 字段 | 级别 |
|---|---|---|---|
| `app.start` | 原生 | `cold`、`last_exit`(`first_run`/`clean`/`crash`/`anr`/`killed`/`unknown`)、`pre_version`、`process_start_ms` | info |
| `app.exit.summary` | 原生 | `reason`、`importance`、`timestamp`、`pre_launch_id` | 异常时 warn |
| `app.foreground` | JS | `app_session_id`、`prev_state` | info |
| `app.background` | JS | `app_session_id`、`dwell_ms` | info |
| `app.crash` | 原生 | `kind`、`fatal`、`foreground`、`release_type`、`process_life_time`、`exception_name`、`frames_count`、`occurred_at` | error |
| `sys.memory.pressure` | 原生 | `level`、`level_name`、`avail_mb` | warn |
| `sys.network.change` | 原生 | `type`(`wifi`/`cellular`/`ethernet`/`none`)、`metered`、`vpn` | info |
| `sys.thermal` | 原生 | `state`(`nominal`/`fair`/`serious`/`critical`)、`low_power` | info |

`last_exit` 的判定不依赖 `onTerminate` / `applicationWillTerminate`（真实退出时基本不执行）：
启动时写「正在运行」标记，下次启动发现上次没收尾，再结合 Android `ApplicationExitInfo` /
iOS MetricKit 归类。判定不出来就是 `unknown`，不猜。

### 4.2 启动分段

| 事件 | 字段 | 级别 |
|---|---|---|
| `boot.stage` | `stage`(`prefs`/`auth`/`route`/`devices`/`prefetch`)、`ms`、`ok`、`code` | info |
| `boot.first_frame` | `cold`、`first_frame_ms` | info |
| `boot.bundle.load` | `source`(`embedded`/`ota`)、`ms` | info |

### 4.3 登录与配对

| 事件 | 字段 | 级别 |
|---|---|---|
| `auth.start` | `server`、`mode`(`embedded`/`browser`/`pairing`) | info |
| `auth.stage` | `stage`(`brand_probe`/`authorize`/`callback`/`exchange`/`me`/`keychain`)、`ms`、`code` | 失败 warn |
| `auth.ok` | `ms`、`user_id`、`mode`(`server`/`pairing`) | info |
| `auth.fail` | `stage`、`code`、`ms` | error |
| `auth.abandon` | `stage`、`elapsed_ms` | info |
| `auth.deep_link` | `kind`(`oauth`/`pair`/`unknown`)、`present` | info |
| `auth.restore.result` | `ok`、`background`、`code` | warn |
| `auth.refresh.result` | `ok`、`ms`、`rt_prefix`、`next_rt_prefix`、`rotated`、`code`、`status`、`msg` | 失败 warn |
| `auth.session.expired` | `stage`、`code`(`invalid_grant`)、`kept_account` | warn |
| `auth.refresh.persist.failed` | `attempt`、`code`、`msg` | error |

不记 `code` / `state` / `code_verifier`；授权 URL 只记 host 与阶段。

`auth.refresh.result` 是「登录态丢失」的第一现场：`code=invalid_grant` 才会清凭据，
网络错误与 5xx 必须保留凭据。`auth.session.expired` 里的 `kept_account` 表示
是否保留了账号索引条目（现在的行为是保留，列表里显示「已退出」）。

`rt_prefix` / `next_rt_prefix` 是 refresh token 的**原文前 8 位**（base64url）。
服务端只存 sha256，所以摘要对不上任何线上数据；记原文前缀才能配合
「时间点 + 用户」在服务端定位是哪一版令牌。8 位只截断不脱敏，剩余 56 字节
仍是密码学强度，够用且能与服务端日志/工单精确对齐。
`rotated` 表示服务端这次是否换了新 token。同一份 `rt_prefix` 出现两次、第二次失败，
基本就是「轮换了但没存住」导致的**重放**，服务端会因此撤销整个授权族。

### 4.4 通用请求

| 事件 | 字段 | 级别 |
|---|---|---|
| `req.http.result` | `http_method`、`label`、`path`(模板)、`status`、`code`、`ms`、`bytes`、`quiet` | 失败 warn/error |
| `req.acp.result` | `method`、`code`、`ms`、`phase` | 见 5 节 |

`req.acp.result` 放在 `AcpClient.call()` / `settle()` 的统一出口，一处覆盖
`session/new`、`session/load`、`session/prompt`、队列与取消等全部 RPC。

### 4.5 任务创建

| 事件 | 字段 | 级别 |
|---|---|---|
| `task.create.start` | `trigger`、`cwd_kind`、`model`、`mode`、`project_id`、`has_attachments`、`attachment_count` | info |
| `task.create.stage` | `stage`(`sync_models`)、`code`、`ms` | info |
| `task.create.ok` | `task_id`、`ms`、`operation_id` | info |
| `task.create.fail` | `stage`(`connect`/`sync_models`/`request`/`validate`/`upload`)、`code`、`status`、`ms` | error |
| `task.create.skip` | `reason`(`no_runtime`/`creating_busy`/`no_machine`/`unavailable`) | info |

`stage` 决定用户该做什么：`connect` 去看设备与网络，`validate` 是协议响应缺字段，
`request` 是服务端拒绝。`operation_id` 是 `session/new` 的幂等键，重试失败时
用它判断服务端是否已经建过会话。

### 4.6 任务流连接

| 事件 | 字段 | 级别 |
|---|---|---|
| `link.ticket.result` | `code`、`status`、`ms`、`cached`、`renew`、`version`、`remaining_ms`、`fatal` | warn / 致命 error |
| `link.ws.open` | `transport`、`ms`、`protocol_ok`、`protocol_reported` | info |
| `link.ws.close` | `close_code`、`was_open`、`clean`、`uptime_ms` | warn |
| `link.ws.error` | `code`、`phase`、`was_open` | warn |
| `link.initialize.result` | `ms`、`ok`、`capabilities_count`、`code` | info / error |
| `link.phase.change` | `from`、`to`、`reason`、`failures` | info |
| `link.retry.scheduled` | `failures`、`delay_ms`、`reason` | info |
| `link.giveup` | `code`、`failures`、`reason`(`not_retryable`/`max_failures`)；握手被拒时另带 `status` | error |
| `link.parse.error` | `bytes`、`phase` | warn |
| `link.handshake.rejected` | `status`、`code`、`origin_port_suspected`、`host`、`platform`、`ms` | error |
| `link.fault.toast` | `code`、`status` | warn |

纪律：只记迁移不记心跳（`syncPhase` 每秒轮询，只在阶段或原因变化时落一条）；
`socket_closed_1006` 必须落盘（它是「没有 close 帧就断了」的唯一证据）；
重连期间的 `acp_not_connected` / `acp_connection_closed` 降为 info。

### 4.7 任务流内请求

| 事件 | 字段 | 级别 |
|---|---|---|
| `turn.start` | `task_id`、`turn_id`、`has_attachments`、`queued`、`status_before` | info |
| `turn.end` | `task_id`、`turn_id`、`stop_reason`、`ms`、`input_tokens`、`output_tokens`、`total_tokens` | info |
| `turn.fail` | `task_id`、`turn_id`、`stage`(`prompt`/`queue_add`)、`code`、`status`、`ms` | error |
| `queue.op.result` | `task_id`、`action`(`add`/`remove`/`move`/`send_now`/`get`)、`code`、`ms`、`queued_count` | warn（`invalid_queue_item` 降 info） |
| `cancel.result` | `task_id`、`code`、`has_execution_id`、`has_preparation_id` | warn |
| `interaction.result` | `task_id`、`kind`(`permission`/`question`)、`code`、`fallback_cancelled` | warn（兜底取消 error） |
| `stream.notify.error` | `method`、`code` | warn |

### 4.8 任务打开与读取

| 事件 | 字段 | 级别 |
|---|---|---|
| `task.list.result` | `count`、`code`、`ms`、`silent`、`from_cache` | info / warn |
| `task.open.result` | `task_id`、`code`、`from_cache`、`ms` | error |
| `task.history.result` | `task_id`、`code`、`mode`(`incremental`/`full`)、`count`、`ms` | warn |
| `task.history.more` | `task_id`、`code`、`count`、`ms` | warn |
| `task.state.refresh` | `task_id`、`code` | info |
| `task.queue.refresh` | `task_id`、`code` | info |
| `task.activity.read` | `task_id`、`field`(`workspace`/`resources`/`state`)、`code` | 可选（info） |

### 4.9 设备、缓存、文件、凭据、更新

| 事件 | 字段 | 级别 |
|---|---|---|
| `device.list.result` | `count`、`code`、`ms`、`silent` | info / warn |
| `device.register.result` | `client_type`、`status`、`code`、`attempt` | warn |
| `cache.write.fail` | `key_kind`、`code` | warn |
| `cache.read.fail` | `kind`(`archive`/`credential`)、`reason`(`corrupt`/`missing`) | warn |
| `accounts.index.read.fail` | `name`、`msg`、`code`（读索引抛错，已降级成空列表） | warn |
| `accounts.index.parse.fail` | `reason`(`invalid_json`/`not_array`/`invalid_entry`)、`bytes`、`dropped`、`drop_reason`(`not_object`/`missing_field`/`invalid_field`)、`drop_field`、`msg` | warn |
| `accounts.index.write.degraded` | `op`(`remember`/`clear`)、`reason`(`read_failed`) | warn |
| `accounts.index.rebuild.result` | `ok`、`found`、`skipped`、`name`、`msg` | 成功 info，失败 warn |
| `upload.result` | `count`、`bytes_bucket`、`ms`、`code` | warn |
| `file.pick.result` | `source`、`kind`、`bytes_bucket`、`code` | 失败 warn |
| `keychain.op.result` | `op`(`get`/`set`/`delete`/`probe`)、`code`、`platform` | 失败 warn |
| `update.check.result` | `ok`、`latest`、`current`、`code`、`ms` | warn |
| `update.download.result` | `ok`、`bytes_bucket`、`ms`、`code` | warn |
| `update.install.result` | `ok`、`code` | error |
| `log.truncated` | `reason`(`size_limit`)、`bytes` | warn |

账号索引（`monkeyai.auth.accounts`）里存着姓名和邮箱，所以这三类事件
**只记条数、字段名和失败原因，不记任何字段值**：`drop_field` 是
`lastUsedAt` 这类键名，`bytes` 是原始 JSON 的长度。`read.fail` 与
`write.degraded` 成对出现说明「读失败被当成空表写回」，是索引被抹掉的最快线索。
索引为空时会按 `com.monkeyai.control.session.*` 扫一遍密钥库重建：
`found` 是恢复出的账号数，`skipped` 是解不出来或 service 哈希对不上的残留条数。

## 5. 级别与采样

| 情况 | 级别 |
|---|---|
| 服务端业务拒绝（`device_offline`、`invalid_workspace`、`invalid_queue_item`） | warn |
| 超时、帧超限、`invalid_response`、`acp_protocol_error` | error |
| 不可重试失败、达重连上限放弃 | error |
| 重连期间的 `acp_not_connected` / `acp_connection_closed` | info |
| 静默降级成功兜底（增量失败改整页、缓存恢复） | info |
| 新建 / 发消息 / 取消最终失败 | error |
| 崩溃、ANR、异常退出 | error |

采样只作用于低价值 info：`boot.stage`、`task.state.refresh`、`task.queue.refresh`、
`task.activity.read`、`device.list.result`（成功时）。按 `launch_id + 序号 + 事件名`
做确定性哈希，保留 20%。`warn` / `error`、生命周期、创建、轮次、连接迁移一律不采样 ——
采样后时间线会断，排障时反而更贵。

## 6. 落盘、保留与读取

- 目录：应用数据目录下的 `app-logs/`（Android `filesDir/app-logs`，
  iOS `Application Support/AppLogs`，鸿蒙 `filesDir/app-logs`）；
  iOS 设置 `NSURLIsExcludedFromBackupKey`，Android 已 `allowBackup=false`，
  鸿蒙目录在应用沙箱内。
- 文件粒度：**一次进程启动一个文件**，命名 `app-<13 位毫秒>-<launch_id 前 8 位>.log`。
  文件名以毫秒时间开头，按字典序降序即时间降序，与崩溃归档一致。
- 实时写入：JS 侧按 500ms 或 40 条批量过 bridge，`warn`/`error` 与切后台时立即 flush；
  原生侧同步 append。进程在任意时刻被杀死，已 flush 的内容都在盘上。
- 保留：最多 20 个文件，启动时与每次新建都清理最旧的；超出即删。
- 单文件上限：2 MB。达到上限后写一条 `log.truncated` 收尾并停止写本文件，
  避免一次异常刷屏把磁盘写满（新启动会是新文件）。
- 读取：设置页「APP 运行数据」按时间倒序列出全部日志文件（大小、时间）；
  点击把该文件打包成 ZIP（内含 `app.log`），通过系统分享框导出。
- 三端导出差异：Android 用 `FileProvider` + `ACTION_SEND`，iOS 用
  `UIActivityViewController`，鸿蒙用 `zlib.compressFile` + `DocumentViewPicker.save()`
  （用户选择保存位置）。鸿蒙的 ShareKit 不在项目可核对的文档内，因此暂不调用
  `systemShare`，避免猜签名；保存后可从文件管理继续分享。
- 崩溃 ZIP 不重复附带运行日志：两者在同一目录，用户可分别分享。
- 任何写入失败都不得影响业务调用，也不要重试刷屏。

## 7. 脱敏红线

以下内容一律不落盘：

- `session/prompt` 的正文、附件名、`uploadId`。
- 完整 URL：只留 `host[:port]` 与路径模板（UUID、数字段替换为 `{id}`）。
- 响应正文：只留状态码、错误码与字节数。
- OAuth 的 `code` / `state` / `code_verifier`、票据 `ticket` / `connection_id`、
  `Authorization` 头。
- `cwd` / `path` / 文件名：只记 `cwd_kind`（`default`/`custom`/`directory`）与大小分桶。
- 原始 logcat、tombstone、内存 dump、屏幕内容。

实现上由 `src/log/redact.ts` 统一处理：键名命中
`token|secret|password|authorization|cookie|credential|ticket|code_verifier|private_key`
的字段直接丢弃；字符串里的容器路径与查询串会被替换成占位符。

### 7.1 错误字段（刻意记全）

非预期报错的排查价值集中在错误对象本身，因此 **错误消息与调用栈要记录**，
只是限制长度：

| 字段 | 内容 | 上限 |
|---|---|---|
| `name` | 错误类名，如 `ApiError` / `TypeError` | 200 |
| `msg` | `error.message` 原文（去路径、去查询串） | 600 |
| `code` | 错误码；没有时为数字或省略 | 200 |
| `status` | HTTP 状态码 | — |
| `at` | 首个堆栈帧 | 200 |
| `frames` | 最多 8 帧调用栈，` | ` 连接 | 600 |
| `data` | JSON-RPC `error.data` 归一后的 JSON | 600 |
| `reason` | 从 `data.reason` 提出的枚举值 | 200 |
| `cause_name` / `cause_msg` / `cause_code` | 错误链第一层 | 200 / 600 / 200 |
| `cause2_*` | 错误链第二层，同上 | 同上 |

普通字符串仍是 200 字符；上表里 `msg` / `frames` / `data` / `cause_msg`
按 600 字符截断。

### 7.2 仍然不记录

- 消息正文、附件名、`uploadId`、票据与 token（键名过滤 + 调用点不传）。
- 完整 URL 与响应正文（只记 host、路径模板、状态码、字节数）。
- 键名命中敏感正则的任意字段，包括嵌套在 `data` 里的。

## 8. 验收

1. 设备离线建任务：`link.ticket.result code=device_offline` +
   `task.create.fail stage=connect`。
2. 服务端 5xx 建连：`link.initialize.result` 失败 + `link.retry.scheduled` +
   `link.giveup`。
3. 票据版本不递增：`link.ticket.result code=ticket_version_stale`。
4. `session/new` 缺 `sessionId`：`task.create.fail stage=validate`。
5. 对话中断线重连：`link.ws.close close_code=1006` + `link.phase.change` +
   重连后 `task.open.result`。
6. 帧超限发送：`req.acp.result code=remote_request_too_large`。
7. 强杀进程后重启：`app.start last_exit=unknown|killed`（哨兵生效）。
8. Keychain 不可用：`keychain.op.result op=set code=-34018` + `auth.fail stage=keychain`。
9. 连续启动 22 次：目录里只剩最近 20 个日志文件，且每个都能单独解压。
10. 运行中直接杀进程再重启：上次日志的最后一行仍在，不需要正常退出。
11. 鸿蒙触发一次 JsError 或 NativeCrash，重启后日志里出现 `app.crash`，
    且 `crash-logs/` 下有对应的系统故障文件留档。

每个场景都必须能只看日志回答「哪一步、什么码、多久、能不能重试」；
只能靠界面显示推断的场景视为字段不足。

## 9. 平台边界

- 鸿蒙：`MonkeyAppLogs` 走 RNOH TurboModule（ArkTS 实现 + C++ 胶水 + 两侧注册）。
  写入方只有 RN worker 一个：TurboModule 跑在 worker 的 ArkTS 上下文，与 UIAbility
  主线程不是同一个 VM，模块单例不共享；因此主线程不初始化日志，只在 `onDestroy`
  删除哨兵文件（文件系统是两者唯一的共享介质）。
  崩溃订阅按官方 HiAppEvent 文档（`dfx/hiappevent-watcher-crash-events-arkts.md`）
  用 `addWatcher` + `onReceive` 订阅 `domain.OS` 的 `APP_CRASH`，覆盖
  NativeCrash 与 JsError；事件在下次启动投递，因此写在新的日志文件里。
  系统故障日志（`external_log`）复制到 `crash-logs/`（最多 5 份）后删除原文件，
  避免占满系统 5 MB 配额。退出归类只有 `first_run` / `unknown`
  ——鸿蒙没有 Android `ApplicationExitInfo` 的等价接口，判不出来不猜；
  正常收尾会删掉哨兵，因此 `unknown` 表示上次没有走完 `onDestroy`。
- Android：`ApplicationExitInfo` 需要 Android 11+，系统只保留有限条；OOM 与用户
  从最近任务划掉通常没有进程内日志。`onTrimMemory`、`ConnectivityManager`、
  `PowerManager` 提供内存、网络与温控信号。
- iOS：`applicationWillTerminate` 在用户划掉或崩溃时不保证调用；MetricKit 延迟送达、
  调试器下不保证、不是所有 OOM 都有诊断。不用自行安装 POSIX 信号处理器。
- 符号化：需要对应构建的 JS source map、Android R8 mapping、iOS dSYM；日志本身不含
  符号，导出后按版本匹配。

## 10. 不实现 / 后续

- 掉帧与帧率指标（`perf.*`、指标 sink、三端帧源）：单独设计，避免与事件日志混流。
- 远端上传、第三方 SDK：先做本地落盘与用户主动导出。
- iOS 后台任务到期：应用当前不使用 `beginBackgroundTask`，无该事件。
