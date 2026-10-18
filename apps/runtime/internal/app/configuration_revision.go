// [INPUT]: 依赖 ACP 扩展元数据、访问身份与安全整数边界。
// [OUTPUT]: 解析会话配置版本条件；远程写入必须提供观察到的版本。
// [POS]: 配置变更的协议边界，版本比较由会话串行锁内完成。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"math"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func configurationRevision(ctx context.Context, p params) (*uint64, error) {
	meta, ok := p["_meta"].(map[string]any)
	if p["_meta"] != nil && !ok {
		return nil, jsonrpc.InvalidParams("invalid__meta")
	}
	raw, present := meta["expectedRevision"]
	if !present {
		if access.FromContext(ctx) != nil {
			return nil, jsonrpc.InvalidParams("configuration_version_required")
		}
		return nil, nil
	}
	value, ok := raw.(float64)
	if !ok || value < 0 || value > float64(tunnel.MaxSafeInteger) || math.Trunc(value) != value {
		return nil, jsonrpc.InvalidParams("invalid_expectedRevision")
	}
	revision := uint64(value)
	return &revision, nil
}
