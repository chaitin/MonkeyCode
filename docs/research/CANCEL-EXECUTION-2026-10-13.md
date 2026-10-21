# 按执行标识取消

面向当前引擎基线的交付要求见 [OhMyAgent 按执行轮次取消的交付要求](../OHMYAGENT-CANCEL-EXECUTION-REQUIREMENTS.md)。本文保留 2026-10-14 的补丁和验证记录。

历史补丁基于 OhMyAgent `38d940ae4095321be221574800cff32766898a0e`。
工作树位于 `/tmp/monkeyai-ohmyagent-cancel-38d940a`。
补丁见 [CANCEL-EXECUTION-2026-10-14.patch](CANCEL-EXECUTION-2026-10-14.patch)。
尚未提交或发布上游，也未更新 MonkeyAI 子模块指针。

2026-10-14 已将旧补丁合入当前基线，并完成后文验证。主仓仍锁定未包含该扩展的提交。
原 [2026-10-13 补丁](CANCEL-EXECUTION-2026-10-13.patch) 基于 `64532920ebb40855469d8a1cf3384494b16e63a8`，保留用于追溯。

## 契约

`event_id` 是因果来源。合并多个通知时可为空，不能作为取消标识。
AgentLoop 为每次运行生成独立的 UUID `execution_id`。
`session/sendMessage` 响应及 `turn/started`、`turn/stopped` 携带它。

新能力名为 `cancelExecution`。
`cancel` 可带 `expected_execution_id`。
传输层持有会话锁，AgentLoop 在轮次锁中匹配标识并调用取消函数。
不匹配时返回 `matched:false`，不调用任何取消函数。
匹配结果中的 `stopped` 只描述目标执行。
旧取消请求保留原行为。
显式传入空目标、非字符串或拼错字段时拒绝，不退回无条件取消。
定时轮次借用输入占位时，等待实际轮次的完成信号；不能提前报告 stopped。
宿主发布事件的普通结束通知和输入异常结束通知也携带已取得的执行标识。

runtime 在会话状态中投影 executionId。
带 operationId 的 `session/cancel` 用 `_meta.executionId` 或 `_meta.preparationId` 指定观察目标。
界面在点击时捕获标识，不能在等待连接后改取下一轮标识。
取消结果纳入持久操作记录；旧引擎不支持时不能降级为普通取消。

## 验证

独立工作树的 `internal/transport` 与 `internal/agent` 竞态测试通过。
runtime 的真实二进制集成测试启动本机模型替身，验证旧标识不取消第二轮请求：

```sh
MONKEYAI_TEST_CANCEL_ENGINE=/tmp/monkeyai-ohmyagent-cancel-38d940a/ohmyagent-cancel \
  go -C apps/runtime test -race ./internal/engine \
  -run TestConditionalCancelWithRealEngine -count=1
```

该集成现分别覆盖等待模型响应与等待 HTTP MCP 工具响应。每种场景执行两轮：旧 executionId 不关闭第二轮请求，当前标识取消后，下游 HTTP context 结束且引擎返回 stopped。此验证使用独立补丁二进制，不代表主仓锁定版本已具备该能力。

未设置该测试变量时，此用例明确跳过，不能据此声称验证了新引擎。
macOS 构建、Windows/Linux amd64 交叉编译通过。补丁在未修改的锁定子模块上通过 `git apply --check`。

引擎全量测试仍有三个既有失败，在未修改的 `38d940a` 上也能复现：

- `TestScanSkipsInvalidFrontmatterAndKeepsValidSkills` 和 `TestCatalogSwitchSession` 读取了全局 skills 目录中的失效链接。
- `TestSkillToolReadsReloadedCatalogBodyAndAvailableList` 的结果混入了全局技能。

因此不记录为引擎全量测试通过。此轮没有更改全局技能目录，也没有将独立工作树替换为发行默认来源。
引擎应用补丁、构建并验证后，仍需将通过评审的提交更新到子模块指针。
已有会话的消息准备已支持 `_meta.preparationId`。每次尝试分配新标识，取消先于提交时只中断该次准备并暂停队列。若已提交，只沿该次发送确认中的 executionId 继续取消；缺少确认或引擎不支持时不降级。

2026-10-14 补查工具取消链路：Go 引擎的 HTTP MCP 调用随请求 context 关闭连接，无会话 MCP 服务关闭时会取消该调用的 signal。浏览器工具已使用此信号；媒体工具原先没有传给网关请求，已补齐逐调用的媒体服务绑定。取消只中止对应调用的上传、提交、轮询或下载等待，不能改变另一个调用的信号；取消后的新产物保存会被拒绝。

真实 MCP HTTP 回归验证同会话并发调用的隔离，以及忽略取消的迟到响应不能开始保存。外部网关已经受理的生成任务可能继续执行；本次改动不宣称能撤销服务端任务。已开始的本机文件写入和原生图像计算也不能靠 AbortSignal 回滚或强制终止。

已确认停止范围：停止按钮只取消当前轮次及其仍在等待的工具调用。后台命令和子代理保留独立生命周期，通过各自入口单独停止；不新增按父轮次批量停止后台任务的协议。条件取消不能直接复用会话级 stopped 通知，否则可能影响其他独立操作。当前引擎基线上的交付和双机验收仍需完成。
