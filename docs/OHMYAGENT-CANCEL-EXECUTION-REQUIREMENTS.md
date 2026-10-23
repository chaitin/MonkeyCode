# OhMyAgent 按执行轮次取消的交付要求

状态：上游已合入，当前锁定引擎已通过接入回归。执行设备安装包与双机 UI 仍需验收。核对日期：2026-10-23。

OhMyAgent 提供 `cancelExecution` 能力：为每次执行生成独立的 `execution_id`，允许宿主指定这个标识取消对应执行，并报告该执行是否真正结束。这样，用户在远端点击停止后，即使请求延迟到达，也不会误停同一会话的下一轮任务。

本文面向 OhMyAgent 实现者和 MonkeyAI 集成者。引擎负责执行身份、原子取消及执行收尾；MonkeyAI runtime 负责远端授权、操作记录、准备阶段取消和界面状态投影。

## 当前交付状态

OhMyAgent 在 2026-10-21 的 `433396692f3a8db2cea8390dadc9d1764a2b311d` 合入按执行轮次取消。MonkeyAI 当前锁定的 `0508ae4b48e18c3f59b1a677d81920b2e34c803e` 已包含该提交，无需再应用历史补丁。工作区引擎二进制报告 `0508ae4b48e1`，并通过下述真实引擎回归。

按发布标签核对，MonkeyAI `26.1022.6` 首次包含该能力，锁定引擎为 `924eae059ba4`；`26.1022.5` 及之前尚未包含。`26.1022.7` 锁定本次实测的 `0508ae4b48e1`。实际执行任务的远程电脑需要更新到包含该能力的版本并完全退出重启。

| 环节 | 当前状态 | 验证或剩余要求 |
| --- | --- | --- |
| 引擎执行标识 | 已声明能力，发送确认及轮次通知携带 `execution_id` | 上游执行核心与 stdio 竞态回归通过 |
| 引擎条件取消 | 原子匹配目标执行，返回 `matched` / `stopped` | 真实引擎的模型等待和 HTTP MCP 等待取消通过 |
| 引擎交互收尾 | 条件取消沿用审批、提问撤回链路 | 上游前台等待回归通过，双机 UI 仍需验收 |
| Desktop / runtime 接入 | 既有标识投影、准备取消、执行取消和持久回执已接通 | 新增真实引擎远程 ACP 回归，验证通知、HTTP 快照、重连停止、旧轮次隔离和回执恢复 |
| 产品交付 | 子模块与本机开发二进制已包含该扩展 | 更新实际执行设备的安装包并重启，完成双机 UI 验收 |

此前 `missing_execution_id` 与旧引擎缺少执行标识相符：本地普通取消无需标识，远程取消必须绑定观察到的轮次。源码与开发二进制支持这项能力，不代表远端已运行新引擎；仅更新控制端界面无法补齐执行端能力。若更新执行设备后仍报错，应检查该设备运行日志中的引擎版本，以及发送确认、状态通知和 HTTP 历史中的执行标识。

## 执行标识

一次执行指一次 AgentLoop 运行，从取得执行权到循环退出，包含其中的多次模型请求和工具调用。

- 引擎为每次新执行生成标准小写 UUID，`execution_id` 在该执行期间保持不变；同一会话下一轮、恢复后重新启动的执行以及自主触发的执行都使用新值。
- 标识独立于 `session_id`、因果 `event_id` 和工具调用 ID。合并多个通知、没有因果事件时也必须生成它。
- 标识必须在宿主能够观察到该执行之前确定。发送确认、开始通知和结束通知使用同一值；结束时使用捕获的旧值，不能重新读取正在运行的下一轮。
- 同一执行内追加 `session/steer` 指令、等待 permission/question、等待模型或工具时不更换标识。
- 覆盖用户发送、自主通知、定时任务等所有能够在该会话启动 AgentLoop 的入口。独立子代理的执行标识属于它自己的会话。

