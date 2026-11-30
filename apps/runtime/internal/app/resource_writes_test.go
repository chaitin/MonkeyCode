// [INPUT]: 依赖真实资源客户端、持久操作、HTTP 写入和可控控制面。
// [OUTPUT]: 验证大正文保存、重启去重、ETag 冲突与确认丢失不重放。待审回执按原操作去重。
// [POS]: 资源写入数据通道回归，以控制面实际变更次数证明幂等。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func writeResourceHTTP(t *testing.T, a *App, auth *access.Context, method string, params any) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"method": method, "params": params})
	r := httptest.NewRequest(http.MethodPost, "/write/resource", bytes.NewReader(body))
	ctx, stop := auth.Attach(r.Context())
	defer stop()
	w := httptest.NewRecorder()
	a.resourceWriteHTTP(w, r.WithContext(ctx), auth)
	return w
}

func TestResourceWriteLargeBodyKeepsETagAndNeverRepeatsUnknownCreation(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	a.registerOperations()
	id := uuid.NewString()
	large := strings.Repeat("规则正文👋", 200_000)
	var posts, puts atomic.Int32
	var drop atomic.Bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/rules" && r.URL.Path != "/api/v1/rules/"+id {
			t.Errorf("wrong resource path: %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		if r.Method == http.MethodPost {
			posts.Add(1)
			var input map[string]any
			if json.NewDecoder(r.Body).Decode(&input) != nil || input["content"] != large {
				t.Error("resource body changed")
			}
			if drop.Load() {
				conn, _, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				_ = conn.Close()
				return
			}
		} else if r.Method == http.MethodPut {
			puts.Add(1)
			if r.Header.Get("If-Match") != `"1"` {
				t.Error("caller ETag was replaced")
			}
			w.WriteHeader(http.StatusPreconditionFailed)
			_, _ = w.Write([]byte(`{"error":{"code":"resource_conflict"}}`))
			return
		} else if r.Method != http.MethodGet {
			t.Error("unexpected mutation")
		}
		w.Header().Set("ETag", `"2"`)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "large rule", "content": large, "revision": 2, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}})
	}))
	t.Cleanup(backend.Close)
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "resource-token", nil })
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID})
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	opID := uuid.NewString()
	params := map[string]any{"kind": "rule", "input": map[string]any{"name": "large rule", "content": large}, "_meta": map[string]any{"operationId": opID}}
	for i := 0; i < 2; i++ {
		w := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params)
		if w.Code != http.StatusOK || w.Body.Len() > 2048 || !bytes.Contains(w.Body.Bytes(), []byte(id)) {
			t.Fatalf("resource receipt: %d %.300s", w.Code, w.Body.String())
		}
	}
	if posts.Load() != 1 {
		t.Fatal("repeated creation")
	}
	// 同一设备的只读访问不能读取资源管理操作的结果。
	_, readOnly, release := remoteAppWithIdentity(t, auth.Authority().Identity(), access.SessionRead)
	defer release()
	for _, candidate := range []*access.Context{readOnly, auth} {
		wire := newRemoteTestTransport()
		conn, err := a.ConnectRemote(context.Background(), wire, candidate)
		if err != nil {
			t.Fatal(err)
		}
		reply := wire.call(t, "_monkeyai/operations/get", map[string]any{"operationId": opID})
		conn.Close()
		if (reply.Error == nil) != candidate.Allows(access.ResourcesManage) {
			t.Fatal("resource operation query ignored resource permission")
		}
		if candidate == readOnly && writeResourceHTTP(t, a, candidate, "_monkeyai/resources/save", params).Code != http.StatusForbidden {
			t.Fatal("read-only access wrote a resource")
		}
	}
	a.operations.Close(context.Background())
	a.operations = operation.New(a.opts.ProfileDir, a.opts.UserID)
	if w := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params); w.Code != http.StatusOK || posts.Load() != 1 {
		t.Fatal("restart replayed creation")
	}
	params["id"], params["etag"] = id, `"1"`
	conflictID := uuid.NewString()
	params["_meta"] = map[string]any{"operationId": conflictID}
	for i := 0; i < 2; i++ {
		if w := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params); w.Code == http.StatusOK {
			t.Fatal("stale ETag saved")
		}
	}
	conflict, err := a.operations.Get(auth.Authority().Identity(), conflictID)
	if err != nil || conflict.State != operation.Failed || puts.Load() != 1 {
		t.Fatal("conflict did not remain a stable failure")
	}
	delete(params, "id")
	delete(params, "etag")
	unknownID := uuid.NewString()
	params["_meta"] = map[string]any{"operationId": unknownID}
	drop.Store(true)
	for i := 0; i < 2; i++ {
		if w := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params); w.Code == http.StatusOK {
			t.Fatal("unconfirmed write reported success")
		}
	}
	unknown, err := a.operations.Get(auth.Authority().Identity(), unknownID)
	if err != nil || unknown.State != operation.Unknown || posts.Load() != 2 {
		t.Fatal("lost confirmation was replayed or reported failed")
	}
	params["kind"] = "connector"
	if w := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params); w.Code != http.StatusForbidden {
		t.Fatal("credential-bearing connector used text persistence")
	}
}

