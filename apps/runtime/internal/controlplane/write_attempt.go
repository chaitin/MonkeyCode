// [INPUT]: 依赖请求 context 与原子状态。
// [OUTPUT]: 记录变更请求是否已尝试发送，结合 HTTP 状态区分确定失败与结果未知。
// [POS]: 资源持久操作的传输证据；不记录正文、凭据或服务端返回内容。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
)

type writeAttemptKey struct{}
type WriteAttempt struct{ sent atomic.Bool }

func TrackWriteAttempt(ctx context.Context) (context.Context, *WriteAttempt) {
	attempt := &WriteAttempt{}
	return context.WithValue(ctx, writeAttemptKey{}, attempt), attempt
}
func (a *WriteAttempt) Sent() bool { return a.sent.Load() }

// 请求已发出时，只有明确的客户端拒绝能排除服务端已经保存的可能。
func (a *WriteAttempt) OutcomeUnknown(err error) bool {
	var failure *Error
	return err != nil && a.Sent() && !(errors.As(err, &failure) && failure.Status >= 400 && failure.Status < 500 && failure.Status != http.StatusRequestTimeout)
}

func markWriteAttempt(ctx context.Context, method string) {
	if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
		return
	}
	if attempt, ok := ctx.Value(writeAttemptKey{}).(*WriteAttempt); ok {
		attempt.sent.Store(true)
	}
}
