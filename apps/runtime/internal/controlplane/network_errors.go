// [INPUT]: 依赖标准库错误链、平台超时错误码与请求起始时间。
// [OUTPUT]: 为 API 请求和远程能力发现生成固定网络诊断字段，沿 API.Log 写入失败日志。
// [POS]: 控制面传输的诊断边界；只读取错误类型和数字，不输出可能含凭据的错误原文。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"syscall"
	"time"
)

// networkFailure 保留既有界面错误与 Status 0，诊断细节只交给日志。
func (a *API) networkFailure(message string, cause error, started time.Time) *Error {
	failure := &Error{Message: message, Detail: fmt.Sprintf("%s elapsed_ms=%d", networkFailureDetail(cause), time.Since(started).Milliseconds())}
	a.logFailure(failure)
	return failure
}

func networkFailureDetail(cause error) string {
	var dns *net.DNSError
	var certificate *tls.CertificateVerificationError
	var operation *net.OpError
	reason := "transport_error"
	switch {
	case errors.Is(cause, context.Canceled):
		reason = "canceled"
	case errors.Is(cause, context.DeadlineExceeded), nativeNetworkTimeout(cause), networkTimeout(cause):
		reason = "timeout"
	case errors.As(cause, &dns):
		reason = "dns_error"
	case errors.As(cause, &certificate):
		reason = "certificate_error"
	case errors.Is(cause, io.EOF), errors.Is(cause, io.ErrUnexpectedEOF):
		reason = "connection_closed"
	case errors.As(cause, &operation):
		reason = "connection_error"
	}
	detail := "reason=" + reason
	if errors.As(cause, &operation) {
		// Op 只允许标准操作名；地址、代理凭据和任意错误文本均不进入日志。
		switch operation.Op {
		case "dial", "read", "write", "proxyconnect":
			detail += " operation=" + operation.Op
		}
	}
	var errno syscall.Errno
	if errors.As(cause, &errno) {
		// 保留 Windows WSA 错误码，避免依赖系统语言或混用 Unix 编号。
		detail += fmt.Sprintf(" errno=%d", errno)
	}
	return detail
}

// networkTimeout 穿透包装与合并错误；外层 url.Error 的 Timeout 不会继续解包普通包装。
func networkTimeout(cause error) bool {
	if timeout, ok := cause.(interface{ Timeout() bool }); ok && timeout.Timeout() {
		return true
	}
	switch wrapped := cause.(type) {
	case interface{ Unwrap() error }:
		return networkTimeout(wrapped.Unwrap())
	case interface{ Unwrap() []error }:
		for _, inner := range wrapped.Unwrap() {
			if networkTimeout(inner) {
				return true
			}
		}
	}
	return false
}
