package promptaudit

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/promptaudit/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

const testID = "bcebd40e-52d3-4b23-ab2e-bf072a243c77"
const modelID = "36c58784-73dc-494b-895a-65919513f53d"

type fixture struct {
	owner         string
	calls, writes int
	result        string
	err           error
	v             verdict
}

func (f *fixture) RulePrompt(context.Context, string) (string, error)  { return "规则正文", nil }
func (f *fixture) AuditPrompt(context.Context, string) (string, error) { return "技能正文", nil }
func (f *fixture) SaveRuleAudit(_ context.Context, p sqlc.SaveRuleAuditParams) (int64, error) {
	f.owner = "rule"
	f.v = verdict{p.Safe, p.Reason}
	f.writes++
	return 1, nil
}
func (f *fixture) SaveSkillAudit(_ context.Context, p sqlc.SaveSkillAuditParams) (int64, error) {
	f.owner = "skill"
	f.v = verdict{p.Safe, p.Reason}
	f.writes++
	return 1, nil
}
func (f *fixture) AuditText(_ context.Context, id, system, prompt string) (string, error) {
	if id != modelID || system == "" {
		panic("未使用指定模型或缺少审计指令")
	}
	f.calls++
	return f.result, f.err
}
func TestAuditEndpoint(t *testing.T) {
	f := &fixture{}
	router := chi.NewRouter()
	(&Service{f, f, f}).RegisterAdmin(router)
	send := func(payload map[string]any, status int) string {
		t.Helper()
		data, _ := json.Marshal(payload)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/prompt-audits", strings.NewReader(string(data))))
		if w.Code != status {
			t.Fatalf("status=%d, body=%s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	in := map[string]any{"model_id": modelID, "rule_id": testID, "prompt": "规则正文"}
	f.result = `{"safe":true,"reason":null}`
	send(in, 200)
	if f.owner != "rule" || !f.v.Safe || f.v.Reason != nil {
		t.Fatal(f)
	}
	in["skill_id"] = testID
	send(in, 400)
	in["skill_id"] = nil
	send(in, 400)
	in["skill_id"] = testID
	delete(in, "rule_id")
	send(in, 409)
	in["prompt"] = "技能正文"
	f.result = `{"safe":false,"reason":"可能披露用户数据"}`
	send(in, 200)
	if f.owner != "skill" || f.v.Safe || f.v.Reason == nil || *f.v.Reason != "可能披露用户数据" {
		t.Fatal(f)
	}
	f.result = `{"safe":false}`
	send(in, 502)
	f.err = &web.Error{Status: 504, Code: "audit_timeout"}
	if !strings.Contains(send(in, 504), "audit_timeout") {
		t.Fatal("缺少超时错误码")
	}
	if f.writes != 2 || f.calls != 4 {
		t.Fatalf("calls=%d writes=%d", f.calls, f.writes)
	}
	delete(in, "skill_id")
	send(in, 400)
	in["rule_id"] = "not-id"
	send(in, 400)
	in["rule_id"] = testID
	delete(in, "model_id")
	send(in, 400)
}
func TestRejectUntrustedVerdicts(t *testing.T) {
	for _, v := range []string{`{}`, `{"safe":null}`, `{"safe":"true"}`, `{"safe":true,"safe":false,"reason":"a"}`, `{"safe":true,"reason":"reason"}`, `{"safe":false,"reason":" "}`, `{"safe":true} {}`, `{"safe":true,"extra":1}`, "拒绝回答"} {
		if _, err := parseVerdict(v); err == nil {
			t.Errorf("unexpected verdict: %q", v)
		}
	}
}
