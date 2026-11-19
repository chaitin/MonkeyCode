# MonkeyCode relay 控制通道断线修复

2026-11-19 核对的旧版服务端为 `1992e87a7a63`。MonkeyCode 本地分支 `fix/relay-control-heartbeat` 基于 `fca31afb`，审查后提交为 `a8f2e13e5a69`。使用隔离 PostgreSQL、真实 relay 和诊断版 runtime 联测。两次分别暂停 runtime 读取控制通道 30 秒和 40 秒。恢复后，原 ACP 连接均能列出会话，队列读取均返回 200，路由代次保持为 1。生产部署待完成。

**目标是在控制通道可恢复的短暂停顿期间保住原连接。** relay 每 15 秒探测一次。上次确认设备可达后，连续 45 秒没有收到有效 Pong，才按失联回收该设备路由。控制连接明确关闭、控制事件流终止或设备授权撤销时，仍立即结束对应路由。[远程运行时协议](REMOTE-RUNTIME-BACKEND.md)

## 独立升级兼容性

2026-11-19 用四种版本组合分别验证了桌面托管和独立设备授权两种模式，共八组。旧 runtime 取发布标签 `v26.1119.1`（`209e7395`），修复版取 `2bcaa23d`。旧 relay 取修复前的提交 `fca31afb`，修复版取 `a8f2e13e`。两端沿用 tunnel v1、ACP v1 和 runtime API v1。本次心跳修复沿用现有设备证明、票据和数据库结构。

| runtime | relay | 上线后空闲 65 秒 | 随后暂停控制通道读取 30 秒再恢复 |
| --- | --- | --- | --- |
| 旧版 | 旧版 | 原连接可用 | runtime 自动重新上线，路由代次从 1 变为 2 |
| 旧版 | 修复版 | 原连接可用 | runtime 自动重新上线，路由代次从 1 变为 2 |
| 修复版 | 旧版 | 原连接可用 | runtime 自动重新上线，路由代次从 1 变为 2 |
| 修复版 | 修复版 | 原连接可用 | 原 ACP 连接和票据继续可用，路由代次保持为 1 |

每组使用对应提交的 runtime 远程服务、relay 和隔离 PostgreSQL。测试预置设备授权与一个已有会话，通过真实 WebSocket 握手、签名票据、ACP `session/list` 和 HTTP 队列读取核对目标设备及会话。空闲前后均使用原连接。故障注入只暂停 runtime 读取控制 WebSocket，数据通道照常工作。发生重连的六组均使用新票据重新打开 ACP，读回同一会话，队列返回 200。测试没有运行模型任务，也没有覆盖部署时进程重启的在途请求。

新版 runtime 仍响应旧 relay 主动发出的 Ping，也能读取旧 relay 的控制心跳。旧 runtime 保留自己的 yamux 主动探测。任一端仍为旧版时，一次探测应答超时就可能关闭原连接。可以先部署 relay，再逐台替换 runtime。两端都更新后，才在上述 30 秒停顿中保住原连接。

表中旧 relay 已支持独立设备授权。更早的服务端如果缺少 `runtime_relay` 或 `device_grant` 能力，独立 runtime 无法发布设备。

## 故障怎样传到桌面

