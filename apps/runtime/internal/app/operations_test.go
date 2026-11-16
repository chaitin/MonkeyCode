// [INPUT]: 依赖真实操作服务、签名访问租约和 ACP 传输替身。
// [OUTPUT]: 验证操作能力协商、受限查询、参数校验及本机旧身份路径。
// [POS]: 持久操作的应用路由与远程权限回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/google/uuid"
)

func TestRemoteOperationQueryUsesItsVerifiedDeviceAndAdvertisedMethods(t *testing.T) {
	a, authorization, revoke := remoteAppFixture(t, access.SessionRead)
	a.operations = operation.New(t.TempDir(), a.opts.UserID)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		a.operations.Close(ctx)
	})
	a.registerOperations()
	target := authorization.Authority().Identity()
	digest, _ := operation.Digest(map[string]any{"cwd": "/fixture"})
	request := operation.Request{OperationID: uuid.NewString(), Method: "session/new", Target: target, Digest: digest}
	if _, err := a.operations.Execute(context.Background(), request, func(_ context.Context, attempt *operation.Attempt) (any, error) {
		if err := attempt.BindSession("existing-session"); err != nil {
			return nil, err
		}
		return map[string]any{"sessionId": "existing-session"}, nil
	}); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	initialized := wire.call(t, "initialize", map[string]any{"protocolVersion": 1})
	if initialized.Error != nil {
		t.Fatal(initialized.Error)
	}
	var handshake struct {
		Agent struct {
			Meta struct {
				Operations struct {
					Version      int      `json:"version"`
					Methods      []string `json:"methods"`
					QueueActions []string `json:"queueActions"`
				} `json:"operations"`
			} `json:"_meta"`
		} `json:"agentCapabilities"`
	}
	if err := json.Unmarshal(initialized.Result, &handshake); err != nil {
		t.Fatal(err)
	}
	if got := handshake.Agent.Meta.Operations; got.Version != 1 || len(got.Methods) != 7 || got.Methods[0] != "session/new" || got.Methods[1] != "_monkeyai/session/queue" || got.Methods[2] != "_monkeyai/session/interaction/answer" || got.Methods[3] != "session/delete" || got.Methods[4] != "_monkeyai/sessions/delete" || got.Methods[5] != "session/cancel" || got.Methods[6] != capabilityInvokeMethod || len(got.QueueActions) != 2 || got.QueueActions[0] != "add" || got.QueueActions[1] != "sendNow" {
		t.Fatalf("unsupported methods advertised: %+v", got)
	}
	reply := wire.call(t, "_monkeyai/operations/get", map[string]any{"operationId": request.OperationID})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var record operation.Record
	if err := json.Unmarshal(reply.Result, &record); err != nil {
		t.Fatal(err)
	}
	if record.State != operation.Completed || record.SessionID != "existing-session" || record.Target != target {
		t.Fatalf("wrong operation: %+v", record)
	}
	if reply := wire.call(t, "_monkeyai/operations/get", map[string]any{"operationId": "../other"}); reply.Error == nil {
		t.Fatal("invalid operation ID accepted")
	}
	if reply := wire.call(t, "_monkeyai/operations/get", map[string]any{}); reply.Error == nil {
		t.Fatal("missing operation ID accepted")
	}
	revoke()
	select {
	case <-conn.Closed():
	case <-time.After(time.Second):
		t.Fatal("revoked query connection remained open")
	}
}

func TestLocalConnectionWithoutVerifiedDeviceDoesNotAdvertiseOperations(t *testing.T) {
	a, _, _ := remoteAppFixture(t, access.SessionRead)
	a.operations = operation.New(t.TempDir(), a.opts.UserID)
	defer a.operations.Close(context.Background())
	if a.operationCapabilities(context.Background()) != nil {
		t.Fatal("legacy local identity advertised remote operation support")
	}
	a.registerOperations()
	wire := newRemoteTestTransport()
	conn := a.Connect(context.Background(), wire, true)
	defer conn.Close()
	if reply := wire.call(t, "_monkeyai/operations/get", map[string]any{"operationId": uuid.NewString()}); reply.Error == nil {
		t.Fatal("unverified device queried operation records")
	}
}
