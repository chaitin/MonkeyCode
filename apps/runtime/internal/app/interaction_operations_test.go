// [INPUT]: 依赖真实远程 ACP、签名访问上下文、审批队列与引擎适配器。
// [OUTPUT]: 验证版本化请求、回答受理、断线与迟到回答的跨层语义。
// [POS]: 多端审批的应用集成；引擎实际收到的回答次数作为副作用证据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/google/uuid"
)

func interactionFrame(t *testing.T, wire *remoteTestTransport, method string) jsonrpc.Message {
	t.Helper()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case raw := <-wire.out:
			var message jsonrpc.Message
			if json.Unmarshal(raw, &message) != nil {
				t.Fatal("bad frame")
			}
			if message.Method == method {
				return message
			}
		case <-timer.C:
			t.Fatalf("missing %s", method)
			return jsonrpc.Message{}
		}
	}
}

func TestOversizedInteractionAnswerIsRejectedBeforeAcceptance(t *testing.T) {
	a, auth, gate, sessionID, wire, conn := queueOperationFixture(t)
	a.clients.SetInteractionReplies(conn, true)
	question := json.RawMessage(`{"header":"Q","question":"Choose","options":[],"multiSelect":false}`)
	for _, handler := range a.engine.Handlers().Question {
		handler(&engine.QuestionRequest{SessionID: sessionID, RequestID: "question", Questions: []engine.Question{question}})
	}
	frame := interactionFrame(t, wire, "_monkeyai/session/question")
	var params map[string]any
	if err := json.Unmarshal(frame.Params, &params); err != nil {
		t.Fatal(err)
	}
	version := params["_meta"].(map[string]any)["interactionVersion"]
	answerID := uuid.NewString()
	answer := map[string]any{"header": "Q", "question": "Choose", "selected": []string{strings.Repeat("<", 22_000)}}
	input := map[string]any{"sessionId": sessionID, "requestId": "question", "interactionVersion": version, "answerId": answerID, "response": map[string]any{"answers": []any{answer}}, "_meta": map[string]any{"operationId": answerID}}
	encoded, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/session/interaction/answer", "params": input})
	wire.in <- encoded
	reply := operationReply(t, wire)
	if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "interaction_answer_too_large" {
		t.Fatalf("oversized answer: %+v", reply.Error)
	}
	if _, err := a.operations.Get(auth.Authority().Identity(), answerID); err == nil {
		t.Fatal("rejected answer created an operation")
	}
	if _, err := os.Stat(gate + ".answers"); !os.IsNotExist(err) {
		t.Fatal("rejected answer reached the engine")
	}
	answer["selected"] = []string{"short answer"}
	reply, _ = fileProjectionRPC(t, wire, "_monkeyai/session/interaction/answer", input)
	if reply.Error != nil {
		t.Fatalf("edited answer: %+v", reply.Error)
	}
	data, err := os.ReadFile(gate + ".answers")
	if err != nil || string(data) != "question\n" {
		t.Fatalf("engine answer count: %q %v", data, err)
	}
}

func TestInteractionAnswerUsesOneOperationAndSurvivesControllerDisconnect(t *testing.T) {
	a, authorization, gate, sessionID, first, original := queueOperationFixture(t)
	a.clients.SetInteractionReplies(original, true)
	second := newRemoteTestTransport()
	other, err := a.ConnectRemote(context.Background(), second, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	a.clients.SetInteractionReplies(other, true)
	a.sessions.Touch(sessionID, other)
	for _, handler := range a.engine.Handlers().Permission {
		handler(&engine.PermissionRequest{SessionID: sessionID, RequestID: "approval", ToolCallID: "tool", Tool: "Write"})
	}
	request := interactionFrame(t, first, "session/request_permission")
	_ = interactionFrame(t, second, "session/request_permission")
	var params struct {
		Meta struct {
			RequestID string `json:"requestId"`
			Version   string `json:"interactionVersion"`
			Method    string `json:"answerMethod"`
		} `json:"_meta"`
	}
	if json.Unmarshal(request.Params, &params) != nil || params.Meta.Method != "_monkeyai/session/interaction/answer" || params.Meta.Version == "" {
		t.Fatalf("missing reply protocol: %s", request.Params)
	}
	if err := os.WriteFile(gate+".pause-answer", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	answerID := uuid.NewString()
	input := map[string]any{"sessionId": sessionID, "requestId": "approval", "interactionVersion": params.Meta.Version, "answerId": answerID, "response": map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": "allow"}}, "_meta": map[string]any{"operationId": answerID}}
	send := func(wire *remoteTestTransport, input map[string]any) {
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 31, "method": params.Meta.Method, "params": input})
		wire.in <- data
	}
	send(first, input)
	waitQueueCondition(t, func() bool { _, err := os.Stat(gate + ".answers"); return err == nil })
	original.Close()
	cancelled := interactionFrame(t, second, "_monkeyai/session/request_cancelled")
	var notification map[string]any
	_ = json.Unmarshal(cancelled.Params, &notification)
	if notification["interactionVersion"] != params.Meta.Version {
		t.Fatalf("cancellation lost version: %s", cancelled.Params)
	}
	if err := os.WriteFile(gate+".release-answer", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	waitQueueCondition(t, func() bool {
		result, err := a.operations.Get(authorization.Authority().Identity(), answerID)
		return err == nil && result.State == operation.Completed
	})
	send(second, input)
	if reply := operationReply(t, second); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	input["answerId"] = uuid.NewString()
	input["_meta"] = map[string]any{"operationId": input["answerId"]}
	send(second, input)
	if reply := operationReply(t, second); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "already_resolved" {
		t.Fatalf("late answer: %+v", reply.Error)
	}
	data, err := os.ReadFile(gate + ".answers")
	if err != nil || string(data) != "approval\n" {
		t.Fatalf("engine answered twice: %s %v", data, err)
	}
}
