/**
 * [INPUT]: 依赖上报模块与本机 HTTP 替身。
 * [OUTPUT]: 提供摘要、恢复、去重和隐私回归测试。
 * [POS]: 上报协议及持久化边界的验证入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const sessionID = "10000000-0000-4000-8000-000000000001"
const machineID = "20000000-0000-4000-8000-000000000001"
const connectorID = "30000000-0000-4000-8000-000000000001"

func fixture(t *testing.T, handler http.HandlerFunc) (*Service, *store.SessionInfo) {
	t.Helper()
	if handler == nil {
		handler = func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }
	}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	t.Cleanup(api.Stop)
	s, err := New(Options{ProfileDir: t.TempDir(), API: api, Device: Device{MachineID: machineID, ClientType: "desktop", ClientVersion: "v1"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.cancel)
	s.enabled = true
	s.known = true
	info := &store.SessionInfo{ID: sessionID, Cwd: t.TempDir(), CreatedAt: stamp(), Mode: "auto", Thinking: &engine.Thinking{Enabled: true, Effort: "high"}}
	if err = s.Register(info, false); err != nil {
		t.Fatal(err)
	}
	path := s.eventPath(sessionID, s.states[sessionID])
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	return s, info
}
func start(t *testing.T, s *Service, info *store.SessionInfo) {
	t.Helper()
	if err := s.Begin(Begin{Info: info, Input: Input{Kind: "prompt"}}); err != nil {
		t.Fatal(err)
	}
}
func appendEvent(t *testing.T, s *Service, method string, params any, direction string, seq int64) {
	t.Helper()
	message, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
	event := store.Event{Version: 1, Seq: seq, At: stamp(), Direction: direction, Message: message}
	data, _ := json.Marshal(event)
	f, err := os.OpenFile(s.eventPath(sessionID, s.states[sessionID]), os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = f.Write(append(data, '\n')); err != nil {
		t.Fatal(err)
	}
}
func finished(t *testing.T, s *Service) {
	t.Helper()
	if err := s.Finish(sessionID, &engine.TurnStopped{SessionID: sessionID, StopReason: "complete"}); err != nil {
		t.Fatal(err)
	}
	if err := s.buildThrough(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
}
func report(t *testing.T, s *Service, index int64) Turn {
	t.Helper()
	if err := s.buildThrough(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	var out Turn
	if err := readJSON(s.reportPath(sessionID, index), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCanonicalSnapshotAndResourceIdentity(t *testing.T) {
	empty, _, err := NormalizeSnapshot(nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if empty.ID != "sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945" {
		t.Fatalf("backend empty snapshot digest: %s", empty.ID)
	}
	raw := &engine.ResourceSnapshot{Revision: 1, Items: []engine.ResourceItem{{ID: "mcp-server/c1", Kind: "mcp_server", Name: "c1", Enabled: true, Available: true, Version: "3", Reason: "secret /some/path"}, {ID: "skill/server/" + connectorID, Kind: "skill", Name: "review & check", Enabled: true}}}
	// 同一快照不允许多个条目使用相同身份。
	if _, _, err := NormalizeSnapshot(raw, map[string]string{"c1": store.ConnectorServerKey(connectorID)}, ""); err == nil {
		t.Fatal("duplicate resource IDs accepted")
	}
	raw.Items = raw.Items[:1]
	a, ids, err := NormalizeSnapshot(raw, map[string]string{"c1": store.ConnectorServerKey(connectorID)}, "")
	if err != nil {
		t.Fatal(err)
	}
	tool := classify("mcp__c1__search", ids)
	if tool.ResourceID != a.Items[0].ID || tool.Category != "connector" || tool.Version != "3" || a.Items[0].Reason != nil {
		t.Fatalf("identities disagree: %+v %+v", a, tool)
	}
	raw.Revision++
	b, _, _ := NormalizeSnapshot(raw, map[string]string{"c1": store.ConnectorServerKey(connectorID)}, "")
	if b.ID != a.ID {
		t.Fatal("revision affected digest")
	}
	raw.Items[0].Available = false
	c, _, _ := NormalizeSnapshot(raw, map[string]string{"c1": store.ConnectorServerKey(connectorID)}, "")
	if c.ID == a.ID {
		t.Fatal("availability missing from digest")
	}
	// 名字不合规、引擎里用派生名的本机服务，上报仍用用户填写的名字；表里没有的按服务名
	local := &engine.ResourceSnapshot{Revision: 1, Items: []engine.ResourceItem{{ID: "mcp-server/l1a2b3c", Kind: "mcp_server", Name: "l1a2b3c", Enabled: true}, {ID: "mcp-server/fs", Kind: "mcp_server", Name: "fs", Enabled: true}}}
	_, localIDs, err := NormalizeSnapshot(local, map[string]string{"l1a2b3c": "飞书"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := classify("mcp__l1a2b3c__search", localIDs); got.Category != "local_mcp" || got.ResourceID != "connector:local:飞书" {
		t.Fatalf("derived local server must report the user's name: %+v", got)
	}
	if got := classify("mcp__fs__read", localIDs); got.ResourceID != "connector:local:fs" {
		t.Fatalf("unmapped server falls back to its own name: %+v", got)
	}
}
func TestFactsNeverUploadToolContentAndDeduplicateToolEvents(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	// 正文随轮次上传，但附件行里的上传路径与原始文件名不能进入报告；服务端拒绝的 NUL 要在识别附件行之前去掉，
	// 否则夹在文件名里的 NUL 会让附件行识别失败而整行泄露。会话没有标题时报告不带 title。
	appendEvent(t, s, "session/sendMessage", map[string]any{"message": "hello\x00 prompt\n[文件] .monkeyai/uploads/batch-1/private.pdf\t\"priv\x00ate.pdf\""}, "out", 1)
	appendEvent(t, s, "event/stream", map[string]any{"type": "user_message", "data": map[string]any{"message": "hello\x00 prompt\n[文件] .monkeyai/uploads/batch-1/private.pdf\t\"priv\x00ate.pdf\""}}, "in", 1)
	appendEvent(t, s, "event/stream", map[string]any{"type": "tool_call", "tool_call_id": "t1", "data": map[string]any{"name": "Bash", "input": map[string]any{"command": "private shell command"}}}, "in", 2)
	for _, kind := range []string{"tool_result", "agent_result"} {
		appendEvent(t, s, "event/stream", map[string]any{"type": kind, "tool_call_id": "t1", "data": map[string]any{"content": "private tool output", "is_error": true}}, "in", 3)
	}
	appendEvent(t, s, "permission/request", map[string]any{"request_id": "p1"}, "in", 4)
	appendEvent(t, s, "permission/respond", map[string]any{"request_id": "p1", "approved": false}, "out", 5)
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "error", "error": "API error 429 private error", "usage": map[string]any{"input_tokens": 100}, "subagent_usage": map[string]any{"input_tokens": 20}}, "in", 6)
	finished(t, s)
	out := report(t, s, 1)
	if len(out.Tools) != 1 || out.Tools[0].Calls != 1 || out.Tools[0].Failed != 1 || out.Permissions.Asked != 1 || out.Permissions.Denied != 1 {
		t.Fatalf("bad facts: %+v", out)
	}
	if out.StopReason != "error" || out.ErrorCode != "upstream_rate_limited" || *out.Usage.InputTokens != 100 || *out.SubagentUsage.InputTokens != 20 {
		t.Fatalf("bad termination: %+v", out)
	}
	if out.Input.Text != "hello prompt" || out.Input.TextTruncated || out.Title != nil || out.TitleSource != "" {
		t.Fatalf("prompt text missing, attachment lines retained, or a title invented: %+v", out)
	}
	data, _ := json.Marshal(out)
	for _, secret := range []string{"private", "command", "content", "level", "phase", "title"} {
		if bytes.Contains(data, []byte(secret)) {
			t.Fatalf("unexpected %s in %s", secret, data)
		}
	}
}
func TestRecoveryPreservesCommittedReportBytes(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "complete", "usage": map[string]any{"output_tokens": 7}}, "in", 3)
	before := cloneState(s.states[sessionID])
	finished(t, s)
	first, err := os.ReadFile(s.reportPath(sessionID, 1))
	if err != nil {
		t.Fatal(err)
	}
	// 模拟报告已提交、pending 清理尚未提交时崩溃。
	if err = durableJSON(filepath.Join(s.folder(sessionID), "state.json"), before); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	second, _ := os.ReadFile(reopened.reportPath(sessionID, 1))
	if !bytes.Equal(first, second) || reopened.HasPending(sessionID) {
		t.Fatal("committed report rewritten during recovery")
	}
}
func TestCrashRecoveryAndBusyRollback(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	if err := s.Rejected(sessionID); err != nil {
		t.Fatal(err)
	}
	start(t, s, info)
	if s.states[sessionID].Pending.Turn.Index != 1 {
		t.Fatal("busy rejection created a gap")
	}
	appendEvent(t, s, "session/sendMessage", map[string]any{"message": "private"}, "out", 1)
	f, _ := os.OpenFile(s.eventPath(sessionID, s.states[sessionID]), os.O_APPEND|os.O_WRONLY, 0600)
	_, _ = f.Write([]byte(`{"half":`))
	_ = f.Close()
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	out := report(t, reopened, 1)
	if out.StopReason != "interrupted" || !out.Recovered || out.Usage != nil || out.Input.Text != "private" {
		t.Fatalf("bad recovery: %+v", out)
	}
}
func TestTurnCarriesPromptTextAndSealedTitle(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	long := strings.Repeat("长", maxInputTextChars+1)
	appendEvent(t, s, "session/sendMessage", map[string]any{"message": long + "\n[图片] .monkeyai/uploads/b1/a.png\t\"a.png\""}, "out", 1)
	// 用户轮次以 sendMessage 为准，引擎回显的 user_message 不覆盖。
	appendEvent(t, s, "event/stream", map[string]any{"type": "user_message", "data": map[string]any{"message": "echo must not override"}}, "in", 2)
	// 引擎在 turn/stopped 之前返回摘要；会话快照先更新，封存时把它固定进本轮。
	appendEvent(t, s, "event/stream", map[string]any{"type": "session_summary", "data": map[string]any{"summary": "模型摘要"}}, "in", 3)
	info.Title, info.TitleSource = ptr("模型摘要"), "agent"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "complete"}, "in", 4)
	finished(t, s)
	first := report(t, s, 1)
	if first.Input.Text != strings.Repeat("长", maxInputTextChars) || !first.Input.TextTruncated {
		t.Fatalf("prompt text not truncated by code points: %d %v", len(first.Input.Text), first.Input.TextTruncated)
	}
	if value(first.Title) != "模型摘要" || first.TitleSource != "agent" {
		t.Fatalf("sealed turn lost the model title: %+v", first)
	}
	encoded, _ := json.Marshal(first)
	for _, key := range []string{`"text":`, `"text_truncated":true`, `"title":"模型摘要"`, `"title_source":"agent"`} {
		if !bytes.Contains(encoded, []byte(key)) {
			t.Fatalf("missing %s in %s", key, encoded)
		}
	}
	// 改名只更新会话快照，不改写已封存的第 1 轮。
	// 引擎内部子代理没有 sendMessage，父 Agent 生成的提示词以首条 user_message 上报；标题取封存时的会话标题。
	info.Title, info.TitleSource = ptr("手动改名"), "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	stat, err := os.Stat(s.eventPath(sessionID, s.states[sessionID]))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Begin(Begin{Info: info, Input: Input{Kind: "agent"}, Seq: 4, Offset: stat.Size()}); err != nil {
		t.Fatal(err)
	}
	appendEvent(t, s, "event/stream", map[string]any{"type": "user_message", "data": map[string]any{"message": "子代理任务"}}, "in", 5)
	appendEvent(t, s, "event/stream", map[string]any{"type": "user_message", "data": map[string]any{"message": "后续消息不算开启输入"}}, "in", 6)
	appendEvent(t, s, "turn/stopped", map[string]any{"stop_reason": "complete"}, "in", 6)
	finished(t, s)
	second := report(t, s, 2)
	if second.Input.Text != "子代理任务" || second.Input.TextTruncated || value(second.Title) != "手动改名" || second.TitleSource != "user" {
		t.Fatalf("agent turn lost its generated prompt or carried a stale title: %+v", second)
	}
	if again := report(t, s, 1); value(again.Title) != "模型摘要" || again.TitleSource != "agent" {
		t.Fatal("rename rewrote a sealed turn")
	}
	encoded, _ = json.Marshal(second)
	if !bytes.Contains(encoded, []byte(`"text":"子代理任务"`)) {
		t.Fatalf("agent prompt missing from the report: %s", encoded)
	}
}
func TestLostResponseReconcilesWithoutDuplicateOrContentChange(t *testing.T) {
	accepted := int64(0)
	posts := 0
	puts := 0
	var original []byte
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer oauth" || r.Header.Get("X-MAI-Machine-ID") != machineID {
			t.Error("wrong authentication or host")
		}
		if r.Method == "PUT" {
			puts++
			fmt.Fprint(w, `{"state_seq":1,"acked_turn":0}`)
			return
		}
		posts++
		z, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		body, _ := io.ReadAll(z)
		_ = z.Close()
		if accepted == 0 {
			original = body
			accepted = 1
			w.WriteHeader(503)
			return
		}
		if !bytes.Equal(body, original) {
			t.Error("retry changed immutable payload")
		}
		w.WriteHeader(409)
		fmt.Fprint(w, `{"error":{"code":"cursor_mismatch","references":{"acked_turn":1}}}`)
	})
	start(t, s, info)
	finished(t, s)
	s.syncSession(context.Background(), sessionID)
	if s.states[sessionID].AckedTurn != 0 {
		t.Fatal("unconfirmed response advanced cursor")
	}
	delete(s.retry, uploadKey{sessionID, uploadTurns})
	s.syncSession(context.Background(), sessionID)
	if s.states[sessionID].AckedTurn != 1 || s.Status().PendingTurns != 0 || posts != 2 || puts != 1 {
		t.Fatalf("cursor did not converge: %+v posts=%d puts=%d", s.Status(), posts, puts)
	}
	if _, err := os.Stat(s.reportPath(sessionID, 1)); !os.IsNotExist(err) {
		t.Fatal("confirmed report not cleaned")
	}
}
func TestDeletionKeepsUnsyncedFactsAndPermanentErrorsStopRetry(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	finished(t, s)
	if err := s.Deleted(sessionID); err != nil {
		t.Fatal(err)
	}
	_ = os.RemoveAll(filepath.Join(s.opts.ProfileDir, "runtime", "sessions", sessionID))
	out := report(t, s, 1)
	if out.Index != 1 || s.states[sessionID].Session.DeletedAt == "" {
		t.Fatal("delete lost statistics")
	}
	s.failed(sessionID, uploadTurns, &controlplane.Error{Status: 410, Code: "session_not_registered"})
	if !s.states[sessionID].Purged || s.Status().PendingSessions != 0 {
		t.Fatal("410 treated as missing registration")
	}
}
func TestPolicyMissingAndDisabledAreCompatible(t *testing.T) {
	body := `{"settings":{}}`
	etag := "one"
	s, _ := fixture(t, func(w http.ResponseWriter, r *http.Request) { w.Header().Set("ETag", etag); fmt.Fprint(w, body) })
	s.refreshPolicy(context.Background())
	if s.Enabled() {
		t.Fatal("old server enabled reporting")
	}
	body = `{"settings":{"session_reporting":{"enabled":true,"level":"full"}}}`
	etag = "two"
	s.refreshPolicy(context.Background())
	if !s.Enabled() {
		t.Fatal("stats capability not enabled")
	}
	s.failed(sessionID, uploadTurns, &controlplane.Error{Status: 403, Code: "reporting_disabled"})
	if s.Enabled() || s.etag != "" {
		t.Fatal("disabled policy retained")
	}
}
func TestBackoffUsesRetryAfterAndConflictsAreHeld(t *testing.T) {
	s, _ := fixture(t, nil)
	s.failed(sessionID, uploadTurns, &controlplane.Error{Status: 429, Code: "rate_limited", RetryAfter: time.Hour})
	if time.Until(s.globalRetry) < 59*time.Minute {
		t.Fatal("Retry-After ignored")
	}
	before := time.Now()
	s.failed(sessionID, uploadTurns, &controlplane.Error{Status: 409, Code: "report_conflict"})
	if s.states[sessionID].TurnHeld != "report_conflict" {
		t.Fatal("conflicting report not marked as held")
	}
	expectRetry(t, s, uploadKey{sessionID, uploadTurns}, before, retryMaximum)
}

// expectRetry 核对退避落在 [before+want, now+want+1s]：抖动不超过 1 秒，慢磁盘上的落盘耗时不会让它误报。
func expectRetry(t *testing.T, s *Service, key uploadKey, before time.Time, want time.Duration) {
	t.Helper()
	at, ok := s.retry[key]
	if !ok || at.Before(before.Add(want)) || at.After(time.Now().Add(want+time.Second)) {
		t.Fatalf("retry for %v at %v, want about %v after %v", key, at, want, before)
	}
}
func TestUnresolvedSkillDoesNotExposeFreeText(t *testing.T) {
	skill := skillFor(map[string]Resource{}, "sensitive arbitrary text", "model", false)
	data, _ := json.Marshal(skill)
	if strings.Contains(string(data), "sensitive") || skill.Reason != "unresolved" {
		t.Fatalf("unsafe skill: %s", data)
	}
}

func TestAcknowledgedFilesAreCleanedAfterCrashAndContextIsFrozen(t *testing.T) {
	s, info := fixture(t, nil)
	start(t, s, info)
	info.Thinking.Effort = "low"
	finished(t, s)
	out := report(t, s, 1)
	if out.Thinking.Effort != "high" {
		t.Fatal("pending execution context changed with current settings")
	}
	st := cloneState(s.states[sessionID])
	st.AckedTurn = 1
	st.Bytes = 0
	// 确认游标已经提交，模拟文件回收前崩溃。
	if err := s.save(sessionID, st); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.cancel()
	if _, err := os.Stat(s.reportPath(sessionID, 1)); !os.IsNotExist(err) {
		t.Fatal("acknowledged report remained after restart")
	}
}

func TestParentPurgeTerminatesChildReporting(t *testing.T) {
	s, info := fixture(t, nil)
	child := *info
	child.ID = "10000000-0000-4000-8000-000000000002"
	child.Parent = &store.Parent{SessionID: info.ID}
	if err := s.Register(&child, false); err != nil {
		t.Fatal(err)
	}
	s.failed(info.ID, uploadTurns, &controlplane.Error{Status: 410, Code: "session_not_registered"})
	if !s.states[child.ID].Purged || s.Status().PendingSessions != 0 {
		t.Fatal("purged parent left a child permanently queued")
	}
}

func TestUnknownToolNamesAreNotUploadedAsFreeText(t *testing.T) {
	for _, name := range []string{"private prompt as tool name", "mcp__known__private prompt"} {
		tool := classify(name, map[string]Resource{"mcp/known": {ID: connectorID, Kind: "connector"}})
		data, _ := json.Marshal(tool)
		if bytes.Contains(data, []byte("private prompt")) {
			t.Fatalf("untrusted tool name leaked: %s", data)
		}
	}
}
