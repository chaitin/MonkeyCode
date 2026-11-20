// [INPUT]: 依赖真实 HTTP 提供方、签名租约、能力登记与持久操作。
// [OUTPUT]: 验证大正文、去重、未知结果、会话注入及副作用前拒绝。
// [POS]: 设计持久命令回归；用提供方实际调用次数验证不重放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/google/uuid"

	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func capabilityWriteFixture(t *testing.T, handler http.HandlerFunc, scopes ...string) (*App, *access.Context) {
	t.Helper()
	a, auth, _ := remoteAppFixture(t, scopes...)
	a.operations = operation.New(t.TempDir(), a.opts.UserID)
	t.Cleanup(func() {
		ctx, stop := context.WithTimeout(context.Background(), time.Second)
		defer stop()
		a.operations.Close(ctx)
	})
	var err error
	a.store, err = store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.store.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Status: "created", Mode: "auto"}); err != nil {
		t.Fatal(err)
	}
	owner := a.Connect(context.Background(), newRemoteTestTransport(), false)
	t.Cleanup(owner.Close)
	upstream := httptest.NewServer(handler)
	t.Cleanup(upstream.Close)
	manifest := &capability.Manifest{SchemaVersion: 1, Kind: "capability", ID: "design", Version: "1"}
	manifest.Provides.MCP = []capability.MCPServer{
		{Name: "monkeyai-design", URL: upstream.URL, Tools: []string{"canvas_apply", "canvas_get"}, Remote: &capability.RemotePolicy{Version: 1, OperationServer: "monkeyai-design-write", Tools: map[string]capability.RemoteToolPolicy{
			"canvas_apply": {Revision: "canvas", Scope: "session", SessionField: "sessionId", Mode: "operation", Permissions: []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}},
			"canvas_get":   {Scope: "session", SessionField: "sessionId", Mode: "read", Permissions: []string{access.SessionRead, access.FilesRead}},
		}}},
		{Name: "monkeyai-design-write", URL: upstream.URL, Tools: []string{"canvas_apply"}, Headers: map[string]string{"Authorization": "Bearer provider-only"}},
	}
	if err = a.capabilityRegistry.Register(manifest, owner); err != nil {
		t.Fatal(err)
	}
	a.setupRemoteCapabilities()
	return a, auth
}
func writeCapabilityHTTP(t *testing.T, a *App, auth *access.Context, p map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	args := map[string]any{}
	for key, value := range p["arguments"].(map[string]any) {
		args[key] = value
	}
	if _, ok := args["sessionId"]; !ok {
		args["sessionId"] = p["sessionId"]
	}
	meta := map[string]any{"operationId": p["_meta"].(map[string]any)["operationId"]}
	for _, key := range []string{"expectedRevision", "expectedStateRevision"} {
		if value, ok := p[key]; ok {
			meta[key] = value
		}
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": meta["operationId"], "method": "tools/call", "params": map[string]any{"name": p["tool"], "arguments": args, "_meta": map[string]any{"monkeyaiOperation": meta}}})
	r := httptest.NewRequest("POST", "/cap/"+p["server"].(string)+"/mcp", bytes.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	ctx, stop := auth.Attach(r.Context())
	defer stop()
	w := httptest.NewRecorder()
	if p["tool"] == "canvas_get" {
		a.capabilityWriteHTTP(w, r.WithContext(ctx), auth)
	} else {
		a.remoteCapabilityHTTP(w, r.WithContext(ctx), auth, p["server"].(string))
	}
	return w
}
func awaitCapability(t *testing.T, a *App, auth *access.Context, p map[string]any) *operation.Record {
	t.Helper()
	id := p["_meta"].(map[string]any)["operationId"].(string)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		record, err := a.operations.Get(auth.Authority().Identity(), id)
		if err != nil {
			t.Fatal(err)
		}
		if record.State != operation.Accepted && record.State != operation.Running {
			return record
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("command did not finish")
	return nil
}

func designWriteParams() map[string]any {
	return map[string]any{"server": "monkeyai-design", "tool": "canvas_apply", "sessionId": "session", "arguments": map[string]any{"content": strings.Repeat("设计", 200000)}, "expectedRevision": float64(0), "_meta": map[string]any{"operationId": uuid.NewString()}}
}
func TestCapabilityWritesPersistAndDoNotReplayLostResponses(t *testing.T) {
	var count atomic.Int32
	var drop atomic.Bool
	a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		var call struct {
			ID     string `json:"id"`
			Params struct {
				Arguments map[string]any `json:"arguments"`
				Meta      map[string]any `json:"_meta"`
			} `json:"params"`
		}
		if json.NewDecoder(r.Body).Decode(&call) != nil || call.Params.Arguments["sessionId"] != "session" || call.Params.Meta["monkeyaiOperation"] == nil || r.Header.Get("Authorization") != "Bearer provider-only" {
			t.Error("missing trusted invocation")
		}
		if drop.Load() {
			conn, _, _ := w.(http.Hijacker).Hijack()
			_ = conn.Close()
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": map[string]any{"structuredContent": map[string]any{"result": map[string]any{"value": map[string]any{}, "canvas": true, "revision": 1}}}})
	}, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	p := designWriteParams()
	for range 2 {
		w := writeCapabilityHTTP(t, a, auth, p)
		if w.Code != 200 {
			t.Fatalf("write: %d %s", w.Code, w.Body.String())
		}
	}
	if record := awaitCapability(t, a, auth, p); record.State != operation.Completed {
		t.Fatalf("completion: %+v", record)
	}
	if count.Load() != 1 {
		t.Fatal("duplicate mutation")
	}
	p["arguments"].(map[string]any)["content"] = "changed"
	if w := writeCapabilityHTTP(t, a, auth, p); w.Code == 200 {
		t.Fatal("reused identity accepted different input")
	}
	drop.Store(true)
	p = designWriteParams()
	for range 2 {
		if w := writeCapabilityHTTP(t, a, auth, p); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		if record := awaitCapability(t, a, auth, p); record.State != operation.Unknown {
			t.Fatalf("unknown command: %+v", record)
		}
	}
	if count.Load() != 2 {
		t.Fatal("lost response was replayed")
	}
	id := p["_meta"].(map[string]any)["operationId"].(string)
	record, err := a.operations.Get(auth.Authority().Identity(), id)
	if err != nil || record.State != operation.Unknown || record.SessionID != "session" || record.Permissions == "" {
		t.Fatalf("unknown record: %+v %v", record, err)
	}
}
func TestCapabilityWritesRejectUnscopedInputsBeforeAcceptance(t *testing.T) {
	var count atomic.Int32
	a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) { count.Add(1) }, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	for _, change := range []func(map[string]any){
		func(p map[string]any) { p["arguments"].(map[string]any)["sessionId"] = "other" },
		func(p map[string]any) { p["arguments"].(map[string]any)["_meta"] = map[string]any{} },
		func(p map[string]any) { p["sessionId"] = "missing" },
		func(p map[string]any) { p["tool"] = "canvas_get" },
		func(p map[string]any) { p["server"] = "monkeyai-design-write" },
		func(p map[string]any) { p["expectedRevision"] = -1 },
		func(p map[string]any) { delete(p, "expectedRevision") },
	} {
		p := designWriteParams()
		change(p)
		if w := writeCapabilityHTTP(t, a, auth, p); w.Code == 200 {
			t.Fatal("invalid write accepted")
		}
		id := p["_meta"].(map[string]any)["operationId"].(string)
		if _, err := a.operations.Get(auth.Authority().Identity(), id); err == nil {
			t.Fatal("invalid operation persisted")
		}
	}
	if count.Load() != 0 {
		t.Fatal("invalid inputs reached provider")
	}
}

func TestCapabilityWritesRequireAllDeclaredPermissions(t *testing.T) {
	for _, missing := range []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite} {
		t.Run(missing, func(t *testing.T) {
			scopes := []string{}
			for _, scope := range []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite} {
				if scope != missing {
					scopes = append(scopes, scope)
				}
			}
			a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unauthorized command reached provider") }, scopes...)
			p := designWriteParams()
			if w := writeCapabilityHTTP(t, a, auth, p); w.Code != 403 {
				t.Fatalf("missing %s: %d %s", missing, w.Code, w.Body.String())
			}
			id := p["_meta"].(map[string]any)["operationId"].(string)
			if _, err := a.operations.Get(auth.Authority().Identity(), id); err == nil {
				t.Fatal("unauthorized operation persisted")
			}
		})
	}
}

