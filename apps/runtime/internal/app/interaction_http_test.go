// [INPUT]: 依赖实际审批投递、独立访问身份、HTTP 读取和引擎应答记录。
// [OUTPUT]: 验证大交互只传引用、跨连接拒绝、版本校验及首答后正文失效。
// [POS]: 交互控制与数据通道的跨层回归，统计引擎实际收到的答案。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/google/uuid"
)

func interactionHTTP(t *testing.T, a *App, auth *access.Context, reference map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/interaction/get", "params": reference})
	r := httptest.NewRequest(http.MethodPost, "/read/interaction", bytes.NewReader(body))
	ctx, stop := auth.Attach(r.Context())
	defer stop()
	w := httptest.NewRecorder()
	a.interactionReadHTTP(w, r.WithContext(ctx), auth)
	return w
}

func TestLargeInteractionBodiesBindDeliveryAndKeepFirstAnswer(t *testing.T) {
	a, auth, gate, sessionID, first, original := queueOperationFixture(t)
	initialize := map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"interactionReplies": true, "interactionHTTP": true}}}
	fileProjectionRPC(t, first, "initialize", initialize)
	_, otherAuth, _ := remoteAppWithIdentity(t, auth.Authority().Identity(), access.SessionRead, access.SessionControl)
	second := newRemoteTestTransport()
	other, err := a.ConnectRemote(context.Background(), second, otherAuth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(other.Close)
	fileProjectionRPC(t, second, "initialize", initialize)
	a.sessions.Touch(sessionID, other)
	large := strings.Repeat("审批正文👋", 200_000)
	input, _ := json.Marshal(map[string]any{"content": large})
	for _, handler := range a.engine.Handlers().Permission {
		handler(&engine.PermissionRequest{SessionID: sessionID, RequestID: "large-approval", ToolCallID: "tool", Tool: "Write", Input: input})
	}
	refs := []map[string]any{}
	for _, wire := range []*remoteTestTransport{first, second} {
		request := interactionFrame(t, wire, "_monkeyai/session/interaction/request")
		var reference map[string]any
		if len(request.Params) > 1024 || json.Unmarshal(request.Params, &reference) != nil {
			t.Fatal("interaction body remained in control request")
		}
		refs = append(refs, reference)
	}
	if refs[0]["deliveryId"] == refs[1]["deliveryId"] || refs[0]["interactionVersion"] != refs[1]["interactionVersion"] {
		t.Fatal("wrong delivery or interaction identity")
	}
	for i, authorization := range []*access.Context{auth, otherAuth} {
		w := interactionHTTP(t, a, authorization, refs[i])
		if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(large)) {
			t.Fatalf("body read: %d %d bytes", w.Code, w.Body.Len())
		}
	}
	for i := 0; i < cap(a.readSlots); i++ {
		a.readSlots <- struct{}{}
	}
	reserved := interactionHTTP(t, a, auth, refs[0])
	for i := 0; i < cap(a.readSlots); i++ {
		<-a.readSlots
	}
	if reserved.Code != http.StatusOK {
		t.Fatal("ordinary reads consumed the interaction reservation")
	}
	for i := 0; i < cap(a.interactionReadSlots); i++ {
		a.interactionReadSlots <- struct{}{}
	}
	busy := interactionHTTP(t, a, auth, refs[0])
	for i := 0; i < cap(a.interactionReadSlots); i++ {
		<-a.interactionReadSlots
	}
	if busy.Code != http.StatusTooManyRequests {
		t.Fatal("interaction reads were unbounded")
	}
	if w := interactionHTTP(t, a, otherAuth, refs[0]); w.Code == http.StatusOK {
		t.Fatal("another connection consumed the delivery")
	}
	wrong := map[string]any{}
	for key, value := range refs[0] {
		wrong[key] = value
	}
	wrong["interactionVersion"] = uuid.NewString()
	if w := interactionHTTP(t, a, auth, wrong); w.Code == http.StatusOK {
		t.Fatal("wrong interaction version was readable")
	}
	_, readOnly, _ := remoteAppWithIdentity(t, auth.Authority().Identity(), access.SessionRead)
	if w := interactionHTTP(t, a, readOnly, refs[0]); w.Code != http.StatusForbidden {
		t.Fatal("read-only observer read a control interaction")
	}
	answerID := uuid.NewString()
	answer := map[string]any{"sessionId": sessionID, "requestId": "large-approval", "interactionVersion": refs[1]["interactionVersion"], "answerId": answerID, "response": map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": "allow"}}, "_meta": map[string]any{"operationId": answerID}}
	if reply := uploadRPC(t, second, "_monkeyai/session/interaction/answer", answer); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	closed := interactionFrame(t, first, "_monkeyai/session/request_cancelled")
	if !bytes.Contains(closed.Params, []byte(refs[0]["interactionVersion"].(string))) {
		t.Fatal("losing delivery was not cancelled")
	}
	if w := interactionHTTP(t, a, auth, refs[0]); w.Code == http.StatusOK {
		t.Fatal("resolved interaction body still readable")
	}
	data, err := os.ReadFile(gate + ".answers")
	if err != nil || string(data) != "large-approval\n" {
		t.Fatalf("engine answers: %q %v", data, err)
	}
	original.Close()
}

func TestQuestionBodyReconnectKeepsVersionAndInvalidatesOldDelivery(t *testing.T) {
	a, auth, gate, sessionID, wire, conn := queueOperationFixture(t)
	initialize := map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"interactionReplies": true, "interactionHTTP": true}}}
	fileProjectionRPC(t, wire, "initialize", initialize)
	large := strings.Repeat("问题正文👋", 200_000)
	question, _ := json.Marshal(map[string]any{"header": "Question", "question": large, "options": []any{map[string]any{"label": "Yes", "description": ""}}, "multiSelect": false})
	for _, handler := range a.engine.Handlers().Question {
		handler(&engine.QuestionRequest{SessionID: sessionID, RequestID: "large-question", Questions: []engine.Question{question}})
	}
	frame := interactionFrame(t, wire, "_monkeyai/session/interaction/request")
	var original map[string]any
	if json.Unmarshal(frame.Params, &original) != nil {
		t.Fatal("bad reference")
	}
	conn.Close()
	select {
	case <-conn.Closed():
	case <-time.After(time.Second):
		t.Fatal("controller did not close")
	}
	if w := interactionHTTP(t, a, auth, original); w.Code == http.StatusOK {
		t.Fatal("closed delivery remained readable")
	}
	if _, err := os.Stat(gate + ".answers"); !os.IsNotExist(err) {
		t.Fatal("disconnect answered the question")
	}
	next := newRemoteTestTransport()
	reconnected, err := a.ConnectRemote(context.Background(), next, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reconnected.Close)
	fileProjectionRPC(t, next, "initialize", initialize)
	a.sessions.Touch(sessionID, reconnected)
	frame = interactionFrame(t, next, "_monkeyai/session/interaction/request")
	var reference map[string]any
	if json.Unmarshal(frame.Params, &reference) != nil || reference["interactionVersion"] != original["interactionVersion"] || reference["deliveryId"] == original["deliveryId"] {
		t.Fatal("reconnect lost interaction identity")
	}
	w := interactionHTTP(t, a, auth, reference)
	if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(large)) {
		t.Fatal("reconnected question lost body")
	}
}
