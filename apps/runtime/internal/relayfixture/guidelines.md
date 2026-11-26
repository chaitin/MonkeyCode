# apps/runtime/internal/relayfixture/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `server.go`：测试专用 items 平铺设备目录、目录版本、授权票据、故障注入和连接回收；发现地址跟随公开 HTTP/HTTPS 基址。在线和离线目录返回最后发布的 runtime 版本。
- `bridge.go`：使用生产握手和 yamux 实现绑定、发布与数据附着；只绑定保留零执行授权版本，首次发布才递增。发布时保存握手携带的 runtime 版本。
- `control.go`：签名断言公钥、反向租约核验、缓存宽限与有界撤销/续期事件。
- `control_test.go`：真实反向控制流验证授权缓存年龄、禁止新访问使用宽限和 180 秒签名撤销。
- `revocation_test.go`：条件撤销与重试幂等；拒绝关闭新登记版本的迟到请求。
- `proxy.go`：按票据目标签发断言，HTTP 走数据、ACP 走控制；测试可故意错投通道，验证执行端拒绝正文占用控制连接。
- `files.go`：文件 grant 验签后复核当前设备、授权族与权限代次，再通过数据通道代理；不需要主连接票据。
- `tickets.go`：默认票据取已授予业务权限，排除设备管理权限；续期不扩权，收窄或到期取消既有访问。
- `tickets_test.go`：跨原到期时间的 ACP 续期、权限收窄和私有路径拒绝。
- `bridge_test.go`：真实 WSS/yamux 的双通道、票据转发、进程冲突和撤销恢复验证。

只由测试二进制使用；内存授权和故障接口不进入生产控制面。
已经提供访问与文件签名、控制流和数据转发测试。
完整客户端及正式后端发布条件未完成，runtime_relay 能力位保持关闭。

- `design_test.go`：按现有后端规则验证大 MCP 命令与 PUT 上传的数据通道；无设计发现位、新路由或内部头放行。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