func TestCapabilityAcceptsBeforeProviderFinishes(t *testing.T) {
	gate := make(chan struct{})
	a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) {
		<-gate
		var call struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&call)
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": map[string]any{"structuredContent": map[string]any{"result": map[string]any{"value": true}}}})
	}, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	defer close(gate)
	done := make(chan *httptest.ResponseRecorder, 1)
	p := designWriteParams()
	go func() { done <- writeCapabilityHTTP(t, a, auth, p) }()
	select {
	case response := <-done:
		if response.Code != 200 {
			t.Fatal(response.Body.String())
		}
		var reply struct {
			Result struct {
				Structured struct {
					Operation operation.Record `json:"operation"`
				} `json:"structuredContent"`
			} `json:"result"`
		}
		if json.Unmarshal(response.Body.Bytes(), &reply) != nil || (reply.Result.Structured.Operation.State != operation.Accepted && reply.Result.Structured.Operation.State != operation.Running) {
			t.Fatal(response.Body.String())
		}
	case <-time.After(time.Second):
		t.Fatal("acceptance waited for long task")
	}
}

func TestCapabilityConsumesVerifiedUploadSlots(t *testing.T) {
	var calls atomic.Int32
	var uploadID string
	a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var call struct {
			ID     string `json:"id"`
			Params struct {
				Meta map[string]any `json:"_meta"`
			} `json:"params"`
		}
		if json.NewDecoder(r.Body).Decode(&call) != nil {
			t.Error("invalid command")
		}
		operationMeta := call.Params.Meta["monkeyaiOperation"].(map[string]any)
		sources := operationMeta["uploads"].(map[string]any)
		source := sources[uploadID].(map[string]any)
		if source["path"] != ".monkeyai/uploads/upload-"+uploadID+"/content.png" || source["purpose"] != "design-import" {
			t.Error("unverified file source", source)
		}
		calls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": map[string]any{"structuredContent": map[string]any{"result": map[string]any{"value": true}}}})
	}, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	var err error
	a.uploads, err = upload.New(upload.Options{ProfileDir: t.TempDir(), Workspace: func(id string) string {
		info, _ := a.store.Get(id)
		if info != nil {
			return info.Cwd
		}
		return ""
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer a.uploads.Close()
	data := []byte("uploaded-image")
	sum := sha256.Sum256(data)
	uploadID = uuid.NewString()
	req := upload.Request{UploadID: uploadID, SessionID: "session", Name: "image.png", Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:]), Purpose: "design-import"}
	target := auth.Authority().Identity()
	if _, err = a.uploads.Create(target, req); err != nil {
		t.Fatal(err)
	}
	if _, err = a.uploads.Write(context.Background(), target, "session", uploadID, 0, bytes.NewReader(data)); err != nil {
		t.Fatal(err)
	}
	if _, err = a.uploads.Complete(context.Background(), target, "session", uploadID); err != nil {
		t.Fatal(err)
	}
	p := designWriteParams()
	p["arguments"] = map[string]any{"imageUploadId": uploadID}
	if w := writeCapabilityHTTP(t, a, auth, p); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if record := awaitCapability(t, a, auth, p); record.State != operation.Completed {
		t.Fatalf("receipt: %+v", record)
	}
	if calls.Load() != 1 {
		t.Fatal("source not consumed")
	}
	p = designWriteParams()
	p["arguments"] = map[string]any{"imageUploadId": uuid.NewString()}
	if w := writeCapabilityHTTP(t, a, auth, p); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if record := awaitCapability(t, a, auth, p); record.State != operation.Failed {
		t.Fatal("missing slot reached provider")
	}
	if calls.Load() != 1 {
		t.Fatal("unverified source reached provider")
	}
}

