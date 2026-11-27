# apps/runtime/internal/serverhttp/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `ca.crt`：产品 CA 公共证书，随 runtime 嵌入；不包含私钥。根证书 pathlen 为 0，服务器叶证书由根直接签发。
- `certificates.go`：导出公共 CA；仅用内置根离线验证远端证书链，兼容域名/IP 不匹配。远端证书不能成为信任根。
- `certificates_test.go`：独立测试 CA 验证有效链、DNS/IP 名称兼容、有效期、用途、未知根与非法输入。
- `origins.go`：用最近一次目标握手和对应 HTTP 响应确认产品 CA。UsesProductCA 按 HTTPS 主机与端口查询，过期、换证或验链被拒即撤销，旧连接回包不能恢复记录。引擎据此选择 insecure 参数。
- `origins_test.go`：真实握手验证匹配与不匹配名称、不同地址隔离、取消/超时/断线保留、有效期、换证撤销及旧连接迟到回包。
- `addresses_test.go`：用宿主地址覆盖验证 HTTP 拨号、主机隔离与原域名 SNI。
- `transport.go`：Install 绑定服务端完整来源，InstallWithTLSLog 为登录命令启用验链计时。WithServerCA 按每次请求目标选择产品 CA 或原传输，跨来源跳转保留系统验证。服务端主机名在 `MONKEYAI_SERVER_ADDRS` 里有宿主解析结果时，HTTPS 与 HTTP 两种来源都改用该地址拨号，TLS 仍按原域名校验。NewClient 为本机 MCP 克隆原传输，仅显式 insecure 关闭验证。
- `hostaddr.go`（`internal/hostaddr`）：解析宿主交付的地址覆盖表并按主机名改写拨号目标，只对表内主机生效，多个地址按序尝试、取消后不再试下一个；主机名统一小写，非 IP 的值直接丢弃。
- `hostname.go`：同一握手内先验产品 CA，未通过再用原信任根校验主机名。连接复用时直接发送请求。握手沿用原 TLS 回调。
- `hostname_test.go`：验证冷启动一次握手、复用、新连接换证及原 TLS 回调拒绝连接。HTTP/2 覆盖 DNS/IP 名称兼容、其他可信根隔离、流式正文和拒绝证书不接收请求。
- `proxy.go`：固定本次请求选出的代理地址。HTTPS 代理按自己的主机名和原信任根验链。CONNECT 与代理认证仍由 net/http 执行。
- `transport_test.go`：真实 HTTPS/WSS 验证服务端 CA、HTTP/2、跨来源跳转、代理名称独立验证、已有根保留和退出恢复；同一产品 CA 不授权其他服务和本机 MCP。

CA SHA-256：`4A:05:16:A1:5F:A7:CA:A3:ED:9A:2A:39:C3:8A:F6:01:D6:A1:90:3C:02:AE:A1:B2:8A:B8:A7:0E:B1:97:D8:F6`。
证书是产品构建资源，不经账号配置或远端响应更新。
`Install(serverURL)` 在启动网络协程前调用，恢复函数用于命令结束。
产品 CA 不加入默认根证书池。其他服务与 HTTPS 代理沿用原系统信任。
`MONKEYAI_SERVER_ADDRS`（`host=ip[,ip][;host=ip…]`）由桌面主进程用 Chromium 解析器写好：鸿蒙的 `/etc/resolv.conf` 是系统分区的只读旧配置，纯 Go 解析器解析不了内网域名。runtime 只读它，且只用来改写服务端那一台主机的拨号目标，不改变 TLS 的服务器名。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
