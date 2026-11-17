/**
 * [INPUT]: 依赖上报生命周期、磁盘恢复与本机 HTTP 替身。
 * [OUTPUT]: 验证开轮专家固定、资源键一致、通用助理与历史未知隔离，以及重启重试和拒收回滚。
 * [POS]: 轮次执行专家的协议回归；不依赖当前目录或服务端专家统计。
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
	"os"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestTurnReportsFrozenExpertIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, id, want string
	}{
		{"server", "3DBF8212-9B60-4853-BB1D-2D3D82831E72", `"3dbf8212-9b60-4853-bb1d-2d3d82831e72"`},
		{"server-resource", "expert/server/3DBF8212-9B60-4853-BB1D-2D3D82831E72", `"3dbf8212-9b60-4853-bb1d-2d3d82831e72"`},
		{"builtin", "monkeyai-design", `"monkeyai-design"`},
		{"local", "reviewer", `"reviewer"`},
		{"general", "", `null`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, info := fixture(t, nil)
			info.ExpertID = tc.id
			if err := s.Update(info); err != nil {
				t.Fatal(err)
			}
			resources := &engine.ResourceSnapshot{Revision: 1, Items: []engine.ResourceItem{{ID: "unselected", Kind: "expert", Enabled: true, Available: true}}}
			if tc.id != "" {
				resources.Items = append(resources.Items, engine.ResourceItem{ID: tc.id, Kind: "expert", Enabled: true, Available: true})
			}
			if err := s.Begin(Begin{Info: info, Resources: resources}); err != nil {
				t.Fatal(err)
			}
			// 改写当前专家和资源目录不能改变已经开启的轮次。
			info.ExpertID = "later-expert"
			resources.Items = nil
			if err := s.Update(info); err != nil {
				t.Fatal(err)
			}
			finished(t, s)
			turn := report(t, s, 1)
			if string(turn.ExpertID) != tc.want {
				t.Fatalf("开轮专家被覆盖：got %s, want %s", turn.ExpertID, tc.want)
			}
			var snapshot Snapshot
			if err := readJSON(s.snapshotPath(sessionID, turn.SnapshotID), &snapshot); err != nil {
				t.Fatal(err)
			}
			if tc.id == "" {
				if len(snapshot.Items) != 1 || snapshot.Items[0].ID != "unselected" {
					t.Fatal("未选中的专家目录丢失")
				}
				return
			}
			var id string
			if err := json.Unmarshal(turn.ExpertID, &id); err != nil {
				t.Fatal(err)
			}
			for _, item := range snapshot.Items {
				if item.Kind == "expert" && item.ID == id {
					return
				}
			}
			t.Fatalf("轮次专家 %q 无法关联开轮资源快照：%+v", id, snapshot)
		})
	}
}

func TestTurnExpertIdentitySurvivesRecovery(t *testing.T) {
	for _, stage := range []string{"pending", "sealed", "built"} {
		for _, identity := range []string{"expert", "general", "legacy"} {
			t.Run(stage+"/"+identity, func(t *testing.T) {
				s, info := fixture(t, nil)
				want := "null"
				if identity != "general" {
					info.ExpertID = "monkeyai-design"
					want = `"monkeyai-design"`
				}
				start(t, s, info)
				if identity == "legacy" {
					// 旧磁盘格式没有轮次专家；恢复时不能从当前会话或目录补猜。
					state := cloneState(s.states[sessionID])
					state.Pending.Turn.ExpertID = nil
					if err := s.save(sessionID, state); err != nil {
						t.Fatal(err)
					}
					want = ""
				}
				appendEvent(t, s, "session/sendMessage", map[string]any{"message": "执行任务"}, "out", 1)
				if stage != "pending" {
					if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
						t.Fatal(err)
					}
				}
				var before []byte
				if stage == "built" {
					if err := s.buildThrough(t.Context(), sessionID); err != nil {
						t.Fatal(err)
					}
					var err error
					before, err = os.ReadFile(s.reportPath(sessionID, 1))
					if err != nil {
						t.Fatal(err)
					}
				}
				info.ExpertID = "3dbf8212-9b60-4853-bb1d-2d3d82831e72"
				if err := s.Update(info); err != nil {
					t.Fatal(err)
				}
				s.Stop()
				restarted, err := New(s.opts)
				if err != nil {
					t.Fatal(err)
				}
				defer restarted.Stop()
				restarted.applyPolicy(true, "")
				turn := report(t, restarted, 1)
				if string(turn.ExpertID) != want || turn.Recovered != (stage == "pending") {
					t.Fatalf("恢复改写专家或恢复标记：expert=%s recovered=%t", turn.ExpertID, turn.Recovered)
				}
				if stage == "built" {
					after, err := os.ReadFile(restarted.reportPath(sessionID, 1))
					if err != nil || !bytes.Equal(before, after) {
						t.Fatal("恢复改写了已经生成的报告")
					}
				}
			})
		}
	}
}

func TestExpertTurnUploadRetriesIdenticalPayloadAfterRestart(t *testing.T) {
	uploads := make(chan []byte, 2)
	var posts atomic.Int64
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			var metadata Session
			if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":0}`, metadata.StateSeq)
			return
		}
		reader, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		defer reader.Close()
		body, err := io.ReadAll(reader)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		uploads <- body
		if posts.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"acked_turn":3}`)
	})
	for index, id := range []string{"legacy-expert", "monkeyai-design", ""} {
		info.ExpertID = id
		start(t, s, info)
		if index == 0 {
			state := cloneState(s.states[sessionID])
			state.Pending.Turn.ExpertID = nil
			if err := s.save(sessionID, state); err != nil {
				t.Fatal(err)
			}
		}
		finished(t, s)
	}
	s.syncSession(context.Background(), sessionID)
	if posts.Load() != 1 || s.states[sessionID].AckedTurn != 0 {
		t.Fatal("失败请求提前确认了轮次")
	}
	first := <-uploads
	var payload struct {
		Version int                          `json:"facts_version"`
		Turns   []map[string]json.RawMessage `json:"turns"`
	}
	if err := json.Unmarshal(first, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Version != 1 || len(payload.Turns) != 3 || payload.Turns[0]["expert_id"] != nil || string(payload.Turns[1]["expert_id"]) != `"monkeyai-design"` || string(payload.Turns[2]["expert_id"]) != "null" {
		t.Fatalf("HTTP 载荷丢失轮次专家或改变协议版本：%s", first)
	}
	info.ExpertID = "3dbf8212-9b60-4853-bb1d-2d3d82831e72"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	s.Stop()
	restarted, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop()
	restarted.applyPolicy(true, "")
	restarted.syncSession(context.Background(), sessionID)
	if posts.Load() != 2 || restarted.states[sessionID].AckedTurn != 3 {
		t.Fatalf("重启未续传原报告：%+v", restarted.Status())
	}
	if second := <-uploads; !bytes.Equal(first, second) {
		t.Fatalf("重试改写了已封存的专家身份：%s", second)
	}
}

func TestRejectedInputDiscardsCapturedExpert(t *testing.T) {
	s, info := fixture(t, nil)
	info.ExpertID = "monkeyai-design"
	start(t, s, info)
	if err := s.Rejected(sessionID); err != nil {
		t.Fatal(err)
	}
	info.ExpertID = ""
	start(t, s, info)
	finished(t, s)
	if turn := report(t, s, 1); string(turn.ExpertID) != "null" || s.states[sessionID].NextTurn != 2 {
		t.Fatalf("未受理输入产生了专家使用记录：%+v", turn)
	}
}
