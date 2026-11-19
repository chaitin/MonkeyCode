// [INPUT]: 依赖宿主经环境变量交付的 DNS 服务器地址与标准网络解析器。
// [OUTPUT]: 提供 Install：把 net.DefaultResolver 的上游换成系统真正在用的 DNS 服务器。
// [POS]: 鸿蒙的名称解析兜底；系统 /etc/resolv.conf 是只读旧文件，纯 Go 解析器只认它。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
//
// 鸿蒙的 /etc/resolv.conf 位于系统分区，写的是出厂预置的公共 DNS，应用改不了也刷新不了；
// runtime 与 ohmyagent 都是 CGO_ENABLED=0 的纯 Go 解析器，只读这个文件，于是内网域名
// 解析不到（公共 DNS 回 no such host），而 Chromium 走 netmanager 的实时配置照常可用。
// 桌面主进程用 netdns.node 读出系统实际在用的 DNS 服务器，经本包约定的环境变量交给子进程。
//
// 为什么改 net.DefaultResolver 而不是逐处包 DialContext：两个程序里的 http.Transport
// 都没有设 Resolver，改默认值一次覆盖所有既有和将来新增的客户端。
package netdns

import (
	"context"
	"net"
	"os"
	"strings"
	"time"
)

// Env 是桌面主进程交付 DNS 服务器的环境变量；值是逗号分隔的地址，不带端口。
const Env = "MONKEYAI_DNS_SERVER"

// queryTimeout 是单次查询的上限：DNS 不通时不该让登录一直挂着。
const queryTimeout = 5 * time.Second

// Servers 解析环境变量，返回 host:port 形式的地址列表。
// 只保留字面量 IP：主机名会让兜底退化成又一次解析。没写端口时补 53；
// 允许显式端口只有一个用途——测试要连随机端口，真实部署永远不带。
func Servers(value string) []string {
	var servers []string
	for _, entry := range strings.Split(value, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if net.ParseIP(entry) != nil {
			servers = append(servers, net.JoinHostPort(entry, "53"))
			continue
		}
		if host, port, err := net.SplitHostPort(entry); err == nil && net.ParseIP(host) != nil && port != "" {
			servers = append(servers, net.JoinHostPort(host, port))
		}
	}
	return servers
}

// Install 把默认解析器的上游换成宿主交付的地址，返回恢复函数。
//
// 没有该环境变量、或值里没有合法 IP 时什么都不做：其它平台与未启用兜底的场景
// 保持系统原有解析行为。多个服务器按序尝试，全部失败才报错。
func Install() (restore func()) {
	servers := Servers(os.Getenv(Env))
	if len(servers) == 0 {
		return func() {}
	}
	previous := net.DefaultResolver
	net.DefaultResolver = &net.Resolver{
		// 只有纯 Go 解析器能改上游；关掉它的自动切换，否则会退回读 /etc/resolv.conf。
		PreferGo:     true,
		StrictErrors: false,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			// 固定走 udp：TCP 回退由 Resolver 在响应截断时自行发起，这里不做。
			use := "udp"
			if strings.HasPrefix(network, "tcp") {
				use = "tcp"
			}
			var failure error
			for _, server := range servers {
				dialer := net.Dialer{Timeout: queryTimeout}
				connection, err := dialer.DialContext(ctx, use, server)
				if err == nil {
					return connection, nil
				}
				failure = err
				if ctx.Err() != nil {
					return nil, err
				}
			}
			return nil, failure
		},
	}
	return func() { net.DefaultResolver = previous }
}
