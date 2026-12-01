// [INPUT]: 依赖真实 ACP 路由、访问租约、App 引擎启动入口和会话管理器。
// [OUTPUT]: 提供可注入引擎与模型目录的 App；引擎替身支持预分配及本机直接创建，验证断线重连与参数冲突。
// [POS]: 受理链路的共用测试装配；默认使用引擎替身，真实引擎场景显式注入本地模型服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type operationCatalog struct{}

func (operationCatalog) Models() []models.AgentModel {
	return []models.AgentModel{{ID: "fixture", Model: "fixture", Protocol: models.ChatProtocols[0], ContextWindowTokens: 8192}}
}
func (operationCatalog) Gateway() *models.Gateway {
	return &models.Gateway{BaseURL: "https://gateway.example.test"}
}
func (operationCatalog) Key() *identity.GatewayKey { return &identity.GatewayKey{APIKey: "fixture"} }
func (operationCatalog) UserID() string            { return "fixture" }

func operationApp(t *testing.T) (*App, *access.Context, string) {
	return operationAppWithExecution(t, false)
}

func operationAppWithExecution(t *testing.T, executions bool) (*App, *access.Context, string) {
	return operationAppWithScopes(t, executions, access.SessionRead, access.SessionControl)
}

func operationAppWithScopes(t *testing.T, executions bool, scopes ...string) (*App, *access.Context, string) {
	t.Helper()
	gate := filepath.Join(t.TempDir(), "create")
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	fixtureEnv := map[string]string{"MONKEYAI_TEST_OPERATION_ENGINE": gate}
	if executions {
		fixtureEnv["MONKEYAI_TEST_EXECUTION_IDS"] = "1"
	}
	a, authorization := operationAppWithEngine(t, operationCatalog{}, engine.Options{Bin: binary, Args: []string{"-test.run=^TestOperationEngineProcess$", "--"}, Env: fixtureEnv}, scopes...)
	t.Cleanup(func() {
		_ = os.WriteFile(gate, nil, 0o600)
		_ = os.WriteFile(gate+".release-message", nil, 0o600)
		_ = os.WriteFile(gate+".release-answer", nil, 0o600)
		_ = os.WriteFile(gate+".release-delete", nil, 0o600)
	})
	return a, authorization, gate
}

func operationAppWithEngine(t *testing.T, catalog models.Catalog, options engine.Options, scopes ...string) (*App, *access.Context) {
	t.Helper()
	return operationAppWithSessionDeps(t, catalog, options, nil, scopes...)
}

func operationAppWithSessionDeps(t *testing.T, catalog models.Catalog, options engine.Options, configure func(*App, *session.Deps), scopes ...string) (*App, *access.Context) {
	t.Helper()
	a, authorization, _ := remoteAppFixture(t, scopes...)
	profile := t.TempDir()
	a.opts.ProfileDir = profile
	a.local = store.NewLocalConfig(profile, make([]byte, 32), true)
	a.models = models.NewRegistry(a.local, catalog)
	var err error
	a.store, err = store.NewStore(profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	a.library = session.NewLibrary(profile, a.local, nil, func(string) {})
	options.ProfileDir = profile
	a.engine, err = engine.NewOhMyAgent(options)
	if err != nil {
		t.Fatal(err)
	}
	a.capabilities = session.NewCapabilities(session.CapabilityDeps{Registry: a.capabilityRegistry, Engine: a.engine, Alive: a.clients.Alive, Log: func(string) {}})
	deps := session.Deps{
		Engine: a.engine, Store: a.store, Library: a.library, Models: a.models, Local: a.local, ProfileDir: profile, Clients: a.clients,
		InteractionRPC: func(client session.Client) bool {
			return access.FromContext(client.Context()) != nil && a.clients.InteractionReplies(client)
		},
		APIKey: func() string { return "fixture" }, Log: func(string) {}, Closing: a.isClosing,
		EnsureEngine: a.ensureEngine,
	}
	if configure != nil {
		configure(a, &deps)
	}
	a.sessions = session.NewManager(deps)
	a.operations = operation.New(profile, a.opts.UserID)
	a.registerOperations()
	a.registerSessionWrites()
	a.registerInteractionOperations()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		a.Shutdown(ctx)
	})
	return a, authorization
}

