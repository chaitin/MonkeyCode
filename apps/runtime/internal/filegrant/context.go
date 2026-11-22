// [INPUT]: 依赖已授权访问上下文和设备文件引用。
// [OUTPUT]: 定义文件授权提供方、链接结果与私有 context 传递。
// [POS]: 隧道身份与文件业务的接缝；普通客户端不能通过 RPC 参数注入提供方。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filegrant

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
)

type Link struct {
	FileRef   device.FileRef `json:"fileRef"`
	URL       string         `json:"url"`
	ExpiresAt string         `json:"expires_at"`
	ExpiresIn uint64         `json:"expires_in"`
	// Size / MtimeMs 让客户端在下载前就能判断「本地这份是不是同一版」。
	// 客户端据此做缓存键（账号+机器+路径+大小+修改时间），避免重复传输。
	// 视为提示而非契约：缺失时客户端退化成每次都下载。
	Size    int64 `json:"size,omitempty"`
	MtimeMs int64 `json:"mtimeMs,omitempty"`
}

type Provider interface {
	Available() bool
	Link(context.Context, *access.Context, device.FileRef, string) (Link, error)
	Verify(context.Context, *access.Context, string, string, string) (Claims, error)
}
type providerKey struct{}

func WithProvider(ctx context.Context, provider Provider) context.Context {
	return context.WithValue(ctx, providerKey{}, provider)
}
func FromContext(ctx context.Context) Provider {
	value, _ := ctx.Value(providerKey{}).(Provider)
	return value
}
