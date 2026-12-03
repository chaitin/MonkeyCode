package stats

import (
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func TestAdoptionRequiresObservedUsage(t *testing.T) {
	s, owner, _ := fixture(t)
	sid, rule := resource.ID(), resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, owner, sid, "合成会话", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	exec(t, s, "UPDATE reporting_backfill SET phase='complete', read_new=true")
	exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['rule'] WHERE session_id=$1", sid)
	exec(t, s, "INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available) VALUES($1,'snapshot',$2::uuid::text,$2,'rule',true,true)", sid, rule)
	read := func() map[string]any {
		out := request(t, s, "/statistics/session-reporting/resources/panel?kind=rule", 200)
		return out["items"].([]any)[0].(map[string]any)
	}
	row := read()
	number(t, row, "available", 1)
	if row["adopted"] != nil {
		t.Fatal("仅有可用快照不能判断未采用")
	}
	exec(t, s, "UPDATE session_turns SET usage_covered_types=ARRAY['rule'] WHERE session_id=$1", sid)
	number(t, read(), "adopted", 0)
}

func TestResourcePanelHourlyWindow(t *testing.T) {
	s, user, _ := fixture(t)
	sid := resource.ID()
	now := s.now()
	conversationSession(t, s, user, sid, "小时窗口", now.Add(-48*time.Hour))
	for i, offset := range []time.Duration{-24*time.Hour - time.Second, -24 * time.Hour, -90 * time.Minute, -80 * time.Minute, -10 * time.Minute, 0} {
		conversationTurn(t, s, sid, i+1, now.Add(offset), "complete", nil, 0, 0)
	}
	exec(t, s, "UPDATE reporting_backfill SET phase='complete',read_new=true")
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&days=1", 200)
	number(t, out["summary"].(map[string]any), "uses", 4)
	number(t, out["previous_summary"].(map[string]any), "uses", 1)
	trend := out["trend"].([]any)
	if len(trend) != 3 {
		t.Fatalf("期望三个有使用记录的小时，得到 %d", len(trend))
	}
	middle := trend[1].(map[string]any)
	number(t, middle, "uses", 2)
	if middle["day"] != now.Add(-90*time.Minute).In(time.FixedZone("上海", 8*3600)).Format("2006-01-02 15:00") {
		t.Fatal("趋势未按上海时间整点分组")
	}
}

func TestPanelGroupsAllNullExpertsAsGeneral(t *testing.T) {
	s, user, _ := fixture(t)
	sid := resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, user, sid, "测试", at)
	exec(t, s, "SELECT reporting_seed_catalog($1)", user)
	for i := 1; i <= 4; i++ {
		conversationTurn(t, s, sid, i, at, "complete", nil, 0, 0)
	}
	conversationTurn(t, s, sid, 5, at.AddDate(0, 0, -30), "complete", nil, 0, 0)
	exec(t, s, "UPDATE session_turns SET expert_known=(turn_index<>2),expert_id=CASE WHEN turn_index=4 THEN '00000000-0000-8000-8000-000000000001'::uuid END WHERE session_id=$1 AND turn_index>1", sid)
	exec(t, s, "UPDATE reporting_backfill SET phase='complete',read_new=true")
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&resource=general", 200)
	number(t, out["summary"].(map[string]any), "resources", 2)
	prior := out["previous_summary"].(map[string]any)
	number(t, prior, "resources", 1)
	number(t, prior, "uses", 1)
	number(t, out["summary"].(map[string]any), "uses", 4)
	week := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&days=7", 200)
	if week["previous_summary"] != nil {
		t.Fatal("上周无数据，不应构造零基线")
	}
	rows := out["items"].([]any)
	if len(rows) != 2 {
		t.Fatalf("期望通用助理及一个目录专家，得到 %d 组", len(rows))
	}
	general := rows[0].(map[string]any)
	if general["key"] != "general" {
		t.Fatal("缺少通用助理分组")
	}
	number(t, general, "uses", 3)
	number(t, general, "tasks", 1)
	number(t, out["trend"].([]any)[0].(map[string]any), "uses", 3)
	day := out["card_trend"].([]any)[0].(map[string]any)
	number(t, day, "resources", 2)
	number(t, day, "users", 1)
	number(t, day, "tasks", 1)
	number(t, day, "uses", 4)
}

func TestResourcePanelStrictAdoption(t *testing.T) {
	s, user, _ := fixture(t)
	path := "/statistics/session-reporting/resources/panel?kind=skill"
	if request(t, s, path, 200)["enabled"] != false {
		t.Fatal("迁移未完成时应保持旧面板")
	}
	exec(t, s, "UPDATE reporting_backfill SET phase='complete',read_new=true")
	exec(t, s, "SELECT reporting_seed_catalog($1)", user)
	const skill = "00000000-0000-8000-8001-000000000001"
	at := s.now().Add(-time.Hour)
	for i := 0; i < 3; i++ {
		sid := resource.ID()
		conversationSession(t, s, user, sid, "合成任务", at)
		conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
		conversationTurn(t, s, sid, 2, at.Add(time.Minute), "complete", nil, 0, 0)
		if i != 2 {
			exec(t, s, "INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available) VALUES($1,'snapshot','skill',$2,'skill',true,true)", sid, skill)
			exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['skill'] WHERE session_id=$1 AND turn_index=1", sid)
		}
		idx := 2
		if i == 0 {
			idx = 1
		}
		exec(t, s, "INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,resource_id,use_count,failed_count) VALUES($1,$2,'skill',$3,2,1)", sid, idx, skill)
	}
	out := request(t, s, path, 200)
	items := out["items"].([]any)
	if len(items) != 1 {
		t.Fatal(len(items))
	}
	row := items[0].(map[string]any)
	number(t, row, "available", 2)
	number(t, row, "adopted", 1)
	number(t, row, "tasks", 3)
	number(t, row, "uses", 6)
	number(t, row, "failed", 3)
	if len(request(t, s, path+"&user=不存在的成员", 200)["items"].([]any)) != 0 {
		t.Fatal("成员筛选未生效")
	}
}

func TestNewContentSearchScopeAndRollback(t *testing.T) {
	s, owner, _ := fixture(t)
	outside := resource.ID()
	exec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'其他员工','another@invalid')", outside)
	at := s.now().Add(-time.Hour)
	for _, uid := range []string{owner, outside} {
		sid := resource.ID()
		conversationSession(t, s, uid, sid, "测试任务", at)
		conversationTurn(t, s, sid, 1, at, "complete", "旧路径", 0, 0)
		exec(t, s, "INSERT INTO session_turn_content(session_id,turn_index,input_text) VALUES($1,1,'验收%_a')", sid)
	}
	search := func(token string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/statistics/conversations?content="+url.QueryEscape(token), nil)
		s.conversations(w, r, memberscope.Managed(owner, []string{owner}))
		var out struct {
			Items []struct {
				User string `json:"user_id"`
			} `json:"items"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || len(out.Items) != want {
			t.Fatal("正文搜索范围错误", w.Code, err, len(out.Items))
		}
		for _, item := range out.Items {
			if item.User != owner {
				t.Fatal("正文命中跨越成员范围")
			}
		}
	}
	search("验收", 0)
	exec(t, s, "UPDATE reporting_backfill SET phase='complete',read_new=true")
	search("%_A", 1)
	search("旧路径", 0)
	exec(t, s, "UPDATE reporting_backfill SET read_new=false")
	search("%_A", 0)
	search("旧路径", 1)
}
