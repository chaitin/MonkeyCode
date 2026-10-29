# packages/capability-kit/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：公开能力连接、MCP 服务、工具结果、截图诊断与截止时间接口。
- `preview-task.ts`：截图请求总预算与父信号联动；每个异步阶段受同一截止时间约束，取消后禁止启动新阶段；原生窗口由调用方同步销毁，结束时移除父监听和定时器。
- `preview-task.test.ts`：共享截止时间、迟到结果、父级取消、预取消和正常结束后的监听/计时器回收回归。
- `preview-trace.ts`：截图链路共享阶段日志；关联标识、耗时、15 秒等待提示与安全错误分类，不记录页面正文、URL、凭据或原始错误；关闭时清理诊断计时器，不改变任务超时或取消。
- `preview-trace.test.ts`：阶段配对、等待提示、计时器回收、隐私与日志写入失败隔离回归。
- `host.ts`：经调用方必传的 WebSocket 连接 runtime；注册能力，应答会话请求并退避重连；设备状态与账号切换通知按连接代次丢弃，后者交给调用方作废按旧身份派生的缓存。首次连接及重连就绪时也通知重读设备状态，补齐断连期间遗漏的变化。
- `mcp.ts`：在回环地址提供 MCP；校验来源与 bearer，分别托管有会话和无会话服务；仅显式登记的 binaryRoutes 在同一路径按 application/octet-stream 接受有独立大小上限的二进制块，原 JSON/通知行为不变。
- `mcp.test.ts`：真实 HTTP 验证二进制原字节、显式启用、独立块上限、来源/凭据隔离及中断不提交；JSON 服务保持原限制。

现代桌面与设计进程显式传全局 WebSocket。工具包不选择默认实现。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
