// [INPUT]: 依赖真实 ACP 路由、HTTP 上传、操作记录与隔离引擎进程。
// [OUTPUT]: 验证上传到入队的完整 runtime 链路及权限、重试、回收边界。
// [POS]: 上传应用接线回归；断言最终文件字节与持久队列，而非仅检查响应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/google/uuid"
)

func uploadRPC(t *testing.T, wire *remoteTestTransport, method string, p any) jsonrpc.Message {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": p})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
	return operationReply(t, wire)
}

func uploadApp(t *testing.T, scopes ...string) (*App, *access.Context, *remoteTestTransport, string) {
	t.Helper()
	a, auth, gate := operationAppWithScopes(t, false, scopes...)
	var err error
	a.uploads, err = upload.New(upload.Options{ProfileDir: a.opts.ProfileDir, Workspace: a.WorkspaceCwd})
	if err != nil {
		t.Fatal(err)
	}
	a.registerUploads()
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	reply := uploadRPC(t, wire, "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var created struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(reply.Result, &created); err != nil || created.SessionID == "" {
		t.Fatalf("create: %s %v", reply.Result, err)
	}
	return a, auth, wire, created.SessionID
}

func uploadServer(t *testing.T, a *App, auth *access.Context) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, release := auth.Attach(r.Context())
		defer release()
		a.uploadHTTP(w, r.WithContext(ctx), auth)
	}))
	t.Cleanup(server.Close)
	return server
}

func sendChunk(t *testing.T, server *httptest.Server, sessionID, id string, offset int64, data []byte, method string) (int, http.Header) {
	t.Helper()
	r, err := http.NewRequest(method, server.URL+"/uploads/"+id, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Upload-Session-ID", sessionID)
	r.Header.Set("Upload-Offset", strconv.FormatInt(offset, 10))
	response, err := server.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	_ = response.Body.Close()
	return response.StatusCode, response.Header
}

func TestRemoteUploadHTTPToDurableMessagePreservesAttachmentAfterSlotRemoval(t *testing.T) {
	a, auth, wire, sessionID := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesWrite)
	// 空队列接收新输入会解除暂停；保留已有条目，让附件停在待发送状态接受检查。
	if _, err := a.store.SetQueue(sessionID, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "existing", Text: "already waiting", Attachments: []store.QueuedAttachment{}}}}); err != nil {
		t.Fatal(err)
	}
	server := uploadServer(t, a, auth)
	data := []byte("image bytes selected on another computer")
	sum := sha256.Sum256(data)
	id := uuid.NewString()
	req := upload.Request{UploadID: id, SessionID: sessionID, Name: "remote.png", Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	reply := uploadRPC(t, wire, "_monkeyai/uploads/create", req)
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	if status, _ := sendChunk(t, server, sessionID, id, 0, data[:7], http.MethodPut); status != http.StatusNoContent {
		t.Fatalf("first chunk: %d", status)
	}
	if status, headers := sendChunk(t, server, sessionID, id, 0, data[:7], http.MethodPut); status != http.StatusConflict || headers.Get("Upload-Offset") != "7" {
		t.Fatalf("repeated chunk: %d %v", status, headers)
	}
	if status, headers := sendChunk(t, server, sessionID, id, 0, nil, http.MethodHead); status != http.StatusNoContent || headers.Get("Upload-Offset") != "7" {
		t.Fatalf("resume: %d %v", status, headers)
	}
	if status, _ := sendChunk(t, server, sessionID, id, 7, data[7:], http.MethodPut); status != http.StatusNoContent {
		t.Fatalf("last chunk: %d", status)
	}
	completeID := uuid.NewString()
	complete := map[string]any{"sessionId": sessionID, "uploadId": id, "_meta": map[string]any{"operationId": completeID}}
	reply = uploadRPC(t, wire, "_monkeyai/uploads/complete", complete)
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var finished upload.Snapshot
	if err := json.Unmarshal(reply.Result, &finished); err != nil || finished.FileRef == nil || finished.State != "completed" {
		t.Fatalf("complete: %s %v", reply.Result, err)
	}
	messageID, operationID := uuid.NewString(), uuid.NewString()
	input := queueInput(sessionID, "add", messageID, operationID)
	input["text"] = "inspect attachment"
	input["attachments"] = []any{map[string]any{"uploadId": id, "name": req.Name}}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	queue, err := a.store.Queue(sessionID)
	if err != nil || len(queue.Messages) != 2 || queue.Messages[1].ID != messageID || len(queue.Messages[1].Attachments) != 1 {
		t.Fatalf("queued: %+v %v", queue, err)
	}
	attachment := queue.Messages[1].Attachments[0]
	if !attachment.IsImage || attachment.Path == finished.FileRef.Path {
		t.Fatalf("queue does not own a copy: %+v", attachment)
	}
	identity := map[string]any{"sessionId": sessionID, "uploadId": id}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/cancel", identity); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error != nil {
		t.Fatalf("retry re-opened removed upload: %v", reply.Error)
	}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/complete", complete); reply.Error != nil {
		t.Fatalf("completion receipt disappeared: %v", reply.Error)
	}
	record, err := a.operations.Get(auth.Authority().Identity(), completeID)
	if err != nil || record.State != operation.Completed {
		t.Fatalf("complete operation: %+v %v", record, err)
	}
	got, err := os.ReadFile(filepath.Join(a.WorkspaceCwd(sessionID), filepath.FromSlash(attachment.Path)))
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("message attachment: %q %v", got, err)
	}
	queue, err = a.store.Queue(sessionID)
	if err != nil || len(queue.Messages) != 2 || queue.Messages[1].ID != messageID {
		t.Fatalf("retry duplicated message: %+v %v", queue, err)
	}
	input["id"] = uuid.NewString()
	input["_meta"] = map[string]any{"operationId": uuid.NewString()}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error == nil {
		t.Fatal("new message referenced a removed upload")
	}
}

