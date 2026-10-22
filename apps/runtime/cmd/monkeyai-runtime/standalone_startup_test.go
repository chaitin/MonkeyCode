// [INPUT]: 依赖真实 standalone 子进程、可延迟的设备证明和既有中转替身。
// [OUTPUT]: 验证首次绑定前不申请调用密钥或上报设备，绑定后自动继续，退出不等待绑定。
// [POS]: 独立启动时序回归；不连接 Desktop，不用重新打开页面触发重试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestStandaloneWaitsForDeviceBinding(t *testing.T) {
	for _, test := range []struct {
		name                         string
		stopBeforeBinding, stallData bool
	}{
		{name: "automatically continues after binding"},
		{name: "stop cancels pending business requests", stopBeforeBinding: true},
		{name: "data attachment does not block business requests", stallData: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newStandaloneFixture(t)
			proofGate, proofRequested := make(chan struct{}), make(chan struct{})
			var release, arrived sync.Once
			t.Cleanup(func() { release.Do(func() { close(proofGate) }) })
			premature := make(chan string, 8)
			keyCreated, deviceRegistered := make(chan struct{}, 1), make(chan struct{}, 1)
			f.mu.Lock()
			f.beforeHTTP = func(w http.ResponseWriter, r *http.Request) bool {
				if test.stallData && r.URL.Path == "/api/v1/endpoint-bridge" && r.URL.Query().Get("channel_kind") == "data" {
					<-r.Context().Done()
					return true
				}
				if r.URL.Path == "/api/v1/endpoint-bridge" && r.URL.Query().Get("channel_kind") == "control" {
					arrived.Do(func() { close(proofRequested) })
					select {
					case <-proofGate:
					case <-r.Context().Done():
						return true
					}
				}
				f.mu.Lock()
				machine := f.machine
				f.mu.Unlock()
				keyRequest := r.URL.Path == "/api/v1/api-keys" && r.Method == "POST"
				deviceRequest := machine != "" && r.URL.Path == "/api/v1/endpoints/"+machine && r.Method == "PUT"
				if !keyRequest && !deviceRequest {
					return false
				}
				// 与服务端一致：OAuth 已兑换不代表授权族已经通过设备私钥证明。
				request := httptest.NewRequest("GET", "/api/v1/endpoints", nil)
				request.Header.Set("Authorization", "Bearer "+f.publisher)
				recorder := httptest.NewRecorder()
				f.relay.ServeHTTP(recorder, request)
				if !bytes.Contains(recorder.Body.Bytes(), []byte(`"machine_id":"`+machine+`"`)) {
					select {
					case premature <- r.Method + " " + r.URL.Path:
					default:
					}
					w.WriteHeader(http.StatusForbidden)
					_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "permission_denied", "message": "独立执行授权只能访问本机执行接口"}})
					return true
				}
				if keyRequest {
					select {
					case keyCreated <- struct{}{}:
					default:
					}
					return false
				}
				select {
				case deviceRegistered <- struct{}{}:
				default:
				}
				_, _ = w.Write([]byte("{}"))
				return true
			}
			f.mu.Unlock()
			root := filepath.Join(t.TempDir(), "standalone")
			login := startRuntimeChild(t, "login", "--device-code", "--state-dir", root, "--server", f.http.URL)
			login.event(t, "done")
			login.wait(t, true)
			executable, _ := os.Executable()
			child := startRuntimeChild(t, "serve", "--state-dir", root, "--engine-bin", executable)
			child.event(t, "ready")
			select {
			case <-proofRequested:
			case <-time.After(5 * time.Second):
				t.Fatal("device proof did not start")
			}
			select {
			case request := <-premature:
				t.Fatal("business request preceded device proof:", request)
			case <-time.After(200 * time.Millisecond):
			}
			if !test.stopBeforeBinding {
				release.Do(func() { close(proofGate) })
				for name, completed := range map[string]<-chan struct{}{"gateway key": keyCreated, "device registration": deviceRegistered} {
					select {
					case <-completed:
					case <-time.After(5 * time.Second):
						t.Fatal("binding did not automatically resume", name)
					}
				}
			}
			child.stop(t)
		})
	}
}
