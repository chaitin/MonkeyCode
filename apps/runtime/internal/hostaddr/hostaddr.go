// [INPUT]: 依赖宿主经环境变量交付的解析结果与标准网络拨号。
// [OUTPUT]: 提供地址覆盖表的解析、查询与按主机名改写拨号目标。
// [POS]: 服务端地址的网络兜底边界；只对宿主明确解析过的主机生效，其余地址仍走系统解析。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
//
// 鸿蒙的 /etc/resolv.conf 属于系统分区，写的是出厂预置的公共 DNS，应用改不了也刷新不了；
// runtime 是 CGO_ENABLED=0 的纯 Go 解析器，只认这个文件，于是内网域名解析不到（公共 DNS
// 回 no such host），而 Chromium 走 netmanager 的实时配置照常可用。桌面主进程用 Chromium
// 的解析器拿到 IP 后经本包约定的环境变量交给 runtime，拨号时替换主机名、TLS 仍用原域名。
package hostaddr

import (
	"context"
	"net"
	"os"
	"strings"
)

// Env 是桌面主进程交付解析结果的环境变量。格式：host=ip[,ip][;host=ip...]。
// 值由宿主写出，runtime 只读；地址不是凭据，可以出现在日志里。
const Env = "MONKEYAI_SERVER_ADDRS"

// Parse 把一个环境变量值解析成主机名到 IP 列表的表；主机名统一小写。
// 无法理解的片段直接跳过：解析结果只用于兜底，坏数据不该让连接失败。
func Parse(value string) map[string][]string {
	table := map[string][]string{}
	for _, entry := range strings.Split(value, ";") {
		host, addresses, ok := strings.Cut(entry, "=")
		host = strings.ToLower(strings.TrimSpace(host))
		if !ok || host == "" {
			continue
		}
		var parsed []string
		for _, address := range strings.Split(addresses, ",") {
			address = strings.TrimSpace(address)
			// 只要字面量 IP：域名会让兜底退化成又一次解析。
			if net.ParseIP(address) != nil {
				parsed = append(parsed, address)
			}
		}
		if len(parsed) > 0 {
			table[host] = parsed
		}
	}
	return table
}

// Lookup 返回宿主为该主机解析出的地址；没有配置时为空。
func Lookup(host string) []string {
	return Parse(os.Getenv(Env))[strings.ToLower(host)]
}

// Dial 把拨号目标的主机名换成宿主解析出的地址，端口保持不变。
//
// previous 为空时用标准拨号器。按顺序尝试每个地址，全部失败时返回最后一个错误：
// 对端换 IP 时多个地址里通常仍有一个可用，不必等宿主重新解析。
func Dial(previous func(ctx context.Context, network, address string) (net.Conn, error), host string, addresses []string) func(context.Context, string, string) (net.Conn, error) {
	dial := previous
	if dial == nil {
		var standard net.Dialer
		dial = standard.DialContext
	}
	lowered := strings.ToLower(host)
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		hostname, port, err := net.SplitHostPort(address)
		if err != nil || !strings.EqualFold(hostname, lowered) || len(addresses) == 0 {
			return dial(ctx, network, address)
		}
		var failure error
		for _, target := range addresses {
			connection, err := dial(ctx, network, net.JoinHostPort(target, port))
			if err == nil {
				return connection, nil
			}
			failure = err
			// 调用方取消或超时后不再试下一个地址。
			if ctx.Err() != nil {
				return nil, err
			}
		}
		return nil, failure
	}
}
