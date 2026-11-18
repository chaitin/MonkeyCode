// [INPUT]: 依赖真实 standalone 子进程、可延迟的设备证明和既有中转替身。
// [OUTPUT]: 验证远程握手不可用时会话与轮次仍上传。设备资料与调用密钥等待首次证明。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestStandaloneReportsWithoutBridgeOrReportScope(t *testing.T) {
	f := newStandaloneFixture(t)
	root := filepath.Join(t.TempDir(), "standalone")
	login := startRuntimeChild(t, "login", "--device-code", "--state-dir", root, "--server", f.http.URL)
	login.event(t, "done")
	login.wait(t, true)
	i, err := installation.Read(root)
	if err != nil {
		t.Fatal(err)
	}
	account, err := i.ActiveAccount()
	if err != nil {
		t.Fatal(err)
	}
	seed, err := reporting.New(reporting.Options{ProfileDir: i.DataDir(account), Device: reporting.Device{MachineID: i.MachineID, ClientType: "runtime"}})
	if err != nil {
		t.Fatal(err)
	}
	defer seed.Stop()
	id := uuid.NewString()
	if err := seed.Begin(reporting.Begin{Info: &store.SessionInfo{ID: id, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano)}, Transient: true}); err != nil {
		t.Fatal(err)
	}
	if err := seed.Finish(id, &engine.TurnStopped{SessionID: id, StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/sessions/" + id
	uploaded := make(chan string, 4)
	f.mu.Lock()
	scope := f.scope
	f.beforeHTTP = func(w http.ResponseWriter, r *http.Request) bool {
		switch r.URL.Path {
		case "/api/v1/endpoint-bridge":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/api/v1/settings":
			_, _ = w.Write([]byte(`{"settings":{"session_reporting":{"enabled":true}}}`))
		case path, path + "/turns":
			if r.Header.Get("Authorization") != "Bearer "+f.publisher || r.Header.Get("X-MAI-Machine-ID") != i.MachineID {
				t.Error("report missing authenticated account or host")
				w.WriteHeader(http.StatusUnauthorized)
				return true
			}
			if r.URL.Path == path && r.Method == http.MethodPut {
				var metadata reporting.Session
				if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
					t.Error(err)
				}
				_ = json.NewEncoder(w).Encode(map[string]int64{"state_seq": metadata.StateSeq, "acked_turn": 0})
			} else if r.URL.Path == path+"/turns" && r.Method == http.MethodPost {
				_, _ = w.Write([]byte(`{"acked_turn":1}`))
			} else {
				w.WriteHeader(http.StatusMethodNotAllowed)
				return true
			}
			uploaded <- r.Method
		default:
			return false
		}
		return true
	}
	f.mu.Unlock()
	if scope != "device:bind device:publish" {
		t.Fatalf("expected the device grant without a reporting scope, got %q", scope)
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child := startRuntimeChild(t, "serve", "--state-dir", root, "--engine-bin", executable)
	defer child.stop(t)
	child.event(t, "ready")
	for _, want := range []string{http.MethodPut, http.MethodPost} {
		select {
		case got := <-uploaded:
			if got != want {
				t.Fatalf("report request %s, want %s", got, want)
			}
		case <-time.After(8 * time.Second):
			t.Fatalf("report %s waited for remote publication", want)
		}
	}
}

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
