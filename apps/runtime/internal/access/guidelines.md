# apps/runtime/internal/access/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `protocol.go`：设备、连接和权限版本的授权结构，以及断言、租约和撤销消息校验；issuer 接受 HTTP/HTTPS，保留协议身份。
- `signature.go`：有界 Ed25519 消息与公钥集合；严格解码后核对用途和 issuer。
- `leases.go`：从请求起点计算相对期限；限制宽限、消费 nonce、阻止旧权限恢复；提供有效连接列表和整体关闭通知。
- `exchange.go`：同一 connection_id 的新访问、签发前复核与续租串行交换；等待有界，取消回收 nonce，不阻塞其他连接。
- `exchange_test.go`：同连接并发授权与续租、跨连接独立、取消回收和过期断言回归。
- `context.go`：仅由有效租约建立的权限上下文；到期或撤销取消观察连接，调用者不能构造授权零值。
- `clock.go`：签名授时、单调经过时间和偏差诊断；限制年龄与不确定度，签发窗口不越过票据期限。
- `clock_test.go`：控制面与目标时钟偏差、往返误差、票据期限及 fresh/grace 的签发边界。
- `leases_test.go`：可推进时钟验证在途耗时、180 秒上限、票据截止、撤销竞争、版本收窄与容量。
- `signature_test.go`：签名篡改、用途混淆、字段边界、公钥原子替换及独立 Node 签名向量回归。

本包只接受发现文档确认的签名公钥。设备私钥不签访问权限。
执行侧访问寿命由单调租约限定。
文件凭据使用签名授时估计，目标机器墙钟只用于偏差诊断。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