func operationReply(t *testing.T, wire *remoteTestTransport) jsonrpc.Message {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	for {
		select {
		case raw := <-wire.out:
			var reply jsonrpc.Message
			if err := json.Unmarshal(raw, &reply); err != nil {
				t.Fatal(err)
			}
			if reply.Method == "" && len(reply.ID) > 0 {
				return reply
			}
		case <-deadline.C:
			t.Fatal("no operation RPC reply")
			return jsonrpc.Message{}
		}
	}
}

func TestOperationCreationSurvivesACPDisconnectAndReturnsOriginalSession(t *testing.T) {
	a, authorization, gate := operationApp(t)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	id := uuid.NewString()
	params := map[string]any{"cwd": "", "mcpServers": []any{}, "_meta": map[string]any{"operationId": id, "model": "fixture"}}
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": params})
	wire.in <- request
	deadline := time.Now().Add(5 * time.Second)
	var record *operation.Record
	for {
		record, err = a.operations.Get(authorization.Authority().Identity(), id)
		if err == nil && record.SessionID != "" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("operation not accepted: %v %+v", err, record)
		}
		time.Sleep(5 * time.Millisecond)
	}
	conn.Close()
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	second := newRemoteTestTransport()
	reconnected, err := a.ConnectRemote(context.Background(), second, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer reconnected.Close()
	second.in <- request
	reply := operationReply(t, second)
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var created struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(reply.Result, &created) != nil || created.SessionID != record.SessionID {
		t.Fatalf("wrong session: %s", reply.Result)
	}
	if len(a.store.List()) != 1 {
		t.Fatal("retry created a second session")
	}
	data, err := os.ReadFile(gate + ".creates")
	if err != nil || string(data) != record.SessionID+"\n" {
		t.Fatalf("engine received repeated creation: %s %v", data, err)
	}
	query, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "_monkeyai/operations/get", "params": map[string]any{"operationId": id}})
	second.in <- query
	confirmed := operationReply(t, second)
	var result operation.Record
	if confirmed.Error != nil || json.Unmarshal(confirmed.Result, &result) != nil || result.State != operation.Completed {
		t.Fatalf("query: %s %+v", confirmed.Result, confirmed.Error)
	}
	params["cwd"] = t.TempDir()
	conflict, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 3, "method": "session/new", "params": params})
	second.in <- conflict
	if failed := operationReply(t, second); failed.Error == nil || failed.Error.Data.(map[string]any)["reason"] != "idempotency_conflict" {
		t.Fatalf("conflicting retry: %+v", failed.Error)
	}
}

func TestCreationWithoutEngineAcknowledgementStaysUnknown(t *testing.T) {
	a, authorization, gate := operationApp(t)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// 引擎收到创建请求后退出，原操作不得在重连或重试时再次执行。
	if err := os.WriteFile(gate, []byte("crash"), 0o600); err != nil {
		t.Fatal(err)
	}
	id := uuid.NewString()
	params := map[string]any{"cwd": "", "mcpServers": []any{}, "_meta": map[string]any{"operationId": id, "model": "fixture"}}
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": params})
	for range 2 {
		wire.in <- request
		if reply := operationReply(t, wire); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "outcome_unknown" {
			t.Fatalf("missing acknowledgement: %+v", reply.Error)
		}
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), id)
	if err != nil || record.State != operation.Unknown || record.SessionID == "" {
		t.Fatalf("unknown mapping: %+v %v", record, err)
	}
	data, err := os.ReadFile(gate + ".creates")
	if err != nil || string(data) != record.SessionID+"\n" {
		t.Fatalf("unconfirmed creation replayed: %s %v", data, err)
	}
}