### 能力声明

在 `system/ready.params.capabilities` 中追加 `cancelExecution`，保留其他能力。以下为节选：

```json
{
  "jsonrpc": "2.0",
  "method": "system/ready",
  "params": { "capabilities": ["cancelExecution"] }
}
```

只有执行标识、条件取消和收尾语义均实现后才能声明此能力。MonkeyAI 根据这个声明启用执行标识投影并调用条件取消。

### 用户发送确认

`session/sendMessage` 成功接受一次新执行时，响应增加 `execution_id`：

```json
{
  "jsonrpc": "2.0",
  "id": 31,
  "result": {
    "status": "ok",
    "execution_id": "8f2bb0b1-2d8b-44a7-a471-44d98edbec38"
  }
}
```

宿主以这条响应把消息准备尝试关联到真正接受它的执行。不能用随后碰巧收到的另一条 `turn/started` 代替发送确认。请求在接受前被拒绝时返回 RPC 错误；已接受后即使立即取消或启动失败，也必须使用已确定的执行标识完成确认和终态收尾，不能成功返回空标识。

### 自主执行开始

现有 `turn/started` 通知增加 `execution_id`，并在该执行的业务事件之前发出：

```json
{
  "jsonrpc": "2.0",
  "method": "turn/started",
  "params": {
    "session_id": "session-a",
    "source": "notification",
    "execution_id": "8f2bb0b1-2d8b-44a7-a471-44d98edbec38"
  }
}
```

保留原有 `source`、`event_id`、`cron_id` 等含义。用户发送仍通过发送响应确认执行；无需为了本能力给用户发送额外制造自主执行通知。

## 条件取消接口

引擎 stdio JSON-RPC 方法仍为 `cancel`，新增可选参数 `expected_execution_id`：

```json
{
  "jsonrpc": "2.0",
  "id": 32,
  "method": "cancel",
  "params": {
    "session_id": "session-a",
    "expected_execution_id": "8f2bb0b1-2d8b-44a7-a471-44d98edbec38"
  }
}
```

带目标的正常响应必须包含以下字段：

```json
{
  "jsonrpc": "2.0",
  "id": 32,
  "result": {
    "status": "ok",
    "execution_id": "8f2bb0b1-2d8b-44a7-a471-44d98edbec38",
    "matched": true,
    "stopped": true
  }
}
```

| 字段 | 必须满足的语义 |
| --- | --- |
| `execution_id` | 原样回显请求中的目标标识，包括未匹配时；不能改成当前其他执行的标识 |
| `matched` | 布尔值；是否在原子检查时匹配到指定会话的活动执行 |
| `stopped` | 布尔值；此次匹配的执行是否已实际结束，不能仅因为已调用 cancel 函数就返回 true |

| 状态 | `matched` | `stopped` | 行为 |
| --- | --- | --- | --- |
| 目标匹配且已退出 | true | true | 返回完成结果，会话保留供后续使用 |
| 目标匹配但仍在收尾 | true | false | 取消已发出；最终结束由对应 `turn/stopped` 确认 |
| 会话不存在、没有活动执行或当前执行不同 | false | false | 不调用任何取消函数，不改变当前会话或其他执行 |

未匹配不表示目标仍在运行，也不要求引擎保存所有历史取消回执。同一目标重复取消时，如果它仍在收尾则只作用于它；它已结束时可以返回未匹配。跨连接的同一操作去重由 runtime 的 `operationId` 负责。

### 原子匹配

检查目标、捕获该执行的取消函数及完成信号、触发取消，必须与下一轮取得执行权互斥。不能先在锁外检查 `execution_id`，稍后再调用可被下一轮替换的会话级 `cancel`。

以下时序必须安全：用户看到执行 A 并点击停止；A 自然结束；B 开始；停止 A 的请求才到达。引擎应返回 `matched:false, stopped:false`，B 的模型、工具、配置准备和交互请求均不受影响。

