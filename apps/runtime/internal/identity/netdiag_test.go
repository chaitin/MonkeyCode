// [INPUT]: 依赖网络错误链、目标主机名与服务器地址。
// [OUTPUT]: 验证失败归类、原文摘要、响应元数据与服务端声明值都能进日志且可读。
// [POS]: identity 登录诊断边界回归；分类改变行为无效，摘要只为定位具体地址与原因。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"syscall"
	"testing"
)

func TestNetworkClassNormalizesTransportFailures(t *testing.T) {
	dial := func(err error) error {
		return &net.OpError{Op: "dial", Net: "tcp", Err: &os.SyscallError{Syscall: "connect", Err: err}}
	}
	for _, test := range []struct {
		name string
		err  error
		want string
	}{
		{name: "missing host", err: &net.DNSError{Err: "no such host", Name: "hidden.invalid", IsNotFound: true}, want: "dns_not_found"},
		{name: "dns timeout", err: &net.DNSError{Err: "i/o timeout", Name: "hidden.invalid", IsTimeout: true}, want: "dns_timeout"},
		{name: "dns temporary", err: &net.DNSError{Err: "server misbehaving", Name: "hidden.invalid", IsTemporary: true}, want: "dns_temporary"},
		{name: "dns failure", err: &net.DNSError{Err: "unexpected", Name: "hidden.invalid"}, want: "dns_failed"},
		{name: "refused", err: dial(syscall.ECONNREFUSED), want: "refused"},
		{name: "network unreachable", err: dial(syscall.ENETUNREACH), want: "unreachable"},
		{name: "host unreachable", err: dial(syscall.EHOSTUNREACH), want: "unreachable"},
		{name: "sandbox denied", err: dial(syscall.EACCES), want: "permission"},
		{name: "reset", err: &net.OpError{Op: "read", Err: syscall.ECONNRESET}, want: "reset"},
		{name: "closed", err: net.ErrClosed, want: "closed"},
		{name: "truncated", err: &net.OpError{Op: "read", Err: io.ErrUnexpectedEOF}, want: "eof"},
		{name: "proxy", err: errors.New("proxyconnect tcp: dial tcp 10.0.0.1:8080: connect: connection refused"), want: "proxy"},
		{name: "dial failure", err: &net.OpError{Op: "dial", Err: errors.New("boom")}, want: "dial_failed"},
		{name: "bare error", err: errors.New("boom"), want: "other"},
		{name: "no error", err: nil, want: ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := networkClass(test.err); got != test.want {
				t.Fatalf("networkClass = %q, want %q", got, test.want)
			}
		})
	}
}

func TestTargetKindSeparatesNamesFromAddresses(t *testing.T) {
	for _, test := range []struct{ host, want string }{
		{host: "ai.example.com", want: "domain"},
		{host: "10.0.0.5", want: "ipv4"},
		{host: "::1", want: "ipv6"},
		{host: "LOCALHOST", want: "localhost"},
		{host: "", want: "unknown"},
	} {
		if got := targetKind(test.host); got != test.want {
			t.Fatalf("targetKind(%q) = %q, want %q", test.host, got, test.want)
		}
	}
}

func TestResolverStateIsAnEnum(t *testing.T) {
	switch got := resolverState(); got {
	case "system", "missing", "unreadable", "empty":
	default:
		t.Fatalf("resolverState = %q", got)
	}
}

func TestErrorDetailKeepsTheRejectedAddress(t *testing.T) {
	// 被拒的地址必须留在日志里：只写 class=refused 无法判断是哪一跳失败的。
	raw := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(10, 0, 0, 5), Port: 8080},
		Err: &os.SyscallError{Syscall: "connect", Err: syscall.ECONNREFUSED}}
	text := errorDetail(raw)
	if !strings.Contains(text, "connect: connection refused") {
		t.Fatalf("detail lost the kernel reason: %q", text)
	}
	if !strings.Contains(text, "dial tcp") {
		t.Fatalf("detail lost the operation: %q", text)
	}
	// 解析失败的原文要带域名与解析器地址。
	dns := &net.DNSError{Err: "no such host", Name: "ai.example.com", Server: "127.0.0.1:53", IsNotFound: true}
	if detail := errorDetail(dns); !strings.Contains(detail, "ai.example.com") || !strings.Contains(detail, "127.0.0.1:53") {
		t.Fatalf("detail lost the name or resolver: %q", detail)
	}
	if errorDetail(nil) != "" {
		t.Fatal("nil error must produce no detail")
	}
}

