# apps/runtime/internal/tunnel/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `protocol.go`：设备握手消息、本机协议能力及版本边界；只绑定身份允许零执行授权版本，发布和附着必须已有授权。hello 的可选 runtime_version 仅供目录展示。
- `control.go`：反向控制流的 HTTP 路径、租约回应、在线确认与有界事件格式。
- `codec.go`：握手与访问授权共用的严格 JSON 解码；字符串和整数数组有界，拒绝未知、重复字段和无效 Unicode。
- `proof.go`：Ed25519 设备证明的规范输入和验证；hello 数组末尾签入 acp、runtime_api 版本范围。
- `proof_test.go`：共享签名向量、能力篡改、版本边界、只绑定的零执行授权版本、严格解码与模糊输入验证。
- `connection.go`：WS/WSS 出站握手与 ready 持久化确认；公开地址协议匹配隧道，拒绝身份不匹配和重定向；保留 Upgrade 前与 401/403 匹配的已知认证错误码。
- `streams.go`：约束 yamux 流数量、WebSocket 帧大小与开流期限，回收取消后的迟到流。执行端控制通道由控制事件判活，仍回应中转 Ping。数据通道独立保活。数据流半关闭后最多等对端 10 秒完成关闭握手，给中转留出读完缓冲响应的时间。关闭日志仅含通道名和传输分类。
- `data_budget.go`：开流前保留终端候选名额，旧流关闭时优先转为常规连接。
- `streams_test.go`：验证中转延迟读响应头或正文时，仍能从已半关闭的数据流读到完整 HTTP 响应。验证执行端回应旧 relay 的主动 Ping、漏回 Pong 后保持原控制流，以及关闭原因脱敏。
- `data_budget_test.go`：满额重连、连续候选、配额释放与等待取消回归。

本包只建立传输和证明执行设备身份，业务请求仍需验证控制端访问权限。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
