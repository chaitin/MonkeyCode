# apps/runtime/internal/hostaddr/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `hostaddr.go`：解析 `MONKEYAI_SERVER_ADDRS` 并按主机名改写拨号目标；只对表内主机生效，多个地址按序尝试，调用方取消后不再试下一个。值里非 IP 的地址直接丢弃，坏数据不能让连接失败。
- `hostaddr_test.go`：验证格式容错、主机名归一、跨主机透传、按序回退与取消后停止。

鸿蒙的 `/etc/resolv.conf` 属于系统分区，写的是出厂预置的公共 DNS，应用改不了也刷新不了；runtime 是 `CGO_ENABLED=0` 的纯 Go 解析器，只认这个文件，于是内网域名解析不到，而 Chromium 走 netmanager 的实时配置照常可用。桌面主进程用 Chromium 的解析器拿到 IP 后经该环境变量交给 runtime。

三个约束：

- 只读环境变量，不落盘、不写日志以外的位置；地址不是凭据。
- 只替换拨号目标，TLS 的服务器名仍来自请求 URL，证书校验与来源固定都不受影响。
- 兜底缺席时行为与之前完全一致：没有该变量就不改写任何拨号。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
