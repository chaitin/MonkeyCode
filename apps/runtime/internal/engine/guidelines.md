# apps/runtime/internal/engine/

- `skill_preparation.go`：协商按需准备；按会话和请求 ID 返回真实命令名或准备错误。

`CreateSessionParams.ToolUseSummaries` 仅通过 `session/create.tool_use_summaries` 控制执行中的进度摘要；引擎不再生成执行后批次小结，新建和恢复保留显式 false。`tool_summaries.go` 通过正式 `session/setToolUseSummaries` 逐个更新已加载会话并严格核对回执；部分失败回滚已尝试的会话，最新成功偏好覆盖并发创建及恢复时捕获的旧值，关闭和删除移除跟踪。引擎未运行时只保存偏好，不为切换启动引擎。`tool_summaries_test.go` 验证回执、部分失败回滚、并发创建补齐、未来恢复及销毁回收。

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `present_files.go` / `present_files_test.go`：接收内置交付请求，身份与 arguments 分离，回传真实结果或错误并核对确认；新建与恢复按引擎能力协商 presentFiles，合并而不覆盖 goalMode。

- `goal.go` / `goal_test.go`：显式协商 Goal 能力与恢复确认，转发幂等控制、新建目标 Token 预算、并发版本和持久快照；普通轮次结束不等于目标完成。
- `goal_integration_test.go`：显式指定真实引擎，用本机模型协议替身验证目标循环、暂停重试、编辑、重启确认、独立问答、完成与清除；真实事件进入存储后，目标输入先于助手输出，内部续跑不冒充用户且重启不重复。


- `expert.go` / `expert_test.go`：同会话专家切换与持久身份查询；严格核对回执，资源缓存先比较配置修订再比较执行器内状态版本。

- `ohmyagent.go`：客户端引擎适配器；工具调用模式由引擎决定，宿主不覆盖默认值与恢复模式；提问回传独立 invalidated 标记，与用户 cancelled 和 answers 互斥；轮次取消使用独立 10 秒预算，为引擎 5 秒等待收尾留出余量；显式会话 ID 先预分配目录（30 秒预算，是 150 秒新建预算的第一步），迟到的预分配回复触发 `session/delete` 回收；新建与恢复共享 120 秒初始化预算，调用方 context 可更早取消；转发生命周期事件，支持独立触发异步会话标题生成，以及通过 contentTitle 能力协商有界等待独立的容器标题结果；宿主停止后台命令及子代理时传 `suppress_continuation:true`，保留界面终态更新，用户停止意图由引擎持久化并主动交给模型确认；空闲时开启通知轮次，运行中合入当前轮，不擅自重启被停任务；归档停止单独传 `host_only:true`，不生成确认轮次；转发审批与提问撤回通知前清理请求索引。
- `ohmyagent_test.go`：假管道驱动的适配器回归；验证新建与恢复都不传 tool_mode 覆盖值；预分配预算宽于 quickTimeout，超时后迟到的预分配被删除，且界面拿到的是原因码、引擎原文进运行日志；验证后台命令及子代理的手动停止请求都带用户停止标记，以及撤回审批与提问只清理对应请求的索引、确认失效不冒充用户取消。
- `rpc.go`：ohmyagent --stdio 的 NDJSON JSON-RPC 2.0 客户端：一行一个 JSON，请求带 id，通知没有 id；超时报 `TimeoutError`，它自报原因码（engine_no_response）并把引擎原文写进运行日志。原样发送配置，不创建出站代理。
- `network_test.go`：通过 stdio 验证创建、恢复和资源更新保留直连地址、请求头与显式 TLS 开关；默认省略开关。
- `network_integration_test.go`：通过实际模型目录与显式选择连接器的资源组装验证产品 CA 参数选择、地址隔离和无额外请求；锁定引擎验证三种模型协议直连，模拟模型直接调用预载的 MCP 工具，验证普通及私有证书 HTTP/SSE、回退和取消。
- `cancel_execution.go`：按 executionId 调用引擎原子取消；校验回显目标、matched/stopped 必填布尔值及合法组合；缺少 cancelExecution 能力时拒绝降级。
- `cancel_execution_test.go`：验证完整取消回执、拒绝错目标和非法状态；本地与条件取消均可等到引擎 5 秒收尾后的回执，调用方可提前中断。
- `manual_task_stop_integration_test.go`：显式指定新引擎，通过真实后台进程和 stdio 停止验证空闲主动唤醒确认、运行中不启动并发轮次，并收到用户停止意图；归档清理不唤醒模型。
- `archive_task_stop_test.go`：验证归档清理对后台命令和子代理均只更新宿主，不冒充单任务用户停止。
- `cancel_execution_integration_test.go`：显式指定新引擎后验证两轮真实 stdio 取消；覆盖模型等待和 HTTP MCP 工具等待，旧标识不终止下一轮。
- `rpc_test.go`：显式同步首次管道写入，验证阻塞写入的取消、写锁等待的超时及回复与取消的唯一交付。
- `settings.go`：MaterializeSettings 通过 atomicfile 原子替换 <engineDir>/settings.json（只有权限模式和额外目录）。模型不写进来：每个会话内联传 model_config。
- `types.go`：引擎适配层的共享数据边界；模型配置、客户端身份字符串、输出语言标签与按界面语言选择的专家名称和简介、含连接器展示名称和用途的资源、轮次与事件类型；MCPServer.tool_namespace 独立指定模型前缀，不改稳定服务标识；运行时不按模型协议设置工具名长度上限，模型调用名由引擎适配。保留模型及 MCP 原始地址、请求头与每台服务的 insecure，false 时省略字段。

- `request_logging.go`：按引擎声明的能力切换进程级模型请求日志，核对 enabled 回执。按会话 ID 的编码名或摘要名定位现存日志。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