func TestErrorDetailStaysOnOneLineAndCapped(t *testing.T) {
	text := errorDetail(&net.OpError{Op: "read", Err: errors.New(strings.Repeat("x", rawErrorLimit*2))})
	if strings.Contains(text, "\n") {
		t.Fatalf("detail must stay on one line: %q", text)
	}
	if runes := []rune(text); len(runes) != rawErrorLimit+1 {
		t.Fatalf("detail must be capped to %d runes, got %d", rawErrorLimit, len(runes))
	}
}

func TestNetworkDetailAddsEnumsAndQuotedDetail(t *testing.T) {
	const server = "http://ai.example.com:8080/prefix"
	detail := networkDetail(server, "refused", "system", `dial tcp 10.0.0.5:8080: connect: connection refused`)
	want := ` class=refused target=domain resolver=system detail="dial tcp 10.0.0.5:8080: connect: connection refused"`
	if detail != want {
		t.Fatalf("networkDetail = %q, want %q", detail, want)
	}
	// 双引号换成单引号，含空格的原文包一层引号，值里有 " 也不会提前结束。
	if quoted := networkDetail(server, "other", "system", `say "hi"`); !strings.Contains(quoted, `detail="say 'hi'"`) {
		t.Fatalf("detail must not break quoting: %q", quoted)
	}
	// 非传输失败不追加字段，既有日志格式保持不变。
	if detail := networkDetail(server, "", "system", ""); detail != "" {
		t.Fatalf("unexpected detail for non-network failure: %q", detail)
	}
}

func TestBodyPreviewKeepsFirstHundredCharacters(t *testing.T) {
	long := strings.Repeat("网", bodyPreviewLimit+50)
	preview := bodyPreview([]byte(long))
	if runes := []rune(preview); len(runes) != bodyPreviewLimit {
		t.Fatalf("preview must be %d characters, got %d", bodyPreviewLimit, len(runes))
	}
	// 换行、制表与其它控制字符压成空格，保证一条日志只占一行。
	if got := bodyPreview([]byte("<html>\n\tgateway\r\ndenied\u0007</html>")); got != "<html> gateway denied </html>" {
		t.Fatalf("preview must be one line: %q", got)
	}
	// 连续的非 UTF-8 字节整体换成一个问号，避免日志里出现半个多字节字符。
	if got := bodyPreview([]byte{0xff, 0xfe, 'a', 'b'}); got != "?ab" {
		t.Fatalf("invalid UTF-8 must be replaced: %q", got)
	}
	if bodyPreview(nil) != "" || bodyPreview([]byte{}) != "" {
		t.Fatal("empty body must stay empty")
	}
}

func TestPreviewDetailIsOptionalAndQuoted(t *testing.T) {
	if got := previewDetail(""); got != "" {
		t.Fatalf("empty preview must add nothing: %q", got)
	}
	if got := previewDetail(`<html>denied</html>`); got != ` body=<html>denied</html>` {
		t.Fatalf("previewDetail = %q", got)
	}
	// 含空格的正文包一层引号，日志里才能看出边界。
	if got := previewDetail("access denied"); got != ` body="access denied"` {
		t.Fatalf("previewDetail with spaces = %q", got)
	}
}

func TestContentDetailSeparatesGatewayPages(t *testing.T) {
	if got := contentDetail(403, "text/html", 512); got != " content_type=text/html body_bytes=512" {
		t.Fatalf("contentDetail = %q", got)
	}
	// 带参数的类型含空格，必须包引号才不会被日志解析拆开。
	if got := contentDetail(200, "text/html; charset=utf-8", 512); got != ` content_type="text/html; charset=utf-8" body_bytes=512` {
		t.Fatalf("contentDetail with parameters = %q", got)
	}
	// 长度未知时不写 body_bytes，避免误导成空正文。
	if got := contentDetail(404, "text/plain", -1); got != " content_type=text/plain" {
		t.Fatalf("contentDetail without length = %q", got)
	}
	if got := contentDetail(0, "", 70000); got != " body_bytes=70000" {
		t.Fatalf("contentDetail without status = %q", got)
	}
}

func TestDeclaredValueShowsWhatTheServerSent(t *testing.T) {
	for _, test := range []struct {
		name  string
		value any
		want  string
	}{
		{name: "missing", value: nil, want: "missing"},
		{name: "url", value: "https://other.invalid/oauth/token", want: "https://other.invalid/oauth/token"},
		{name: "joined scopes", value: []string{"device:connect session:read"}, want: `["device:connect session:read"]`},
		{name: "wrong type", value: 7, want: "7"},
		{name: "newlines", value: "a\nb", want: "a b"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := declaredValue(test.value); got != test.want {
				t.Fatalf("declaredValue = %q, want %q", got, test.want)
			}
		})
	}
}
