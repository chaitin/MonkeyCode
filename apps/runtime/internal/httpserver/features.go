// [INPUT]: 依赖当前执行端 endpoint 已校验的功能快照。
// [OUTPUT]: 将传输能力绑定到请求 context，供 initialize 与业务方法判断。
// [POS]: 功能协商边界；功能位不授予访问权限，也不读取可变全局发现结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import "context"

const TerminalPath = "/terminal"
const TerminalSubprotocol = "monkeyai.terminal.v1"

type Features struct{ Terminal bool }
type featuresKey struct{}

func WithFeatures(ctx context.Context, features Features) context.Context {
	return context.WithValue(ctx, featuresKey{}, features)
}
func FeaturesFromContext(ctx context.Context) Features {
	features, _ := ctx.Value(featuresKey{}).(Features)
	return features
}
