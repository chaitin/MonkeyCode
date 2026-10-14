//go:build !windows

package main

import "errors"

// DPAPI 是 Windows 的接口，其它平台没有对应能力。这个文件只为让模块在 macOS/Linux 上能编译、能跑测试
// （也不会被 scripts/dpapi.mjs 编成随包程序）。
func unprotectData([]byte) ([]byte, error) {
	return nil, errors.New("DPAPI is only available on Windows")
}