匹配后等待结束时可以释放锁，但必须等待已捕获的目标执行完成信号。定时轮次与用户输入占位交叠时，输入占位关闭不能被当作实际轮次结束。旧执行取消成功后，即使下一轮开始，返回值仍只描述原目标。

### 参数错误和兼容

- 完全省略 `expected_execution_id` 时保留已有普通取消行为，供既有本地调用使用。
- 显式传空字符串、null 或非字符串的目标，返回 JSON-RPC `-32602`；错误发生前不得产生取消副作用。
- `expectedExecutionId` 等拼错字段必须报错，不能被静默忽略后变成无条件取消。
- 未声明 `cancelExecution` 的引擎不得用于远端条件取消。宿主不能降级成无目标 `cancel`，否则延迟请求可能误停新执行。

## 停止通知和等待收尾

引擎进程仍能通信时，每个已接受的执行最终发送一次对应的 `turn/stopped`，包括正常完成、取消、启动后失败和可恢复异常。引擎进程崩溃或被强杀时由 runtime 的断开处理收尾，不能承诺取得取消成功回执。通知新增 `execution_id`，保留既有用量、上下文和错误字段。取消生效时使用既有 `stop_reason: "interrupted"`：

```json
{
  "jsonrpc": "2.0",
  "method": "turn/stopped",
  "params": {
    "session_id": "session-a",
    "source": "user",
    "execution_id": "8f2bb0b1-2d8b-44a7-a471-44d98edbec38",
    "stop_reason": "interrupted"
  }
}
```

保持发送接受响应先于该执行终态的顺序；上一轮终态应按现有会话发送顺序交付，避免被下一轮开始事件越过。通知与取消 RPC 响应可能先后交错，二者必须指向同一执行。不能为了回复取消请求额外伪造会话级终态，也不能把整会话的空闲状态当作目标执行的完成状态。

取消必须传播到该执行的模型请求、前台工具和交互等待，释放对应的等待者。对于 HTTP MCP 调用，终止该调用的请求 context，使能力进程收到取消；不能通过关闭共享能力进程影响其他调用。

### permission 和 question

等待审批或提问时取消，必须继续发送已有的 `permission/cancelled` 或 `question/cancelled`。例如：

```json
{
  "jsonrpc": "2.0",
  "method": "question/cancelled",
  "params": {
    "session_id": "session-a",
    "request_id": "request-a",
    "reason": "cancelled"
  }
}
```

这两类撤回通知的现有字段已经足够，新增能力无需改变它们的形状。引擎清理该请求的等待通道；runtime 据此撤回所有观察端的提示、持久化交互取消状态并清理请求索引。已撤回请求的迟到 `permission/respond` 或 `question/respond` 必须被拒绝，不恢复工具执行，也不新增记住授权。

风格选择等 MCP 工具等待通过调用的取消信号结束；对应界面卡片的保留策略由客户端和能力进程负责。

### 超时和范围

取消 RPC 必须有界返回。Desktop 配套检查已将 runtime 的轮次取消改为独立 `cancelTimeout`（10 秒），为锁定引擎默认 5 秒的 `cancelWait` 留出排队和回执传输余量；本地普通取消与远端条件取消均使用该预算，调用方 context 仍可提前结束等待。候选引擎如调整内部等待时间，需同步核对宿主预算，不能依赖两个相同的截止时间稳定取得回执。等待到期仍未结束时返回 `matched:true, stopped:false`，随后由 `turn/stopped` 完成收尾。

停止范围是目标轮次及其仍在等待的调用。后台命令和独立子代理保留各自生命周期，使用已有 `task/cancel`、`subagent/cancel` 等入口。外部生成服务已受理的任务、已完成的文件写入和不可中断的本机计算不能靠取消 RPC 回滚；也不能把终止轮次描述为这些外部副作用已被撤销。

## 与 MonkeyAI runtime 的衔接

