// [INPUT]: 依赖 Go 运行时的 goroutine 调用栈及启动计时器。
// [OUTPUT]: 启动超过 5 秒、30 秒时向 stderr 记录 runRuntime 所在调用栈的函数名和行号。
// [POS]: CLI 的就绪握手诊断。只在慢启动上采样，不读取函数参数或用户文件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

func watchRuntimeStartup() func() {
	start := time.Now()
	var stopped atomic.Bool
	report := func() {
		if stopped.Load() {
			return
		}
		elapsed := time.Since(start).Milliseconds()
		// 采样本身也可能等 Go 调度，先留下计时器已触发的证据。
		logf("startup: sampling startup stack elapsed_ms=%d", elapsed)
		stack := runtimeStartupStack()
		if !stopped.Load() {
			if stack == "" {
				stack = "unavailable"
			}
			logf("startup: pending elapsed_ms=%d stack=%s", elapsed, stack)
		}
	}
	first := time.AfterFunc(5*time.Second, report)
	second := time.AfterFunc(30*time.Second, report)
	return func() {
		stopped.Store(true)
		first.Stop()
		second.Stop()
	}
}

func runtimeStartupStack() string {
	// Profile 只给程序计数器。按入口函数选出启动协程，避免把后台设备登记误认为阻塞点。
	records := make([]runtime.StackRecord, runtime.NumGoroutine()+16)
	n, ok := runtime.GoroutineProfile(records)
	if !ok {
		records = make([]runtime.StackRecord, n+16)
		if n, ok = runtime.GoroutineProfile(records); !ok {
			return ""
		}
	}
	for _, record := range records[:n] {
		var stack []string
		frames := runtime.CallersFrames(record.Stack())
		for {
			frame, more := frames.Next()
			name := strings.TrimPrefix(frame.Function, "github.com/chaitin/MonkeyAI/runtime/internal/")
			stack = append(stack, name+":"+strconv.Itoa(frame.Line))
			if strings.HasSuffix(frame.Function, ".runRuntime") {
				return strings.Join(stack, " <- ")
			}
			if !more {
				break
			}
		}
	}
	return ""
}
