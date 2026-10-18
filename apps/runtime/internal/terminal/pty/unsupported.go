//go:build !darwin && !linux && !windows

// [INPUT]: 依赖编译目标；没有可用的平台 PTY 实现。
// [OUTPUT]: 提供显式不可用的 Backend。
// [POS]: 平台边界；不降级为没有终端语义的普通进程管道。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import "context"

type unsupportedBackend struct{}

func New(_ string) Backend                                                { return unsupportedBackend{} }
func (unsupportedBackend) Name() string                                   { return "unsupported" }
func (unsupportedBackend) Available() error                               { return ErrUnavailable }
func (unsupportedBackend) Start(context.Context, Config) (Process, error) { return nil, ErrUnavailable }
