# apps/runtime/internal/serverhttp/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `ca.crt`：产品 CA 公共证书，随 runtime 嵌入；不包含私钥。根证书 pathlen 为 0，服务器叶证书由根直接签发。
- `certificates.go`：导出公共 CA；仅用内置根离线验证远端证书链，兼容域名/IP 不匹配。远端证书不能成为信任根。
- `certificates_test.go`：独立测试 CA 验证有效链、DNS/IP 名称兼容、有效期、用途、未知根与非法输入。
- `origins.go`：记录请求已验证的产品 CA 源；UsesProductCA 按 HTTPS 主机与端口查询，过期或后续证书验证失败即撤销，取消、超时与网络错误保留记录；用于选择引擎 insecure 参数。
- `origins_test.go`：真实握手验证匹配与不匹配名称、不同地址隔离、取消/超时/断线保留、有效期、换证撤销和无额外请求。
- `transport.go`：Install 绑定服务端完整 HTTPS 源；WithServerCA 按每次请求目标选择产品 CA 或原传输，跨来源跳转保留系统验证。NewClient 为本机 MCP 克隆原传输，仅显式 insecure 关闭验证。
- `hostname.go`：服务端标准握手失败后独立验产品 CA 链，兼容名称不匹配；记录最终响应的证书来源；延迟关闭尚未读取的请求正文，已读取的流不重放。
- `hostname_test.go`：真实握手验证兼容重连换证拒绝；HTTP/2 覆盖 DNS/IP 名称兼容、其他可信根隔离、流式正文和拒绝证书不接收请求。
- `proxy.go`：兼容连接的 HTTPS 代理独立使用标准 TLS；CONNECT 与代理认证仍由 net/http 执行。
- `transport_test.go`：真实 HTTPS/WSS 验证服务端 CA、HTTP/2、跨来源跳转、代理证书、已有根保留和退出恢复；同一产品 CA 不授权其他服务和本机 MCP。

CA SHA-256：`4A:05:16:A1:5F:A7:CA:A3:ED:9A:2A:39:C3:8A:F6:01:D6:A1:90:3C:02:AE:A1:B2:8A:B8:A7:0E:B1:97:D8:F6`。
证书是产品构建资源，不经账号配置或远端响应更新。
`Install(serverURL)` 在启动网络协程前调用，恢复函数用于命令结束。
产品 CA 不加入默认根证书池。其他服务与 HTTPS 代理沿用原系统信任。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
