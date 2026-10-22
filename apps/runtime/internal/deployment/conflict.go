// [INPUT]: 依赖安装文件校验提供的固定路径与说明。
// [OUTPUT]: 提供可追溯的安装冲突，保留 ErrConflict 的错误分类。
// [POS]: 部署诊断边界；只记录失败条件，不包含文件内容或凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import "fmt"

type ConflictError struct {
	Path   string
	Detail string
}

func (e *ConflictError) Error() string {
	return fmt.Sprintf("%s: %s (%s)", ErrConflict, e.Detail, e.Path)
}

func (*ConflictError) Unwrap() error { return ErrConflict }

func conflict(path, detail string) error {
	return &ConflictError{Path: path, Detail: detail}
}