func TestUploadHTTPStopsBlockedBodyWhenAuthorizationContextEnds(t *testing.T) {
	a, auth, _, sessionID := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesWrite)
	sum := sha256.Sum256([]byte("ab"))
	req := upload.Request{UploadID: uuid.NewString(), SessionID: sessionID, Name: "file.txt", Size: 2, SHA256: hex.EncodeToString(sum[:])}
	if _, err := a.uploads.Create(auth.Authority().Identity(), req); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 50*time.Millisecond)
		defer cancel()
		ctx, release := auth.Attach(ctx)
		defer release()
		a.uploadHTTP(w, r.WithContext(ctx), auth)
		close(done)
	}))
	defer server.Close()
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	r, err := http.NewRequest(http.MethodPut, server.URL+"/uploads/"+req.UploadID, reader)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Upload-Session-ID", sessionID)
	r.Header.Set("Upload-Offset", "0")
	r.ContentLength = 2
	response := make(chan error, 1)
	go func() {
		result, err := server.Client().Do(r)
		if err == nil {
			_ = result.Body.Close()
		}
		response <- err
	}()
	if _, err := writer.Write([]byte("a")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("authorization ended but body read stayed blocked")
	}
	_ = writer.Close()
	select {
	case <-response:
	case <-time.After(time.Second):
		t.Fatal("HTTP request did not settle")
	}
	got, err := a.uploads.Status(auth.Authority().Identity(), sessionID, req.UploadID)
	if err != nil || got.Offset != 0 {
		t.Fatalf("cancelled chunk was acknowledged: %+v %v", got, err)
	}
}

func TestUploadRequiresFileWriteScopeOnRPCAndHTTP(t *testing.T) {
	a, auth, wire, sessionID := uploadApp(t, access.SessionRead, access.SessionControl)
	sum := sha256.Sum256(nil)
	req := upload.Request{UploadID: uuid.NewString(), SessionID: sessionID, Name: "file.txt", SHA256: hex.EncodeToString(sum[:])}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/create", req); reply.Error == nil {
		t.Fatal("session controller created a file without files:write")
	}
	server := uploadServer(t, a, auth)
	if status, _ := sendChunk(t, server, sessionID, req.UploadID, 0, nil, http.MethodPut); status != http.StatusForbidden {
		t.Fatalf("HTTP scope: %d", status)
	}
	input := queueInput(sessionID, "add", uuid.NewString(), uuid.NewString())
	input["text"] = "uploaded"
	input["attachments"] = []any{map[string]any{"uploadId": req.UploadID, "name": req.Name}}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error == nil {
		t.Fatal("message bypassed upload permission")
	}
}

func TestUploadCannotUseOtherSessionOrControlSidePath(t *testing.T) {
	a, auth, wire, sessionID := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesWrite)
	sum := sha256.Sum256(nil)
	req := upload.Request{UploadID: uuid.NewString(), SessionID: sessionID, Name: "file.txt", SHA256: hex.EncodeToString(sum[:])}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/create", req); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	server := uploadServer(t, a, auth)
	if status, _ := sendChunk(t, server, "another-session", req.UploadID, 0, nil, http.MethodHead); status != http.StatusNotFound {
		t.Fatalf("other session: %d", status)
	}
	input := queueInput(sessionID, "add", uuid.NewString(), uuid.NewString())
	input["text"] = "local path"
	input["attachments"] = []any{map[string]any{"uri": "file:///etc/passwd", "name": "file.txt"}}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error == nil {
		t.Fatal("controller path read on target")
	}
	missingOperation := map[string]any{"sessionId": sessionID, "uploadId": req.UploadID, "_meta": map[string]any{}}
	if reply := uploadRPC(t, wire, "_monkeyai/uploads/complete", missingOperation); reply.Error == nil {
		t.Fatal("completion accepted without operationId")
	}
}
