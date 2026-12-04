package session

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestVersionedBatchReplayAndPurge(t *testing.T) {
	s, auth, user, token := sessionDBFixture(t)
	policy := &indexSettings{enabled: true, level: "stats"}
	s.WithReportingSettings(policy).WithPurgeAuthorizer(func(context.Context) bool { return true })
	router := chi.NewRouter()
	router.Use(auth.RequireAgent)
	s.RegisterAgent(router)
	s.RegisterAdmin(router)
	rule, kb, owner, machine := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	turnExec(t, s, "SELECT reporting_seed_catalog($1)", user)
	turnExec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'另一用户','other@invalid')", owner)
	turnExec(t, s, "INSERT INTO rules(id,name,content,ownership_type,owner_user_id) VALUES($1,'规则','内容','user',$2)", rule, user)
	turnExec(t, s, "INSERT INTO knowledge_bases(id,name,ownership_type,owner_user_id,created_by_user_id) VALUES($1,'受限库','user',$2,$2)", kb, owner)
	// PostgreSQL 会将这个报文时间向上舍入；已确认的同摘要重传不能再用数据库时间拒绝。
	at := time.Now().UTC().Add(-time.Hour).Truncate(time.Second).Add(900 * time.Nanosecond)
	snap := fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("[]")))
	for _, size := range []int{1, 10, 50} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			sid := resource.ID()
			base := "/sessions/" + sid
			call := func(method, path string, body any, want int) resource.Object {
				t.Helper()
				data, err := json.Marshal(body)
				if err != nil {
					t.Fatal(err)
				}
				var buf bytes.Buffer
				if method == "POST" {
					z := gzip.NewWriter(&buf)
					if _, err = z.Write(data); err != nil {
						t.Fatal(err)
					}
					if err = z.Close(); err != nil {
						t.Fatal(err)
					}
				} else {
					buf.Write(data)
				}
				r := httptest.NewRequest(method, path, &buf)
				r.Header.Set("Authorization", "Bearer "+token)
				r.Header.Set("X-MAI-Machine-ID", machine)
				r.Header.Set("X-Confirm-Session-ID", sid)
				if method == "POST" {
					r.Header.Set("Content-Encoding", "gzip")
				}
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				if w.Code != want {
					t.Fatalf("%s %s 返回 %d，期望 %d：%s", method, path, w.Code, want, w.Body.String())
				}
				var out resource.Object
				if want != 204 {
					if err = json.Unmarshal(w.Body.Bytes(), &out); err != nil {
						t.Fatal(err)
					}
				}
				return out
			}
			policy.level = "stats"
			meta := resource.Object{"title": "测试标题", "state_seq": 1, "session_type": "conversation", "started_at": at, "client": resource.Object{"machine_id": machine, "type": "desktop"}}
			call("PUT", base, meta, 200)
			turns := make([]resource.Object, size)
			for i := range turns {
				turns[i] = resource.Object{"facts_version": 2, "turn_index": i + 1, "input_seq": i + 1, "started_at": at.Add(time.Duration(i) * time.Second), "ended_at": at.Add(time.Duration(i+1) * time.Second), "stop_reason": "complete", "resources_snapshot_id": snap, "input": resource.Object{"kind": "prompt", "text": "测试正文"}, "snapshot_covered_types": []string{"skill"}, "usage_covered_types": []string{"rule", "knowledge_base"}, "expert_id": "monkeyai-design", "resource_usage": []resource.Object{{"type": "rule", "id": rule, "use_count": 1}, {"type": "knowledge_base", "id": kb, "use_count": 2}}}
				switch i % 3 {
				case 1:
					turns[i]["expert_id"] = nil
				case 2:
					turns[i]["expert_id"] = "unknown-local"
				}
			}
			batch := resource.Object{"facts_version": 1, "snapshots": []resource.Object{{"snapshot_id": snap, "items": []any{}}}, "turns": turns}
			post := base + "/turns?after_turn="
			out := call("POST", post+"0", batch, 200)
			if out["acked_turn"] != float64(size) || out["accepted"] != float64(size) {
				t.Fatal(out)
			}
			policy.level = "full"
			call("PUT", base, meta, 200)
			after := post + fmt.Sprint(size)
			out = call("POST", after, batch, 200)
			if out["duplicates"] != float64(size) {
				t.Fatal(out)
			}
			var valid bool
			err := s.pool.QueryRow(t.Context(), `SELECT (SELECT count(*)=$2 AND count(*) FILTER(WHERE expert_known AND expert_id='00000000-0000-8000-8000-000000000001')=($2+2)/3 AND count(*) FILTER(WHERE expert_known AND expert_id IS NULL)=($2+1)/3 AND count(*) FILTER(WHERE NOT expert_known)=$2/3 AND count(input_text)=0 FROM session_turns WHERE session_id=$1) AND (SELECT count(*)=$2 AND bool_and(resource_id=$3) FROM session_turn_resource_usage WHERE session_id=$1) AND NOT EXISTS(SELECT FROM session_turn_content WHERE session_id=$1) AND (SELECT title='' FROM sessions WHERE id=$1) AND (SELECT count(*)=1 FROM session_resource_snapshots WHERE session_id=$1)`, sid, int64(size), rule).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("数据归属、隐私或去重不正确：%v", err)
			}
			turns[0]["expert_id"] = nil
			call("POST", after, batch, 409)
			meta["state_seq"] = 2
			call("PUT", base, meta, 200)
			for i := range turns {
				turns[i]["turn_index"] = size + i + 1
				turns[i]["input_seq"] = size + i + 1
				turns[i]["started_at"] = at.Add(time.Duration(size+i) * time.Second)
				turns[i]["ended_at"] = at.Add(time.Duration(size+i+1) * time.Second)
			}
			delete(batch, "snapshots")
			out = call("POST", after, batch, 200)
			if out["acked_turn"] != float64(2*size) {
				t.Fatal(out)
			}
			err = s.pool.QueryRow(t.Context(), "SELECT count(*)=$2 AND bool_and(input_text='测试正文') FROM session_turn_content WHERE session_id=$1", sid, int64(size)).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("full 批次未正确保存正文：%v", err)
			}
			call("DELETE", base, nil, 204)
			call("POST", after, batch, 410)
			err = s.pool.QueryRow(t.Context(), "SELECT NOT EXISTS(SELECT FROM session_turn_content WHERE session_id=$1) AND NOT EXISTS(SELECT FROM session_turn_resource_usage WHERE session_id=$1) AND NOT EXISTS(SELECT FROM session_resource_snapshots WHERE session_id=$1)", sid).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("清除后还有明细：%v", err)
			}
		})
	}
}
