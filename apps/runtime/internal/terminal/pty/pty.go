// [INPUT]: 依赖调用方提供的目标工作目录、shell 参数、环境和生命周期 context。
// [OUTPUT]: 提供 Backend、Process、Config 及平台共享尺寸与关闭预算。
// [POS]: 终端进程边界；不接收网络、账号或执行设备选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"io"
	"os"
	"time"
)

const (
	CloseTimeout = 3 * time.Second
	WriteTimeout = 5 * time.Second
	MaxCols      = 500
	MaxRows      = 300
)

var (
	ErrUnavailable = errors.New("terminal_unavailable")
	ErrSize        = errors.New("invalid_terminal_size")
	ErrCleanup     = errors.New("terminal_cleanup_failed")
)

type Size struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}

func (s Size) Valid() bool {
	return s.Cols >= 2 && s.Cols <= MaxCols && s.Rows >= 1 && s.Rows <= MaxRows
}

type Config struct {
	Shell string
	Args  []string
	Cwd   string
	Env   []string
	Size  Size
}

func (c Config) validate() error {
	if !c.Size.Valid() {
		return ErrSize
	}
	if c.Shell == "" || c.Cwd == "" {
		return ErrUnavailable
	}
	info, err := os.Stat(c.Cwd)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("terminal working directory is not a directory")
	}
	return nil
}

// Backend 的路径及选择只能由 runtime 装配；renderer 不决定后端或随包 DLL。
// Start 可同时返回进程与错误，表示部分创建后回收尚未确认；调用方必须保留并继续 Close。
type Backend interface {
	Name() string
	Available() error
	Start(context.Context, Config) (Process, error)
}

// Write 由唯一写入器串行调用；取消写入不关闭 PTY，Close 才结束进程。
// Wait 可重复查询退出结果；只有 Close 确认后才能释放活动进程配额。
type Process interface {
	io.Reader
	Write(context.Context, []byte) (int, error)
	Resize(Size) error
	Wait() (int, error)
	Close(context.Context) error
}