桌面和执行端 runtime 分别连接 relay。runtime 的控制通道承载 ACP 会话和授权通知，数据通道承载队列、历史等 HTTP 读取。一次控制探测触发 `closeRoute` 后，relay 会同时回收该代次（`lease_epoch`）的两条通道和观察连接。桌面正在读取的请求可能随之出现 `Failed to fetch`。[路由回收实现](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/service.go#L274-L318)

旧版代码在控制通道就绪后约第 15 秒发送首个 Ping。若 Ping 已写出，但 10 秒内未收到 Pong，`probe` 会立即调用 `closeRoute`。因此约第 25 秒就可能断线。另有 `monitor` 每 5 秒检查一次 45 秒失联窗口，先退出的探测绕过了这个窗口。[Ping 失败分支](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/lease.go#L350-L370) · [失联回收分支](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/lease.go#L470-L495) · [yamux 配置](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/service.go#L382-L391)

现场日志显示，15:22:22 隧道关闭，15:22:55 同一 runtime 进程重新上线。隔离测试中由 relay 主动断连，runtime 也只观察到 `eof` 或 `unexpected_eof`。这份现场记录能确认隧道重建，触发此次关闭的具体分支还需同一时间的 relay 日志。

## 服务端改动

以下路径相对于 `MonkeyCode/monkeyai/backend`。

| 位置 | 分支实现 |
| --- | --- |
| `internal/relay/lease.go` 的 `probe`、`monitor` | 控制就绪时初始化 `r.seen`，随后仅由当前路由的有效 Pong 更新。每 15 秒发起探测，最多允许两个 Ping 等待应答。首次 Ping 在第 15 秒发出，即使它漏回应答，第 30 秒仍可发出第二次探测。写入或应答超时保留原时间戳。探测和监控都在同一把锁下检查代次与 45 秒期限，网络读写和关流在锁外执行。 |
| `internal/relay/service.go` 的 `muxConfig`，以及 `bridge.go` 创建 yamux 的位置 | 根据已校验的 `channel_kind` 选择配置。仅将控制通道的 `ConnectionWriteTimeout` 调为 30 秒（45 − 15），`StreamOpenTimeout` 调为 45 秒。前者也是 yamux 等待 Pong 的时限。后者到期会关闭整个 yamux 会话，有待确认的新流时，原来的 10 秒仍会提前切断控制连接。保留服务端显式 Ping，数据通道沿用现有配置。 |
| `internal/relay/service.go` 的 `current`、`directory.go` 的在线判断、`bridge.go` 的进程冲突判断 | 三处与 `monitor` 共用同一个 45 秒常量。到期后即停止把设备作为在线路由返回。按现有监控周期回收资源。旧路由迟到的 Pong 或关闭操作只作用于旧代次。 |

保留控制事件流 `GET /_control/events` 每 15 秒发送一次心跳、每次写出最多等待 5 秒的约束。事件写入或刷新失败并导致流结束时，relay 应立即回收该代次，避免漏发撤销。单个桌面断开只清理其观察连接。仅数据通道断开时，保留控制通道，允许同代次重新附着数据。签名租约、设备授权复核和握手协议沿用现有实现。[控制事件流](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/lease.go#L410-L461) · [数据重新附着](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/bridge.go#L232-L264)

## 现场需要哪条日志

执行端以控制事件流判活。收到有效事件后，45 秒期限重新计时。执行端仍回应 relay 的探测。数据通道独立保活和重连。若首次附着数据通道期间控制流已结束，执行端会中止握手并保留关闭原因。

分支保留 `relay.probe.failed` 表示单次探测失败。`closeRoute` 首次把该路由标记为关闭时记录 `relay.route.closed`。同一代次只记一次，后续清理产生的 EOF 不覆盖已记录的原因。

| 字段 | 用途 |
| --- | --- |
| `machine_id`、`boot_id`、`lease_epoch`、`channel_kind` | 关联设备、runtime 进程和连接代次。单个桌面的代理请求另按 `connection_id` 查。 |
| `reason` | `heartbeat_timeout` 表示 45 秒失联，`control_transport_closed` 表示传输已关闭，发起方未知。`event_stream_write_failed` 表示控制事件写出失败，`device_revoked` 或 `grant_revoked` 表示撤销，`epoch_replaced` 表示新代次接管。 |
| `last_seen_age_ms` | 记录从当前代次上次确认可达到决定关闭的毫秒数，用于核对 45 秒窗口。 |

排障时先按设备和时间找到 `relay.bridge.proved`，取出 `boot_id` 和 `lease_epoch`，再查该代次的关闭原因。若原因是探测到期，可确定 relay 执行了失联回收。桌面具体哪次读取受影响，用桌面和 runtime 的 `[session-read]` 按 `requestId` 配对。全程只需标识、时间和原因码。[两端日志对照方法](REMOTE-RUNTIME-TESTING.md#桌面出现-failed-to-fetch)

## 验收

| 场景 | 通过条件 |
| --- | --- |
| **短暂停顿** | 用真实 relay 和诊断版 runtime 建立 ACP 会话。以最后一次成功 Pong 为第 0 秒，暂缓后续 Pong，保持事件流可写，第 30 秒放行。这会跨过旧实现约第 25 秒的断线点。原 ACP 连接仍能 `session/list`，同一设备的队列读取成功，`lease_epoch` 不变。另验证新控制流的 ACK 延迟超过 10 秒后在窗口内恢复，原会话仍可用。 |
| **漏回一次 Pong** | 使用生产 yamux 配置，只让对端漏回第一个 Pong。原路由应在 45 秒内收到后续应答，并在首个探测超时后继续续期。串行探测曾在第 45 秒误关整条路由。 |
| **持续失联** | 允许 relay 写出 Ping，持续不返回 Pong。45 秒窗口内保留原路由，到期后目录与代理均判离线。随后回收该代次两条通道，日志只出现一次失联关闭。 |
| **明确关闭或撤销** | 主动关闭控制 WebSocket、结束事件流、让事件消费者持续阻塞至写超时，以及撤销设备授权。分别验证相应路径及时回收原代次。只撤销一个桌面的访问时，另一台桌面仍可查询会话。 |
| **故障隔离与竞争** | 仅关闭数据通道，原 ACP 仍可用，数据在同代次重建并能读取队列。用同一 `boot_id` 重连并取得新代次，再触发旧代次的迟到 Pong 和清理，验证新连接仍可访问。 |

旧版 `TestControlBlackholeClosesRoute` 把 Pong 等待压为 100 毫秒，并要求 20 秒内关闭。在旧基线复跑，该例耗时 15.10 秒并通过。修复分支同时断言窗口内保留和到期回收，另测监控循环独立回收过期路由。迟到 Pong 和迟到开流 ACK 的回归使用生产控制通道配置。[旧版黑洞测试](https://github.com/chaitin/MonkeyCode/blob/1992e87a7a6344cdcac58dc2b0426136046f5b40/monkeyai/backend/internal/relay/control_test.go#L63-L86)

在 `monkeyai/backend` 目录执行。测试账号需能在独立 PostgreSQL 测试库创建 schema。检查上述集成用例都实际运行。

```sh
export MONKEYAI_TEST_DATABASE_URL="${MONKEYAI_TEST_DATABASE_URL:?请先设置独立 PostgreSQL 测试库连接串}"
go test -race -count=1 -v ./internal/relay
```

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
