// [INPUT]: 依赖控制面 API、真实 HTTP 服务与可注入的网络传输。
// [OUTPUT]: 验证连接失败、包装超时、取消、401 恢复与发现请求的诊断；区分系统错误码，拒绝凭据与错误原文外泄。
// [POS]: 控制面网络诊断回归；Windows 错误码使用传输替身，实际连接使用回环服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"testing/synctest"
	"time"
)

func TestFetchNetworkDiagnosticsExcludeCredentialsAndErrorText(t *testing.T) {
	nativeTimeoutReason := "connection_error"
	if runtime.GOOS == "windows" {
		nativeTimeoutReason = "timeout"
	}
	for _, test := range []struct {
		name   string
		cause  error
		detail string
	}{
		{"canceled", context.Canceled, "reason=canceled"},
		{"deadline", context.DeadlineExceeded, "reason=timeout"},
		{"socket deadline", os.ErrDeadlineExceeded, "reason=timeout"},
		{"wrapped socket deadline", fmt.Errorf("SECRET: %w", os.ErrDeadlineExceeded), "reason=timeout"},
		{"joined socket deadline", errors.Join(errors.New("SECRET"), fmt.Errorf("SECRET: %w", os.ErrDeadlineExceeded)), "reason=timeout"},
		{"dns timeout", &net.DNSError{Err: "SECRET", Name: "SECRET", IsTimeout: true}, "reason=timeout"},
		{"wrapped dns timeout", fmt.Errorf("SECRET: %w", &net.DNSError{Err: "SECRET", Name: "SECRET", IsTimeout: true}), "reason=timeout"},
		{"wrapped system timeout", fmt.Errorf("SECRET: %w", &net.OpError{Op: "dial", Net: "tcp", Err: &os.SyscallError{Syscall: "SECRET", Err: syscall.ETIMEDOUT}}), fmt.Sprintf("reason=timeout operation=dial errno=%d", syscall.ETIMEDOUT)},
		{"dns", &net.DNSError{Err: "SECRET", Name: "SECRET"}, "reason=dns_error"},
		{"certificate", &tls.CertificateVerificationError{Err: errors.New("SECRET")}, "reason=certificate_error"},
		{"eof", io.EOF, "reason=connection_closed"},
		{"truncated", io.ErrUnexpectedEOF, "reason=connection_closed"},
		{"windows refused", &net.OpError{Op: "dial", Net: "tcp", Err: &os.SyscallError{Syscall: "connectex", Err: syscall.Errno(10061)}}, "reason=connection_error operation=dial errno=10061"},
		{"windows denied", &net.OpError{Op: "dial", Net: "tcp", Err: &os.SyscallError{Syscall: "connectex", Err: syscall.Errno(10013)}}, "reason=connection_error operation=dial errno=10013"},
		{"proxy", &net.OpError{Op: "proxyconnect", Net: "tcp", Err: syscall.Errno(10061)}, "reason=connection_error operation=proxyconnect errno=10061"},
		{"windows socket timeout", &net.OpError{Op: "proxyconnect", Net: "tcp", Err: syscall.Errno(10060)}, "reason=" + nativeTimeoutReason + " operation=proxyconnect errno=10060"},
		{"windows semaphore timeout", &net.OpError{Op: "read", Net: "tcp", Err: syscall.Errno(121)}, "reason=" + nativeTimeoutReason + " operation=read errno=121"},
		{"windows operation timeout", &net.OpError{Op: "write", Net: "tcp", Err: syscall.Errno(1460)}, "reason=" + nativeTimeoutReason + " operation=write errno=1460"},
		{"unknown operation", &net.OpError{Op: "SECRET", Net: "SECRET", Err: errors.New("SECRET")}, "reason=connection_error"},
		{"unknown", errors.New("SECRET Authorization: Bearer SECRET\nproxy=http://SECRET:SECRET@proxy.invalid/?token=SECRET"), "reason=transport_error"},
	} {
		t.Run(test.name, func(t *testing.T) {
			api := New("http://SECRET:SECRET@server.invalid", func(context.Context) (string, error) { return "SECRET", nil })
			defer api.Stop()
			var lines []string
			api.Log = func(line string) { lines = append(lines, line) }
			requests := 0
			api.client.Transport = lifecycleTransport(func(r *http.Request) (*http.Response, error) {
				requests++
				if r.Header.Get("Authorization") != "Bearer SECRET" {
					t.Fatal("request lost its authorization")
				}
				return nil, &url.Error{Op: "GET", URL: "http://SECRET:SECRET@proxy.invalid/?token=SECRET", Err: test.cause}
			})
			_, err := api.Fetch(t.Context(), "/api/v1/models?key=SECRET", RequestOptions{Headers: http.Header{"X-Test-Secret": {"SECRET"}}})
			var failure *Error
			if !errors.As(err, &failure) || failure.Status != 0 || failure.Code != "" || failure.Message != "GET http://server.invalid/api/v1/models: network request failed" {
				t.Fatalf("public failure contract changed: %#v", err)
			}
			if requests != 1 || len(lines) != 1 || !strings.Contains(lines[0], test.detail+" elapsed_ms=") {
				t.Fatalf("diagnostic missing or request repeated: requests=%d logs=%q", requests, lines)
			}
			for _, output := range []string{failure.Message, failure.Detail, lines[0]} {
				for _, forbidden := range []string{"SECRET", "\n", "\t", "proxy.invalid", "?key=", "?token="} {
					if strings.Contains(output, forbidden) {
						t.Fatalf("diagnostic leaked %q: %q", forbidden, output)
					}
				}
			}
		})
	}
}