| 边界 | 标识和职责 |
| --- | --- |
| 客户端到 runtime | `session/cancel` 携带 `_meta.operationId`，以及 `_meta.executionId` 或 `_meta.preparationId` 二选一 |
| runtime 消息准备 | 尚未提交时按 preparationId 中止本次准备；已提交时只跟随该次 `session/sendMessage` 确认中的 execution_id |
| runtime 到引擎 | `cancel` 携带 `session_id` 和 `expected_execution_id` |
| 引擎到 runtime | 通过发送确认及自主执行通知提供 execution_id；取消响应提供 matched/stopped；终态通知结束对应轮次 |
| runtime 到界面 | 将执行标识投影为 `executionId`，保存操作及交互结果，广播状态和撤回通知 |

引擎不需要理解 `operationId`、`preparationId`、远端设备票据或中转连接。客户端点击时已捕获目标标识，重连和等待期间不能替换为新执行标识。缺少标识时 runtime 不猜测目标。

Desktop 对直接返回和断线后查询到的取消回执使用同一校验：会话与目标种类、标识必须匹配，`matched`、`stopped` 必须是布尔值，拒绝 `matched:false, stopped:true`。引擎适配层也检查这两个标志与回显的 execution_id。异常回执保留为待确认操作，只查询原 operationId，不重发取消；`matched:true, stopped:false` 保留“仍在收尾”的结果，会话终态继续由通知确认。

本契约处理已接受执行的停止，以及消息准备到执行的衔接；`session/new` 创建操作本身的撤销不在该引擎接口范围内。

## 验收要求

以下是交付必须通过的用例，其中部分需要新增引擎测试或双机联调：

| 场景 | 必须验证的结果 |
| --- | --- |
| 连续两轮与重启后新执行 | 标识有效且不复用；各轮确认与终态一致；steer 不改变当前执行标识 |
| 用户发送、自主通知、cron | 每个入口都有独立执行标识；合并通知或 event_id 为空不影响生成 |
| 等待模型与 HTTP MCP 工具 | 当前标识取消后，下游请求 context 结束；会话可继续下一轮 |
| 等待 permission/question | 两类提示均撤回，等待通道和索引释放；迟到允许或回答不生效 |
| 风格选择等工具等待 | 已等待、首次读取期间和调用前取消均能结束等待，后续调用不受影响 |
| A 结束后 B 已开始 | 迟到的取消 A 返回未匹配，B 继续；覆盖检查与调用取消函数之间的竞争 |
| 两个控制端重复取消 | 同一 operationId 不重复执行；不同请求仍只作用于同一目标，不能误停下一轮 |
| 准备与发送确认竞争 | 提交前可停止准备；提交后只关联本次确认；无确认时不猜测当前执行 |
| 收尾超过内部等待预算 | 及时返回 matched=true、stopped=false；最终通知只出现一次且身份正确 |
| cron 与输入占位交叠 | 等待真实执行完成，不因输入占位提前关闭而返回 stopped=true |
| 错误输入和旧引擎 | 空目标、错类型、拼错字段无取消副作用；缺能力时明确拒绝降级 |
| 多会话和独立任务 | 取消 A 不影响会话 B、其他能力调用、后台命令或独立子代理 |
| 执行早期失败 | 已接受后立即取消、启动失败或异常路径仍有一致标识和唯一终态 |
| 实际远端设备 | 从另一台电脑停止运行中及等待交互的任务，确认回执、弹窗清理及下一轮继续 |

已有真实引擎集成入口位于 [cancel_execution_integration_test.go](../apps/runtime/internal/engine/cancel_execution_integration_test.go)。从 MonkeyAI 仓库根目录指定候选二进制运行：

```sh
MONKEYAI_TEST_CANCEL_ENGINE=/absolute/path/to/ohmyagent \
  go -C apps/runtime test -race ./internal/engine \
  -run '^TestConditionalCancelWithRealEngine$' -count=1 -v
```

