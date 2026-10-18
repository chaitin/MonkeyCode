//go:build !windows

// [INPUT]: 依赖独立引擎进程、真实 ACP 审批入口与磁盘中的操作和交互记录。
// [OUTPUT]: 发起审批并自动回答，量测完成回执，核对唯一引擎回答与已持久完成状态。
// [POS]: 终端并发压力的业务探针；只替换引擎，不绕过审批队列或操作服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

type pressureApproval struct {
	requestID, answerID, version string
	err                          error
}
type pressureApprovals struct {
	directory, engine string
	completed         chan pressureApproval
}

func newPressureApprovals(t *testing.T) *pressureApprovals {
	t.Helper()
	p := &pressureApprovals{directory: t.TempDir(), completed: make(chan pressureApproval, 1)}
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'" }
	p.engine = filepath.Join(p.directory, "engine")
	script := "#!/bin/sh\nMONKEYAI_TEST_PRESSURE_ENGINE=" + quote(p.directory) + " exec " + quote(binary) + " -test.run=^TestPressureEngineProcess$ --\n"
	if err := os.WriteFile(p.engine, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return p
}

func (p *pressureApprovals) attach(t *testing.T, f *endpointFixture) {
	t.Helper()
	socket := f.connect(f.ticket(map[string]any{}))
	for _, request := range []struct {
		method string
		params map[string]any
	}{
		{"initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"interactionReplies": true}}}},
		{"_monkeyai/session/queue", map[string]any{"sessionId": f.sessionID, "action": "get"}},
	} {
		if result := rpc(t, socket, request.method, request.params); result["error"] != nil {
			t.Fatal(string(result["error"]))
		}
	}
	go func() {
		pending := map[string]pressureApproval{}
		finish := func(value pressureApproval) {
			select {
			case p.completed <- value:
			case <-t.Context().Done():
			}
		}
		for {
			_, data, err := socket.Read(t.Context())
			if err != nil {
				finish(pressureApproval{err: err})
				return
			}
			var frame struct {
				ID     json.RawMessage        `json:"id"`
				Method string                 `json:"method"`
				Error  json.RawMessage        `json:"error"`
				Result struct{ State string } `json:"result"`
				Params struct {
					Meta struct {
						RequestID string `json:"requestId"`
						Version   string `json:"interactionVersion"`
						Method    string `json:"answerMethod"`
					} `json:"_meta"`
				} `json:"params"`
			}
			if err := json.Unmarshal(data, &frame); err != nil {
				finish(pressureApproval{err: err})
				return
			}
			if frame.Method == "session/request_permission" {
				meta := frame.Params.Meta
				if meta.RequestID == "" || meta.Version == "" || meta.Method != "_monkeyai/session/interaction/answer" {
					finish(pressureApproval{err: fmt.Errorf("missing persistent approval contract")})
					return
				}
				answerID := uuid.NewString()
				pending[answerID] = pressureApproval{requestID: meta.RequestID, answerID: answerID, version: meta.Version}
				input := map[string]any{"sessionId": f.sessionID, "requestId": meta.RequestID, "interactionVersion": meta.Version, "answerId": answerID, "response": map[string]any{"outcome": map[string]string{"outcome": "selected", "optionId": "allow"}}, "_meta": map[string]any{"operationId": answerID}}
				body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": answerID, "method": meta.Method, "params": input})
				if err := socket.Write(t.Context(), websocket.MessageText, body); err != nil {
					finish(pressureApproval{err: err})
					return
				}
			} else if frame.Method == "" {
				var id string
				_ = json.Unmarshal(frame.ID, &id)
				if entry, found := pending[id]; found {
					delete(pending, id)
					if len(frame.Error) > 0 || frame.Result.State != "resolved" {
						entry.err = fmt.Errorf("approval not completed: %s", data)
					}
					finish(entry)
				}
			}
		}
	}()
}

func (p *pressureApprovals) measure(t *testing.T, f *endpointFixture) time.Duration {
	t.Helper()
	requestID := uuid.NewString()
	request, _ := json.Marshal(map[string]any{"session_id": f.sessionID, "request_id": requestID, "tool_call_id": requestID, "tool": "Write", "input": map[string]string{"path": "pressure.txt", "content": "pressure approval"}})
	path := filepath.Join(p.directory, requestID+".json")
	start := time.Now()
	if err := os.WriteFile(path+".tmp", request, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		t.Fatal(err)
	}
	var received pressureApproval
	select {
	case received = <-p.completed:
	case <-time.After(3 * time.Second):
		t.Fatal("persistent approval did not complete")
	}
	elapsed := time.Since(start)
	if received.err != nil || received.requestID != requestID {
		t.Fatalf("approval receipt: %+v", received)
	}
	// 新的读取器不共享 App 内存，回执到达时两个结果必须已经写入磁盘。
	operations := operation.New(f.profile, f.id.UserID)
	record, err := operations.Get(f.id, received.answerID)
	operations.Close(context.Background())
	if err != nil || record.State != operation.Completed || record.SessionID != f.sessionID {
		t.Fatalf("approval operation was not durable: %+v %v", record, err)
	}
	interaction, err := store.NewInteractions(f.profile).Get(f.sessionID, received.version)
	if err != nil || interaction.State != "resolved" || interaction.AnswerID != received.answerID {
		t.Fatalf("approval outcome was not durable: %+v %v", interaction, err)
	}
	data, err := os.ReadFile(filepath.Join(p.directory, "answers"))
	if err != nil || strings.Count(string(data), requestID+"\n") != 1 {
		t.Fatalf("engine must receive the answer once: %q %v", data, err)
	}
	return elapsed
}

// ---------- 引擎协议替身：原子触发文件只用于产生新的审批 ----------
func TestPressureEngineProcess(t *testing.T) {
	directory := os.Getenv("MONKEYAI_TEST_PRESSURE_ENGINE")
	if directory == "" {
		return
	}
	var mu sync.Mutex
	encoder := json.NewEncoder(os.Stdout)
	emit := func(value any) {
		mu.Lock()
		defer mu.Unlock()
		if encoder.Encode(value) != nil {
			os.Exit(2)
		}
	}
	emit(map[string]any{"jsonrpc": "2.0", "method": "system/ready", "params": map[string]any{"capabilities": []string{"sessionDelete"}}})
	go func() {
		for {
			files, err := filepath.Glob(filepath.Join(directory, "*.json"))
			if err != nil {
				os.Exit(3)
			}
			for _, file := range files {
				data, err := os.ReadFile(file)
				if err != nil {
					os.Exit(3)
				}
				emit(map[string]any{"jsonrpc": "2.0", "method": "permission/request", "params": json.RawMessage(data)})
				if os.Remove(file) != nil {
					os.Exit(3)
				}
			}
			time.Sleep(2 * time.Millisecond)
		}
	}()
	decoder := json.NewDecoder(os.Stdin)
	for {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				RequestID string `json:"request_id"`
				Approved  bool   `json:"approved"`
			} `json:"params"`
		}
		if decoder.Decode(&request) != nil {
			break
		}
		if request.Method == "permission/respond" {
			if !request.Params.Approved {
				os.Exit(4)
			}
			file, err := os.OpenFile(filepath.Join(directory, "answers"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
			if err != nil {
				os.Exit(3)
			}
			if _, err = file.WriteString(request.Params.RequestID + "\n"); err != nil {
				os.Exit(3)
			}
			if file.Sync() != nil || file.Close() != nil {
				os.Exit(3)
			}
		}
		emit(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": map[string]any{}})
	}
	os.Exit(0)
}
