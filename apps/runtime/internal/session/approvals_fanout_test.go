// [INPUT]: 依赖实际 JSON-RPC、观察者登记和交互落盘。
// [OUTPUT]: 验证多端投递、首答仲裁、落选取消、无观察者等待与失效答案拒绝；确认失效独立落盘、幂等转发且不冒充用户决定。
// [POS]: 审批扇出的并发回归；直接统计引擎收到的回答数。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestQuestionInvalidationIsPersistedAndForwardedWithoutUserCancellation(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	entry.Kind = "question"
	entry.Method = "_monkeyai/session/question"
	queue.deps.RespondQuestion = func(_ context.Context, id string, answers []json.RawMessage, cancelled, invalidated bool) error {
		calls.Add(1)
		if id != "request" || len(answers) != 0 || cancelled || !invalidated {
			t.Errorf("wrong engine response: %s %v %v %v", id, answers, cancelled, invalidated)
		}
		return nil
	}
	client, wire := testClient(t, registry, nil)
	registry.Watch("session", client)
	queue.Enqueue("session", entry)
	_ = readInteraction(t, wire)
	answerID := uuid.NewString()
	response := json.RawMessage(`{"invalidated":true}`)
	record, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, client)
	if err != nil {
		t.Fatal(err)
	}
	if record.State != "resolved" || calls.Load() != 1 {
		t.Fatalf("invalidation not resolved: %+v", record)
	}
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, client); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatal("retry forwarded invalidation twice")
	}
	stored, err := queue.deps.Journal.Get("session", entry.Version)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(stored.Response), `"invalidated":true`) || strings.Contains(string(stored.Response), `"cancelled":true`) {
		t.Fatalf("invalidation lost in journal: %+v", stored)
	}
}

func TestQuestionInvalidationCannotIncludeUserDecisions(t *testing.T) {
	for _, response := range []string{`{"invalidated":true,"cancelled":true}`, `{"invalidated":true,"answers":[{"selected":["yes"]}]}`} {
		if _, err := normalizeAnswer("question", json.RawMessage(response)); err == nil {
			t.Fatalf("mixed response accepted: %s", response)
		}
	}
}

func approvalFixture(t *testing.T) (*Registry, *ApprovalQueue, *Interaction, *atomic.Int64) {
	t.Helper()
	registry := NewRegistry(nil)
	var calls atomic.Int64
	queue := NewApprovalQueue(ApprovalDeps{Targets: registry.Controllers, Alive: registry.Alive, Journal: store.NewInteractions(t.TempDir()), Exists: func(string) bool { return true }, Flush: func(string) {}, Log: func(string) {}, RespondPermission: func(context.Context, string, bool, bool) error { calls.Add(1); return nil }, RespondQuestion: func(context.Context, string, []json.RawMessage, bool, bool) error { calls.Add(1); return nil }})
	t.Cleanup(func() { queue.Clear("session") })
	return registry, queue, &Interaction{Kind: "permission", RequestID: "request", Method: "session/request_permission", Params: map[string]any{"sessionId": "session", "toolCall": map[string]any{"toolCallId": "tool"}}}, &calls
}

func readInteraction(t *testing.T, wire *clientTransport) jsonrpc.Message {
	t.Helper()
	select {
	case raw := <-wire.outgoing:
		var message jsonrpc.Message
		if err := json.Unmarshal(raw, &message); err != nil {
			t.Fatal(err)
		}
		return message
	case <-time.After(time.Second):
		t.Fatal("missing interaction frame")
		return jsonrpc.Message{}
	}
}