该测试覆盖连续两轮的模型等待和 HTTP MCP 等待，验证旧标识不取消下一轮。未提供环境变量时测试会跳过；只有指定实际候选二进制的结果才属于引擎交付证据。

远程接入回归位于 [cancel_execution_integration_test.go](../apps/runtime/internal/app/cancel_execution_integration_test.go)：

```sh
MONKEYAI_TEST_CANCEL_ENGINE=/absolute/path/to/ohmyagent \
  go -C apps/runtime test -race ./internal/app \
  -run '^TestRemoteCancelWithRealEngine$' -count=1 -v
```

该测试使用真实引擎、签名访问租约、远程 ACP 路由和 HTTP 历史入口。客户端从通知取得执行标识，重连后从历史恢复同一标识，再停止真实的本地模型 HTTP 请求。两轮执行验证旧标识隔离、重复操作去重和停止回执恢复。模型服务位于回环地址；测试不连接正式中转，不替代 Mac/Win 双机 UI 验收。

2026-10-23 已执行上述两项真实引擎回归；同时通过上游 `internal/agent` 的 `TestExecution*`、`internal/transport` 的 `TestConditionalCancel*` 竞态测试，以及客户端取消目标、操作恢复和状态详情共 51 项测试。共用测试夹具改为复用 App 引擎启动入口，避免每次输入重启引擎；调整后 `internal/app` 全包 `-race` 与 `vet` 通过。当前接入无需修改生产取消协议。

runtime 已有准备和持久取消回归，可分别运行：

```sh
go -C apps/runtime test -race ./internal/app \
  -run '^(TestPersistentCancelBindsExecutionAndDoesNotRepeat|TestCancelPreparationFollowsConfirmedSubmissionAndKeepsNextExecution)$' -count=1
go -C apps/runtime test -race ./internal/session \
  -run '^TestCancelPreparationStopsOnlyTheObservedAttempt$' -count=1
```

这组 runtime 测试使用引擎替身，不能替代候选引擎测试或真实远端验收。

## 交付顺序和代码入口

1. 已完成：上游实现、协议文档和执行核心 / stdio 竞态回归。
2. 已完成：更新子模块，核对当前二进制的模型 / MCP 取消及 runtime 远程接入。
3. 待现场验收：按标准构建生成安装包，更新实际执行任务的远端电脑并重启。
4. 待现场验收：从另一台电脑验证运行中及等待交互时停止、弹窗撤回和下一轮继续。仅更新控制端界面无法为远端引擎补上这项能力。

| 入口 | 用途 |
| --- | --- |
| [引擎 transport 协议](../vendor/ohmyagent/internal/transport/protocol.go) | 请求、响应及轮次通知字段 |
| [引擎 stdio 分发](../vendor/ohmyagent/internal/transport/stdio.go) | 能力声明、各执行入口、取消与交互收尾 |
| [runtime 引擎适配](../apps/runtime/internal/engine/cancel_execution.go) | 能力检查、条件取消调用和回执校验 |
| [执行标识投影](../apps/runtime/internal/session/engine_events.go) | 从发送确认及开始通知取得 execution_id |
| [执行取消](../apps/runtime/internal/session/cancel_execution.go)与[准备取消](../apps/runtime/internal/session/cancel_preparation.go) | 目标校验、取消屏障及准备到执行的关联 |
| [远端取消操作](../apps/runtime/internal/app/cancel_operations.go) | 持久操作及 ACP 参数边界 |
| [客户端取消](../apps/web/src/services/acp/operations.ts) | 远端操作恢复和缺少目标时的拒绝 |

[历史设计与验证记录](research/CANCEL-EXECUTION-2026-10-13.md)及[2026-10-14 补丁](research/CANCEL-EXECUTION-2026-10-14.patch)保留用于追溯。补丁基于 `38d940ae4095321be221574800cff32766898a0e`，不要向当前已包含上游实现的锁定版本重复应用。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