func TestResourceWriteDisconnectRetainsBudgetUntilExecutionCompletes(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	started, finish := make(chan struct{}), make(chan struct{})
	id, opID := uuid.NewString(), uuid.NewString()
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		select {
		case <-finish:
		case <-r.Context().Done():
			return
		}
		w.Header().Set("ETag", `"1"`)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "retained", "content": "body", "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}})
	}))
	defer backend.Close()
	defer func() {
		select {
		case <-finish:
		default:
			close(finish)
		}
	}()
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "resource-token", nil })
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID})
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	body, _ := json.Marshal(map[string]any{"method": "_monkeyai/resources/save", "params": map[string]any{"kind": "rule", "input": map[string]any{"name": "retained", "content": "body"}, "_meta": map[string]any{"operationId": opID}}})
	ctx, cancel := auth.Attach(context.Background())
	defer cancel()
	r := httptest.NewRequest(http.MethodPost, "/write/resource", bytes.NewReader(body)).WithContext(ctx)
	done := make(chan struct{})
	go func() { defer close(done); a.resourceWriteHTTP(httptest.NewRecorder(), r, auth) }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("write did not reach server")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("disconnected observer kept waiting")
	}
	if len(a.resourceWriteSlots) != 1 {
		t.Fatal("disconnect released running write budget")
	}
	close(finish)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		record, err := a.operations.Get(auth.Authority().Identity(), opID)
		if err == nil && record.State == operation.Completed && len(a.resourceWriteSlots) == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("accepted resource write did not complete after disconnect")
}

func TestResourceWriteApprovalCompletesOriginalOperation(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	a.registerOperations()
	resourceID, approvalID := uuid.NewString(), uuid.NewString()
	var posts atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/rules" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		posts.Add(1)
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": resourceID, "resource_id": resourceID, "approval_id": approvalID, "review_status": "pending"})
	}))
	defer backend.Close()
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID})
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	params := map[string]any{"kind": "rule", "input": map[string]any{"name": "Rule", "content": "draft"}, "_meta": map[string]any{"operationId": uuid.NewString()}}
	for range 2 {
		resp := writeResourceHTTP(t, a, auth, "_monkeyai/resources/save", params)
		var reply struct {
			Result map[string]string `json:"result"`
		}
		if resp.Code != http.StatusOK || json.Unmarshal(resp.Body.Bytes(), &reply) != nil || reply.Result["resourceId"] != resourceID || reply.Result["approval_id"] != approvalID || len(reply.Result) != 3 {
			t.Fatalf("unexpected pending receipt %d %s", resp.Code, resp.Body.String())
		}
	}
	if posts.Load() != 1 {
		t.Fatalf("approval submitted %d times", posts.Load())
	}
}