func TestLocalCapabilityCallsWithoutOperationMetadataKeepLegacyPath(t *testing.T) {
	var calls atomic.Int32
	a, _ := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(200)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"content":[]}}`))
	}, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	handler := a.CapabilityTarget("monkeyai-design")
	request := httptest.NewRequest("POST", "/cap/monkeyai-design/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"canvas_apply","arguments":{"sessionId":"session"}}}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != 200 || calls.Load() != 1 {
		t.Fatal("legacy local mutation was intercepted", response.Code, response.Body.String())
	}
}

func TestCapabilityWriteFailureRequiresSubmissionEvidence(t *testing.T) {
	for _, tc := range []struct {
		name     string
		failure  map[string]any
		expected operation.State
	}{
		{"missing model", map[string]any{"reason": "media_model_not_configured", "submitted": false}, operation.Failed},
		{"missing model on resume", map[string]any{"reason": "media_model_not_configured", "submitted": true}, operation.Unknown},
		{"old provider", map[string]any{"reason": "media_model_not_configured"}, operation.Unknown},
		{"native preflight", map[string]any{"error": "image_processing_unavailable", "reason": "unsupported_cpu", "submitted": false}, operation.Failed},
		{"native postprocess", map[string]any{"error": "image_processing_unavailable", "reason": "runtime_failed", "submitted": true}, operation.Unknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, auth := capabilityWriteFixture(t, func(w http.ResponseWriter, r *http.Request) {
				var call struct{ ID string }
				if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
					t.Error(err)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": map[string]any{"isError": true, "structuredContent": map[string]any{"result": tc.failure}}})
			}, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
			p := designWriteParams()
			if response := writeCapabilityHTTP(t, a, auth, p); response.Code != 200 {
				t.Fatal(response.Body.String())
			}
			if record := awaitCapability(t, a, auth, p); record.State != tc.expected {
				t.Fatalf("unexpected operation state: %s", record.State)
			}
		})
	}
}
