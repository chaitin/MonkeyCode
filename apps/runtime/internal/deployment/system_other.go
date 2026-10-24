//go:build !linux

// [INPUT]: 依赖安装流程的 System 接口。
// [OUTPUT]: 非 Linux 系统明确拒绝安装、服务探测与安装版前台启动。
// [POS]: 保留 Desktop 各平台编译；不将 Linux 安装约定套到其他系统。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"context"
	"encoding/json"
	"errors"
)

type unsupportedSystem struct{}

func newSystem(Paths) System                          { return unsupportedSystem{} }
func (unsupportedSystem) Check(context.Context) error { return errors.New("linux_server_required") }
func (s unsupportedSystem) ServiceAvailable(ctx context.Context) (bool, error) {
	return false, s.Check(ctx)
}
func (s unsupportedSystem) Account(ctx context.Context, _ string, _ *Account) (Account, error) {
	return Account{}, s.Check(ctx)
}
func (s unsupportedSystem) Service(ctx context.Context, _ string) (string, error) {
	return "", s.Check(ctx)
}
func (s unsupportedSystem) Run(ctx context.Context, _ Account, _ string, _ []string, _ map[string]string, _ Emit) (json.RawMessage, error) {
	return nil, s.Check(ctx)
}
func (s unsupportedSystem) Foreground(ctx context.Context, _ Account, _ string, _ []string, _ map[string]string) error {
	return s.Check(ctx)
}
