package engine

import (
	"encoding/json"
	"testing"
)

func TestScheduleVerificationAcceptsOnlyCurrentEngineReceipt(t *testing.T) {
	e, _, _, _ := fakeEngine(t)
	var stopped *TurnStopped
	e.handlers.TurnStopped = append(e.handlers.TurnStopped, func(v *TurnStopped) { stopped = v })
	for _, tc := range []struct {
		name    string
		receipt any
		want    string
	}{
		{"通过", map[string]string{"token": "current", "outcome": "passed"}, ""},
		{"缺失", nil, "schedule_verification_missing"},
		{"旧轮次", map[string]string{"token": "old", "outcome": "passed"}, "schedule_verification_missing"},
		{"条件未满足", map[string]string{"token": "current", "outcome": "unmet"}, "schedule_requirements_unmet"},
		{"超时", map[string]string{"token": "current", "outcome": "timeout"}, "schedule_verification_timeout"},
		{"容量不足", map[string]string{"token": "current", "outcome": "evidence_limit"}, "schedule_verification_limit"},
		{"服务未完成", map[string]string{"token": "current", "outcome": "review_service_error"}, "schedule_review_service_error"},
		{"报告无效", map[string]string{"token": "current", "outcome": "review_invalid_report"}, "schedule_review_invalid_report"},
		{"报告截断", map[string]string{"token": "current", "outcome": "review_truncated"}, "schedule_review_truncated"},
		{"验收取消", map[string]string{"token": "current", "outcome": "review_cancelled"}, "schedule_review_cancelled"},
		{"无效回执", "passed", "schedule_verification_missing"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stopped = nil
			wire, err := json.Marshal(map[string]any{"session_id": "s", "stop_reason": "complete", "text": "任务已完成", "schedule_verification": tc.receipt})
			if err != nil {
				t.Fatal(err)
			}
			e.dispatch("turn/stopped", wire)
			if stopped == nil {
				t.Fatal("缺少轮次结束事件")
			}
			if got := stopped.ScheduleVerification.FailureFor("current"); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
