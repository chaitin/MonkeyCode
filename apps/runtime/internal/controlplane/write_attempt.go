// [INPUT]: 依赖请求 context 与原子状态。
// [OUTPUT]: 标记控制面变更是否已尝试发出，用于区分验证失败与结果未知。
// [POS]: 资源持久操作的传输证据；不记录正文、凭据或服务端返回内容。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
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
func markWriteAttempt(ctx context.Context, method string) {
	if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
		return
	}
	if attempt, ok := ctx.Value(writeAttemptKey{}).(*WriteAttempt); ok {
		attempt.sent.Store(true)
	}
}
