// [INPUT]: 依赖标准网络错误链、目标主机名、系统解析配置与宿主交付的解析结果。
// [OUTPUT]: 提供网络失败归类、原文摘要、响应元数据、目标与解析器信息及地址兜底状态。
// [POS]: identity 登录诊断边界；类别是枚举便于筛查，detail 保留被拒地址与内核原因便于定位。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strings"
	"syscall"

	"github.com/chaitin/MonkeyAI/runtime/internal/hostaddr"
	"github.com/chaitin/MonkeyAI/runtime/internal/netdns"
)

// networkClass 把 http.Client 的失败归成固定类别，便于按关键字筛查日志。
// 只做归类，不带任何地址；具体目标地址由 errorDetail 一并给出。
func networkClass(err error) string {
	if err == nil {
		return ""
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		switch {
		case dnsErr.IsNotFound:
			return "dns_not_found"
		case dnsErr.IsTimeout:
			return "dns_timeout"
		case dnsErr.IsTemporary:
			return "dns_temporary"
		}
		return "dns_failed"
	}
	// 代理拨号失败由 net/http 加固定前缀，先于超时判断，否则只会看到 timeout。
	if strings.Contains(err.Error(), "proxyconnect") {
		return "proxy"
	}
	switch {
	case errors.Is(err, os.ErrPermission):
		return "permission"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "refused"
	case errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EHOSTUNREACH):
		return "unreachable"
	case errors.Is(err, syscall.ECONNRESET):
		return "reset"
	case errors.Is(err, net.ErrClosed):
		return "closed"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "eof"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "timeout"
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		switch opErr.Op {
		case "dial":
			return "dial_failed"
		case "read":
			return "read_failed"
		case "write":
			return "write_failed"
		}
	}
	return "other"
}

// targetKind 区分地址是字面量还是需要解析的名字：改成域名后失败与 IP 直连失败的原因完全不同。
func targetKind(host string) string {
	if host == "" {
		return "unknown"
	}
	if strings.EqualFold(host, "localhost") {
		return "localhost"
	}
	if net.ParseIP(host) != nil {
		if strings.Contains(host, ":") {
			return "ipv6"
		}
		return "ipv4"
	}
	return "domain"
}

// errorDetail 给出失败的原文，压成一行并截断，保留「访问哪个地址、被谁拒绝」。
// 服务端地址由 NormalizeServerURL 剥掉用户名密码、查询串与片段，所以 URL 里没有凭据；
// 请求头与正文不会出现在传输错误里。
func errorDetail(err error) string {
	if err == nil {
		return ""
	}
	text := strings.Join(strings.Fields(err.Error()), " ")
	if runes := []rune(text); len(runes) > rawErrorLimit {
		text = string(runes[:rawErrorLimit]) + "…"
	}
	return text
}

// rawErrorLimit 是原文摘要的上限：够看清 dial 与 resolve 的目标，又不会刷满日志。
const rawErrorLimit = 400

// resolverState 说明纯 Go 解析器能否读到系统配置。读不到时 Go 退回 127.0.0.1:53，
// 设备上通常没有这个地址上的 DNS 服务，域名请求会立即失败而 IP 直连照常。
func resolverState() string {
	file, err := os.Open("/etc/resolv.conf")
	if err != nil {
		if os.IsNotExist(err) {
			return "missing"
		}
		return "unreadable"
	}
	defer file.Close()
	if len(readNameservers(file)) == 0 {
		return "empty"
	}
	return "system"
}

// readNameservers 读出 Go 实际会用到的解析器地址；只记前三个，用来对照 DNSError 里的 Server。
func readNameservers(file *os.File) []string {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil
	}
	var servers []string
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) >= 2 && fields[0] == "nameserver" {
			servers = append(servers, fields[1])
			if len(servers) == 3 {
				break
			}
		}
	}
	return servers
}

