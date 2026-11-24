# packages/contract/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `contract-files.ts`：生成方法、能力清单、客户端配色、设备身份/目标/文件引用和握手 Schema；测试核对导出结果没有过期。
- `control-plane.ts`：控制面替身：runtime 是独立进程，没法替换它的 fetch，就在回环地址上起一个真的 HTTP 服务；默认使用 GPT 族测试模型，按引擎真实默认值验证代码模式；技能、专家、连接器各有标签目录，头像图标按路径从 files 应答。
- `fake-engine.ts`：假引擎：按剧本回应的 OhMyAgent stdio 替身。契约套件和能力进程的集成测试用它在没有引擎二进制的机器上覆盖核心路径。
- `golden.ts`：金样：归一化后的协议往来与磁盘记录，存成 goldens/<名字>.json。比较按 JSON 语义（对象键的顺序不算）。
- `harness.ts`：场景共用的零件：起控制面与 runtime、连客户端、把往来记录整理成金样。
- `launch.ts`：黑盒契约测试的进程边界；关闭后清理期限计时器，等待进程退出后删除临时目录。`engineLog()` 读取假引擎的追加写日志，最后一行可能只写了一半（测试高频轮询 + race 构建窗口更长），只跳过末尾这一条，中间行解析失败仍然抛出。
- `relay-fixture.ts`：从本仓构建并启动 Go TLS 中转替身；注入测试授权、控制故障并回收进程。
- `mcp-server.ts`：能力进程那一侧的 MCP 服务替身：回环地址上的无状态 Streamable HTTP，应答一律是 JSON；tools/call 的 content JSON 与 structuredContent 保持同一 result 包装，满足真实引擎的一致性校验。
- `normalize.ts`：归一时间、路径和身份；runtimeInstanceId 与会话交付凭据分别编号，保留凭据复用与隔离关系，不改写其他服务的认证头，也不改变会话标识序列。
- `wire.ts`：契约测试自己的 JSON-RPC 客户端：直接在 /acp 的 WebSocket 上收发，一帧一条消息，每帧都记下来。`until` 同时按帧触发与 20ms 轮询，条件落在别的连接或进程外时不会一直等到超时。
- `zip.ts`：最小的 zip 写入：全部 stored、时间戳为零，同样的内容永远得到同样的字节，技能包的 sha256 才能写进金样。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