// ---------- 隔离引擎替身 ----------
func TestOperationEngineProcess(t *testing.T) {
	gate := os.Getenv("MONKEYAI_TEST_OPERATION_ENGINE")
	if gate == "" {
		return
	}
	encoder, decoder := json.NewEncoder(os.Stdout), json.NewDecoder(os.Stdin)
	capabilities := []string{"sessionResources", "session/generate_id", "sessionDelete", "session/steer"}
	if os.Getenv("MONKEYAI_TEST_CHAT_FORK") == "1" {
		capabilities = append(capabilities, "sessionForkPrefix", "historicalChatFork")
	}
	executions := map[string]string{}
	if os.Getenv("MONKEYAI_TEST_EXECUTION_IDS") == "1" {
		capabilities = append(capabilities, "cancelExecution")
	}
	_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "system/ready", "params": map[string]any{"capabilities": capabilities}})
	for {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				SessionID           string `json:"session_id"`
				Message             string `json:"message"`
				RequestID           string `json:"request_id"`
				ExpectedExecutionID string `json:"expected_execution_id"`
				PermissionMode      string `json:"permission_mode"`
			} `json:"params"`
		}
		if decoder.Decode(&request) != nil {
			break
		}
		result := map[string]any{}
		switch request.Method {
		case "session/switchMode":
			file, err := os.OpenFile(gate+".modes", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = file.WriteString(request.Params.PermissionMode + "\n")
			_ = file.Close()
			result["permission_mode"] = request.Params.PermissionMode
		case "session/generate_id":
			result["session_id"] = uuid.NewString()
		case "session/create":
			if request.Params.SessionID == "" {
				request.Params.SessionID = uuid.NewString()
			}
			file, err := os.OpenFile(gate+".creates", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = file.WriteString(request.Params.SessionID + "\n")
			_ = file.Close()
			for {
				if data, err := os.ReadFile(gate); err == nil {
					if string(data) == "crash" {
						os.Exit(4)
					}
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			result["session_id"] = request.Params.SessionID
		case "session/sendMessage", "session/steer":
			if request.Method == "session/sendMessage" && os.Getenv("MONKEYAI_TEST_EXECUTION_IDS") == "1" {
				executions[request.Params.SessionID] = uuid.NewString()
				result["execution_id"] = executions[request.Params.SessionID]
			}
			kind := ".messages"
			if request.Method == "session/steer" {
				kind = ".steers"
			}
			file, err := os.OpenFile(gate+kind, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = file.WriteString(request.Params.Message + "\n")
			_ = file.Close()
			if request.Params.Message == "crash-message" {
				os.Exit(4)
			}
			if request.Params.Message == "held-message" {
				for {
					if _, err := os.Stat(gate + ".release-message"); err == nil {
						break
					}
					time.Sleep(5 * time.Millisecond)
				}
			}
		case "cancel":
			requests, err := os.OpenFile(gate+".cancel-requests", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = requests.WriteString(request.Params.ExpectedExecutionID + "\n")
			_ = requests.Close()
			matched := request.Params.ExpectedExecutionID != "" && executions[request.Params.SessionID] == request.Params.ExpectedExecutionID
			result["execution_id"], result["matched"], result["stopped"] = request.Params.ExpectedExecutionID, matched, matched
			if matched {
				file, err := os.OpenFile(gate+".cancels", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
				if err != nil {
					os.Exit(2)
				}
				_, _ = file.WriteString(request.Params.ExpectedExecutionID + "\n")
				_ = file.Close()
				delete(executions, request.Params.SessionID)
				_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "turn/stopped", "params": map[string]any{"session_id": request.Params.SessionID, "stop_reason": "interrupted", "execution_id": request.Params.ExpectedExecutionID}})
			}
		case "session/delete":
			file, err := os.OpenFile(gate+".deletes", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = file.WriteString(request.Params.SessionID + "\n")
			_ = file.Close()
			if _, err := os.Stat(gate + ".crash-delete"); err == nil {
				os.Exit(4)
			}
			if _, err := os.Stat(gate + ".pause-delete"); err == nil {
				for {
					if _, err := os.Stat(gate + ".release-delete"); err == nil {
						break
					}
					time.Sleep(5 * time.Millisecond)
				}
			}
			if _, err := os.Stat(gate + ".reject-delete"); err == nil {
				_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32000, "message": "delete rejected"}})
				continue
			}
		case "permission/respond", "question/respond":
			file, err := os.OpenFile(gate+".answers", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				os.Exit(2)
			}
			_, _ = file.WriteString(request.Params.RequestID + "\n")
			_ = file.Close()
			if _, err := os.Stat(gate + ".pause-answer"); err == nil {
				for {
					if _, err := os.Stat(gate + ".release-answer"); err == nil {
						break
					}
					time.Sleep(5 * time.Millisecond)
				}
			}
		}
		_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
	}
	os.Exit(0)
}