func TestEveryControllerReceivesApprovalAndOnlyFirstAnswerReachesEngine(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	first, a := testClient(t, registry, nil)
	registry.Watch("session", first)
	second, b := testClient(t, registry, nil)
	registry.Watch("session", second)
	_, unrelated := testClient(t, registry, nil)
	capability, capWire := testClient(t, registry, nil)
	registry.SetCapability(capability, true)
	registry.Watch("session", capability)
	queue.Enqueue("session", entry)
	aRequest, bRequest := readInteraction(t, a), readInteraction(t, b)
	if aRequest.Method != entry.Method || bRequest.Method != entry.Method {
		t.Fatal("not fanned out")
	}
	for _, wire := range []*clientTransport{unrelated, capWire} {
		select {
		case <-wire.outgoing:
			t.Fatal("non-controller got approval")
		default:
		}
	}
	answerID := uuid.NewString()
	response := json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`)
	result, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, first)
	if err != nil || result.State != "resolved" || calls.Load() != 1 {
		t.Fatalf("first answer: %+v %v", result, err)
	}
	closed := readInteraction(t, b)
	if closed.Method != "_monkeyai/session/request_cancelled" {
		t.Fatalf("losing prompt remains: %s", closed.Method)
	}
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, uuid.NewString(), response, second); !errors.Is(err, store.ErrInteractionResolved) {
		t.Fatalf("late answer: %v", err)
	}
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, first); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatal("answer retried against engine")
	}
}

func TestLaterObserverCanAnswerWithoutDisconnectingTheOriginalController(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	first, a := testClient(t, registry, nil)
	registry.Watch("session", first)
	queue.Enqueue("session", entry)
	_ = readInteraction(t, a)
	second, b := testClient(t, registry, nil)
	registry.Watch("session", second)
	queue.Deliver("session")
	_ = readInteraction(t, b)
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, uuid.NewString(), json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"reject"}}`), second); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || readInteraction(t, a).Method != "_monkeyai/session/request_cancelled" {
		t.Fatal("new observer could not resolve the shared interaction")
	}
}

func TestNoObserverAndMalformedRepliesCannotDecideApproval(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	queue.Enqueue("session", entry)
	if calls.Load() != 0 {
		t.Fatal("no observer was treated as rejection")
	}
	client, wire := testClient(t, registry, nil)
	registry.Watch("session", client)
	queue.Deliver("session")
	_ = readInteraction(t, wire)
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, uuid.NewString(), json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"made-up"}}`), client); err == nil {
		t.Fatal("invalid option decided approval")
	}
	if calls.Load() != 0 {
		t.Fatal("invalid option reached engine")
	}
	queue.Cancel("session", "request")
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, uuid.NewString(), json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`), client); !errors.Is(err, store.ErrInteractionResolved) {
		t.Fatal(err)
	}
}

func TestApprovalCannotReachAnyControllerBeforePersistenceSucceeds(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "runtime"), 0o700); err != nil {
		t.Fatal(err)
	}
	blocked := filepath.Join(root, "runtime", "interactions")
	if err := os.WriteFile(blocked, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	queue.deps.Journal = store.NewInteractions(root)
	client, wire := testClient(t, registry, nil)
	registry.Watch("session", client)
	queue.Enqueue("session", entry)
	if entry.Version != "" || calls.Load() != 0 {
		t.Fatal("failed persistence was accepted")
	}
	select {
	case <-wire.outgoing:
		t.Fatal("unrecorded request was delivered")
	default:
	}
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	queue.Deliver("session")
	if readInteraction(t, wire).Method != entry.Method {
		t.Fatal("request did not recover after disk repair")
	}
}

func TestUnconfirmedAnswerCannotBeReplacedOrSentAgain(t *testing.T) {
	registry, queue, entry, calls := approvalFixture(t)
	client, wire := testClient(t, registry, nil)
	registry.Watch("session", client)
	queue.deps.RespondPermission = func(context.Context, string, bool, bool) error {
		calls.Add(1)
		return errors.New("engine acknowledgement lost")
	}
	queue.Enqueue("session", entry)
	_ = readInteraction(t, wire)
	answerID := uuid.NewString()
	response := json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`)
	record, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, client)
	if err == nil || record.State != "outcome_unknown" {
		t.Fatalf("unconfirmed answer: %+v %v", record, err)
	}
	if repeated, err := queue.Answer(context.Background(), "session", "request", entry.Version, answerID, response, client); err != nil || repeated.State != "outcome_unknown" {
		t.Fatalf("repeat: %+v %v", repeated, err)
	}
	if _, err := queue.Answer(context.Background(), "session", "request", entry.Version, uuid.NewString(), response, client); !errors.Is(err, store.ErrInteractionResolved) {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("engine called %d times", calls.Load())
	}
}