func TestFetchLogsRealConnectionRefusal(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	var line string
	api.Log = func(value string) { line = value }
	_, err := api.Fetch(t.Context(), "/api/v1/models", RequestOptions{})
	if !IsStatus(err, 0) || !strings.Contains(line, "reason=connection_error operation=dial errno=") {
		t.Fatalf("connection refusal was not diagnosed: %v %q", err, line)
	}
}

func TestFetchLogsResponseTimeoutAndCancellation(t *testing.T) {
	for _, canceled := range []bool{false, true} {
		name := "timeout"
		if canceled {
			name = "canceled"
		}
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if canceled {
					cancel()
				}
				<-r.Context().Done()
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			var line string
			api.Log = func(value string) { line = value }
			options := RequestOptions{}
			if !canceled {
				options.Timeout = 100 * time.Millisecond
			}
			_, err := api.Fetch(ctx, "/api/v1/models", options)
			if !IsStatus(err, 0) || !strings.Contains(line, "reason="+name+" elapsed_ms=") {
				t.Fatalf("response failure was not diagnosed: %v %q", err, line)
			}
		})
	}
}

func TestFetchLogsConnectionClosedBeforeResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		connection, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		connection.Close()
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	var line string
	api.Log = func(value string) { line = value }
	_, err := api.Fetch(t.Context(), "/api/v1/models", RequestOptions{})
	if !IsStatus(err, 0) || !strings.Contains(line, "reason=connection_closed elapsed_ms=") {
		t.Fatalf("early close was not diagnosed: %v %q", err, line)
	}
}

func TestDiscoverRuntimeLogsNetworkDiagnosisWithoutErrorText(t *testing.T) {
	api := New("http://server.invalid", func(context.Context) (string, error) { t.Fatal("public discovery requested a token"); return "", nil })
	defer api.Stop()
	var lines []string
	api.Log = func(value string) { lines = append(lines, value) }
	api.client.Transport = lifecycleTransport(func(*http.Request) (*http.Response, error) {
		return nil, &url.Error{URL: "http://SECRET:SECRET@server.invalid/?token=SECRET", Err: context.DeadlineExceeded}
	})
	_, err := api.DiscoverRuntime(t.Context())
	if !IsStatus(err, 0) || err.Error() != "runtime discovery: network request failed" || len(lines) != 1 || !strings.Contains(lines[0], "reason=timeout elapsed_ms=") || strings.Contains(lines[0], "SECRET") {
		t.Fatalf("discovery failure was not safely diagnosed: %v %q", err, lines)
	}
}

func TestFetchLogsParentDeadlineDuring401Recovery(t *testing.T) {
	for _, stage := range []string{"body_close", "token_recovery"} {
		t.Run(stage, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				api := New("http://server.invalid", func(context.Context) (string, error) { return "old", nil })
				defer api.Stop()
				var line string
				api.Log = func(value string) { line = value }
				recoveries := 0
				api.Rejected = func(ctx context.Context, _ string) (string, error) {
					recoveries++
					<-ctx.Done()
					return "", errors.New("SECRET recovery details")
				}
				api.client.Transport = lifecycleTransport(func(r *http.Request) (*http.Response, error) {
					var body io.ReadCloser = io.NopCloser(strings.NewReader("SECRET server body"))
					if stage == "body_close" {
						resume := make(chan struct{})
						go func() { <-ctx.Done(); close(resume) }()
						body = &lifecycleCloseBarrier{ReadCloser: body, entered: make(chan struct{}), resume: resume}
					}
					return &http.Response{StatusCode: http.StatusUnauthorized, Header: make(http.Header), Body: body, Request: r}, nil
				})
				_, err := api.Fetch(ctx, "/api/v1/models", RequestOptions{})
				if !IsStatus(err, 0) || !strings.HasSuffix(line, "reason=timeout elapsed_ms=1000") || strings.Contains(line, "SECRET") {
					t.Fatalf("request cleanup hid the parent deadline: %v %q", err, line)
				}
				wantRecoveries := 0
				if stage == "token_recovery" {
					wantRecoveries = 1
				}
				if recoveries != wantRecoveries {
					t.Fatalf("recovery ran after cancellation: %d", recoveries)
				}
			})
		})
	}
}