// nameserverDetail 给 DNS 失败补上配置里的解析器地址：读不到配置时为空，正好和 resolver=missing 对上。
func nameserverDetail() string {
	file, err := os.Open("/etc/resolv.conf")
	if err != nil {
		return ""
	}
	defer file.Close()
	servers := readNameservers(file)
	if len(servers) == 0 {
		return ""
	}
	return " nameservers=" + strings.Join(servers, ",")
}

// networkDetail 在失败时追加诊断字段：传输失败的类别、目标类型与解析器是枚举，
// 传输失败的原文与响应侧的声明值都放进 detail，两者可能只有一个。
func networkDetail(serverURL, class, resolver, detail string) string {
	out := ""
	if class != "" {
		host := ""
		if parsed, err := url.Parse(serverURL); err == nil {
			host = parsed.Hostname()
		}
		out = " class=" + class + " target=" + targetKind(host) + " resolver=" + resolver
		if strings.HasPrefix(class, "dns_") {
			out += nameserverDetail() + overrideDetail(host)
		}
	}
	if detail != "" {
		out += " detail=" + quoteDetail(detail)
	}
	return out
}

// overrideDetail 说明宿主有没有为这台主机交出解析结果。解析失败时它是关键区分点：
// override=none 表示桌面主进程也没解析出来，问题在设备网络而不是 runtime 的解析器。
// dns= 标出宿主是否下发了系统 DNS 服务器：有它却仍解析失败，说明该服务器也答不出来。
func overrideDetail(host string) string {
	out := " dns=" + dnsState()
	addresses := hostaddr.Lookup(host)
	if len(addresses) == 0 {
		return out + " override=none"
	}
	return out + " override=" + strings.Join(addresses, ",")
}

// dnsState 只报有没有替换上游，不打印服务器地址以外的信息。
func dnsState() string {
	if len(netdns.Servers(os.Getenv(netdns.Env))) == 0 {
		return "system"
	}
	return "overridden"
}

// contentDetail 让非 2xx 与正文有问题时带上响应元数据：类型与长度能区分网关 HTML 页、
// 限流页和真正的 JSON 文档；正文本身由 bodyPreview 单独给出前 100 个字符。
func contentDetail(status int, contentType string, length int64) string {
	out := ""
	if status != 0 {
		out += fmt.Sprintf(" content_type=%s", quoteDetail(contentType))
	}
	if length >= 0 {
		out += fmt.Sprintf(" body_bytes=%d", length)
	}
	return out
}

// bodyPreviewLimit 是正文预览的字符数：够看出网关页、限流页与 SPA 首页的区别，又不刷满日志。
const bodyPreviewLimit = 100

// bodyPreviewBytes 是读正文预览时最多消费的字节数；UTF-8 每字符最多 4 字节，留一点余量。
const bodyPreviewBytes = 4*bodyPreviewLimit + 16

// bodyPreview 取正文开头的一小段并压成一行。网关错误页、限流页和 SPA 首页靠开头就能分辨，
// 所以只留前 100 个字符；正文里没有凭据（凭据在响应的别的字段里）。
func bodyPreview(data []byte) string {
	if len(data) == 0 {
		return ""
	}
	// 非 UTF-8 的字节换成问号，免得日志里出现半个多字节字符。
	text := strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' || r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(string(data), "?"))
	text = strings.Join(strings.Fields(text), " ")
	if runes := []rune(text); len(runes) > bodyPreviewLimit {
		return string(runes[:bodyPreviewLimit])
	}
	return text
}

// previewDetail 把正文预览拼进日志；空正文不写字段。
func previewDetail(body string) string {
	if body == "" {
		return ""
	}
	return " body=" + quoteDetail(body)
}

// quoteDetail 让含空格与引号的原文能安全拼进 key=value 日志，双引号换成单引号避免提前结束。
func quoteDetail(value string) string {
	if value == "" {
		return `""`
	}
	clean := strings.ReplaceAll(value, `"`, `'`)
	if strings.ContainsAny(clean, " \t") {
		return `"` + clean + `"`
	}
	return clean
}
