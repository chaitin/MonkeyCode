// [INPUT]: 依赖锁定 VT 内核、最大尺寸与 Go 堆计量。
// [OUTPUT]: 报告解析吞吐、满历史重排耗时及八个状态的估算与堆峰值。
// [POS]: 终端资源探针；通过 -bench 显式运行，记录实现选择的实际成本。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package vt

import (
	"errors"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

func BenchmarkOutput(b *testing.B) {
	for _, size := range []pty.Size{{Cols: 80, Rows: 24}, {Cols: 500, Rows: 300}} {
		name := "80x24"
		if size.Cols == 500 {
			name = "500x300"
		}
		b.Run(name, func(b *testing.B) {
			e, err := New(size)
			if err != nil {
				b.Fatal(err)
			}
			defer e.Close()
			data := []byte(strings.Repeat("abcdef 中文\r\n", 1024))
			b.SetBytes(int64(len(data)))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				if _, err := e.Write(data); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func BenchmarkEightTerminalStates(b *testing.B) {
	b.Run("full_history", func(b *testing.B) { benchmarkEightStates(b, true) })
	b.Run("complex_cells", func(b *testing.B) { benchmarkEightStates(b, false) })
}

func BenchmarkFullHistoryResize(b *testing.B) {
	for range b.N {
		e, err := New(pty.Size{Cols: 500, Rows: 300})
		if err != nil {
			b.Fatal(err)
		}
		func() {
			defer e.Close()
			data := []byte(strings.Repeat(strings.Repeat("x", 500)+"\r\n", 32))
			for range (Scrollback+300)/32 + 2 {
				if _, err := e.Write(data); err != nil {
					b.Fatal(err)
				}
			}
			for i, size := range []pty.Size{{Cols: 80, Rows: 24}, {Cols: 500, Rows: 300}} {
				started := time.Now()
				if _, err := e.Resize(b.Context(), size); err != nil {
					b.Fatal(err)
				}
				metric := "shrink_ms"
				if i == 1 {
					metric = "grow_ms"
				}
				b.ReportMetric(float64(time.Since(started))/float64(time.Millisecond), metric)
			}
		}()
	}
}

func benchmarkEightStates(b *testing.B, history bool) {
	if _, err := compiled(); err != nil {
		b.Fatal(err)
	}
	for range b.N {
		runtime.GC()
		var baseline runtime.MemStats
		runtime.ReadMemStats(&baseline)
		var peak atomic.Uint64
		peak.Store(baseline.HeapAlloc)
		done, stopped := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(stopped)
			ticker := time.NewTicker(5 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-ticker.C:
					var current runtime.MemStats
					runtime.ReadMemStats(&current)
					if current.HeapAlloc > peak.Load() {
						peak.Store(current.HeapAlloc)
					}
				}
			}
		}()
		var states []*Emulator
		var estimated int64
		limited := 0
		func() {
			defer func() {
				close(done)
				<-stopped
				for _, e := range states {
					e.Close()
				}
			}()
			for range 8 {
				e, err := New(pty.Size{Cols: 500, Rows: 300})
				if err != nil {
					b.Fatal(err)
				}
				states = append(states, e)
			}
			data := []byte("\x1b[4:3m" + strings.Repeat("中e\u0301", 1024))
			iterations := 64
			if history {
				data = []byte(strings.Repeat(strings.Repeat("x", 500)+"\r\n", 32))
				iterations = (Scrollback+300)/32 + 2
			}
			for _, e := range states {
				for range iterations {
					if _, err := e.Write(data); err != nil {
						if history || !errors.Is(err, ErrProtocol) {
							b.Fatal(err)
						}
						limited++
						break
					}
				}
				if history {
					length, err := e.vm.RunString("__terminal.buffer.normal.length")
					if err != nil || length.ToInteger() != int64(Scrollback+300) {
						b.Fatalf("history not filled: %v %v", length, err)
					}
				}
				estimated += e.Memory()
			}
			var current runtime.MemStats
			runtime.GC()
			runtime.ReadMemStats(&current)
			b.ReportMetric(float64(current.HeapAlloc-baseline.HeapAlloc)/1024/1024, "live_MiB")
		}()
		b.ReportMetric(float64(peak.Load()-baseline.HeapAlloc)/1024/1024, "peak_MiB")
		b.ReportMetric(float64(estimated)/1024/1024, "state_MiB")
		b.ReportMetric(float64(limited), "limited_terminals")
	}
}
