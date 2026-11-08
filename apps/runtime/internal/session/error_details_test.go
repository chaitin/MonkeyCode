// [INPUT]: 依赖真实引擎错误事件与 ACP 更新转换。
// [OUTPUT]: 验证错误详情在实时通知与历史重放通知中保持一致，旧记录和临时重试保持兼容。
// [POS]: session 错误传输回归，与 store 的持久历史测试互补。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestErrorNotificationPreservesOriginalText(t *testing.T) {
	raw := "API error 502: {\"error\":{\"type\":\"invalid_request_error\",\"message\":\"请新建会话\"}}\n"
	outcome := translateEngineEvent(&engine.Event{Type: "error", Data: map[string]any{"error": raw}}, &eventSession{}, nil)
	if len(outcome.Updates) != 1 || outcome.LastError == nil || *outcome.LastError != "upstream_rejected" || !outcome.LastErrorInTranscript {
		t.Fatalf("unexpected error outcome: %#v", outcome)
	}
	update := outcome.Updates[0]
	if !reflect.DeepEqual(update["_meta"], map[string]any{"reason": "upstream_rejected", "rawError": raw}) {
		t.Fatalf("lost error detail: %#v", update)
	}
	if !reflect.DeepEqual(update, errorUpdate(store.ErrorPart(raw))) {
		t.Fatal("live and replay notifications differ")
	}
	legacy := errorUpdate(&store.Part{Type: "error", Reason: "engine_cancelled"})
	if !reflect.DeepEqual(legacy["_meta"], map[string]any{"reason": "engine_cancelled"}) {
		t.Fatalf("legacy notification gained fabricated details: %#v", legacy)
	}
	retry := translateEngineEvent(&engine.Event{Type: "error", Data: map[string]any{"kind": "transient_retry", "error": raw, "attempt": 1}}, &eventSession{}, nil)
	if retry.LastError != nil || len(retry.Updates) != 1 || retry.Updates[0]["sessionUpdate"] != "agent_thought_chunk" {
		t.Fatal("transient retry became a terminal error")
	}
}
