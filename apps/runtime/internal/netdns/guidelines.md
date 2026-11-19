# apps/runtime/internal/netdns/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `netdns.go`：按 `MONKEYAI_DNS_SERVER`（逗号分隔的地址）把 `net.DefaultResolver` 的上游换成系统实际在用的 DNS 服务器；没有该变量时不改动默认解析器。只接受字面量 IP（可带显式端口，仅供测试），主机名直接丢弃。
- `netdns_test.go`：验证地址筛选、无配置时不替换、替换后确实向指定服务器发查询、恢复函数还原默认值。

为什么不逐处包 `DialContext`：runtime 与 ohmyagent 里的 `http.Transport` 都没设 `Resolver`，改默认值一次覆盖所有既有和将来新增的客户端。`Resolver.Dial` 只能替换拨号器、不能替换地址，所以这里忽略 `Dial` 收到的 `address`，直接连宿主给的服务器——报错里的 `on <地址>` 仍显示配置文件的地址，只是措辞。

鸿蒙的 `/etc/resolv.conf` 位于系统分区，写的是出厂预置的公共 DNS，应用改不了也刷新不了；纯 Go 解析器只读这个文件。桌面主进程用 `netdns.node`（`OH_NetConn_GetConnectionProperties` 的 `dnsList`）读出真实地址后经该变量交付，与 `hostaddr` 的 IP 覆盖是两级兜底：DNS 通了能解析任意域名，DNS 也不通时至少服务端那一台还能连上。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
