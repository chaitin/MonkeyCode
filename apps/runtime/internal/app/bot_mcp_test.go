package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/google/uuid"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestBotAuthorizationAndCatalog(t *testing.T) {
	a := &App{}
	if a.BotHandler("host") != nil {
		t.Fatal("enabled without credentials")
	}
	key := strings.Repeat("A", 43)
	a.opts.BotToken = key
	a.opts.UserID = "owner"
	if a.BotHandler(key) != nil {
		t.Fatal("host token accepted")
	}
	h := a.BotHandler("host")
	probe := func(token, origin string) *httptest.ResponseRecorder {
		q := httptest.NewRequest("POST", "/bot/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		q.Header.Set("Authorization", "Bearer "+token)
		if origin != "" {
			q.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, q)
		return w
	}
	if probe("host", "").Code != 403 || probe(key, "app://monkeyai").Code != 403 {
		t.Fatal("unexpected authority")
	}
	w := probe(key, "")
	var r struct {
		Result struct{ Tools []struct{ Name string } }
	}
	if json.Unmarshal(w.Body.Bytes(), &r) != nil || len(r.Result.Tools) != 7 {
		t.Fatal(w.Body.String())
	}
	a.logoutEpoch.Add(1)
	if probe(key, "").Code != 403 {
		t.Fatal("logout did not revoke key")
	}
}
func TestBotProjectAndConversation(t *testing.T) {
	a, auth, gate := operationAppWithExecution(t, true)
	a.opts.BotProjectRoot = t.TempDir()
	for _, path := range []string{gate, gate + ".release-message"} {
		if e := os.WriteFile(path, nil, 0600); e != nil {
			t.Fatal(e)
		}
	}
	target := auth.Authority().Identity()
	ctx := context.Background()
	write := func(n string, p params) (map[string]any, error) {
		rid, _ := p["request_id"].(string)
		if rid == "" {
			rid = uuid.NewString()
			p["request_id"] = rid
		}
		hash, _ := operation.Digest(p)
		raw, e := a.operations.Execute(ctx, operation.Request{Target: target, OperationID: rid, Method: "bot/" + n, Digest: hash}, func(c context.Context, at *operation.Attempt) (any, error) { return a.botWrite(c, n, p, at, target) })
		if e != nil {
			return nil, e
		}
		var out map[string]any
		e = json.Unmarshal(raw, &out)
		return out, e
	}
	must := func(n string, p params) map[string]any {
		t.Helper()
		r, e := write(n, p)
		if e != nil {
			t.Fatal(n, e)
		}
		return r
	}
	pr := must("create_project", params{"name": "示例"})
	if _, e := os.Stat(filepath.Join(a.opts.BotProjectRoot, "示例")); e != nil {
		t.Fatal(e)
	}
	if _, e := write("create_project", params{"name": "../outside"}); e == nil {
		t.Fatal("outside root accepted")
	}
	if _, e := a.botRead("list_projects", params{}); e != nil {
		t.Fatal(e)
	}
	p := params{"project_id": pr["id"], "message": "first", "model_id": "fixture", "permission_mode": "plan"}
	first := must("create_session", p)
	sid, ok := first["session_id"].(string)
	if !ok || first["status"] != "accepted" {
		t.Fatal(first)
	}
	if again := must("create_session", p); again["turn_id"] != first["turn_id"] {
		t.Fatal(again)
	}
	p["message"] = "changed"
	if _, e := write("create_session", p); e == nil {
		t.Fatal("replayed conflict")
	}
	if _, e := write("send_session_message", params{"session_id": sid, "message": "busy"}); e == nil {
		t.Fatal("accepted while busy")
	}
	cancel := func(id any) map[string]any {
		return must("stop_session_turn", params{"session_id": sid, "turn_id": id})
	}
	if cancel(uuid.NewString())["matched"] == true {
		t.Fatal("stale stop")
	}
	if cancel(first["turn_id"])["stopped"] != true {
		t.Fatal("stop failed")
	}
	next := must("send_session_message", params{"session_id": sid, "message": "second"})
	if next["turn_id"] == first["turn_id"] {
		t.Fatal(next)
	}
	if cancel(first["turn_id"])["matched"] == true {
		t.Fatal("old stop matched")
	}
	must("update_session", params{"session_id": sid, "archived": true})
	if cancel(next["turn_id"])["stopped"] != true {
		t.Fatal("archive stopped turn")
	}
	v, e := a.botRead("list_session_messages", params{"session_id": sid, "turn_id": next["turn_id"]})
	if e != nil {
		t.Fatal(e)
	}
	b, _ := json.Marshal(v)
	if !strings.Contains(string(b), "second") {
		t.Fatal(string(b))
	}
	_, e = write("create_session", params{"project_id": "missing", "message": "first"})
	if e == nil || errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
}
func TestBotReadsBothAttachmentKindsAndRejectsWrongOwner(t *testing.T) {
	a, auth, wire, sid := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesWrite)
	target := auth.Authority().Identity()
	data := []byte("first prompt attachment")
	sum := sha256.Sum256(data)
	create := func(id, name string) upload.Snapshot {
		reply := uploadRPC(t, wire, "_monkeyai/uploads/create", upload.Request{UploadID: id, SessionID: sid, Name: name, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])})
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		if status, _ := sendChunk(t, uploadServer(t, a, auth), sid, id, 0, data, "PUT"); status != 204 {
			t.Fatal(status)
		}
		reply = uploadRPC(t, wire, "_monkeyai/uploads/complete", map[string]any{"sessionId": sid, "uploadId": id, "_meta": map[string]any{"operationId": uuid.NewString()}})
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		var snap upload.Snapshot
		if e := json.Unmarshal(reply.Result, &snap); e != nil {
			t.Fatal(e)
		}
		return snap
	}
	id, second := uuid.NewString(), uuid.NewString()
	if id < second {
		id, second = second, id
	}
	snap := create(id, "note.txt")
	create(second, "other.txt")
	att := func(v string) any {
		name := "note.txt"
		if v == second {
			name = "other.txt"
		}
		return map[string]any{"uploadId": v, "name": name}
	}
	// 使用不存在的 ID 检查重复项先于槽位查找被拒绝，不制造悬挂的读取。
	missing := uuid.NewString()
	_, _, dupErr := a.botAttachments(context.Background(), target, params{"attachments": []any{att(missing), att(missing)}})
	if dupErr == nil {
		t.Fatal("duplicate accepted")
	}
	b, _ := json.Marshal(dupErr)
	if !strings.Contains(string(b), "invalid_attachment") {
		t.Fatalf("unexpected duplicate error: %s", b)
	}
	sources, closeAll, err := a.botAttachments(context.Background(), target, params{"attachments": []any{att(id), att(second)}})
	if err != nil {
		t.Fatal(err)
	}
	closeAll()
	if len(sources) != 2 || sources[0].Name != "note.txt" || sources[1].Name != "other.txt" {
		t.Fatal(sources)
	}
	for _, att := range []any{map[string]any{"uploadId": id, "name": "note.txt"}, map[string]any{"fileRef": snap.FileRef, "name": "note.txt"}} {
		p := params{"attachments": []any{att}}
		src, done, e := a.botAttachments(context.Background(), target, p)
		if e != nil {
			t.Fatal(e)
		}
		got, e := io.ReadAll(src[0].Reader)
		done()
		if e != nil || string(got) != string(data) {
			t.Fatalf("attachment read: %s %v", got, e)
		}
		wrong := target
		wrong.UserID = uuid.NewString()
		if _, _, e := a.botAttachments(context.Background(), wrong, p); e == nil {
			t.Fatal("accepted cross-account attachment")
		}
	}
}
func TestBotHistoryShowsSafeErrorsApartFromText(t *testing.T) {
	partial := "部分回答"
	body := store.Part{Type: "text", Text: &partial}
	known := store.ErrorPart("context deadline exceeded: sensitive detail")
	unknown := store.ErrorPart("sensitive unknown detail")
	for _, tc := range []struct {
		parts  []store.Part
		text   string
		errors []string
	}{
		{[]store.Part{body}, partial, nil}, {[]store.Part{*known}, "", []string{"本轮处理超时。"}}, {[]store.Part{body, *unknown}, partial, []string{"本轮处理失败。"}},
	} {
		got := botHistoryMessage(&store.Message{Parts: tc.parts})
		want := map[string]any{"message_id": "", "turn_id": "", "role": "", "text": tc.text}
		if tc.errors != nil {
			want["errors"] = tc.errors
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %#v, want %#v", got, want)
		}
	}
}
func TestBotHTTPWriteEnvelope(t *testing.T) {
	a, auth, _ := operationAppWithExecution(t, true)
	a.opts.BotProjectRoot = t.TempDir()
	key := strings.Repeat("A", 43)
	a.opts.BotToken = key
	h := a.BotHandler("host")
	ctx, done := auth.Attach(context.Background())
	defer done()
	call := func(body map[string]any) map[string]any {
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": body})
		r := httptest.NewRequest("POST", "/bot/mcp", strings.NewReader(string(b))).WithContext(ctx)
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var res struct{ Result map[string]any }
		if json.Unmarshal(w.Body.Bytes(), &res) != nil {
			t.Fatal(w.Body.String())
		}
		return res.Result
	}
	input := map[string]any{"name": "create_project", "arguments": map[string]any{"name": "sample"}}
	if call(input)["isError"] != true {
		t.Fatal("missing request id accepted")
	}
	input["_meta"] = map[string]any{"request_id": uuid.NewString()}
	one := call(input)
	two := call(input)
	if one["isError"] != false || !reflect.DeepEqual(one, two) {
		t.Fatal(one, two)
	}
}
