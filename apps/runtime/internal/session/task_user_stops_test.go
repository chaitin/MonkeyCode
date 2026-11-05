// [INPUT]: 依赖真实状态持久化、任务投影和客户端通知。
// [OUTPUT]: 验证用户停止记录跨重载保留、重复去重及续跑代次隔离，不改变父轮次或生成回复。
// [POS]: 用户停止分隔提示的运行时数据回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestUserTaskStopsPersistAndBroadcastWithoutParentTurn(t *testing.T) {
	for _, taskType := range []string{"process", "agent"} {
		t.Run(taskType, func(t *testing.T) {
			disk, err := store.NewStore(t.TempDir(), nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(disk.FlushAll)
			finished := int64(150)
			_, err = disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: "2026-11-05T09:00:00Z", UpdatedAt: "2026-11-05T09:00:00Z", Tasks: &[]store.Task{{
				ID: "task", Type: taskType, Status: "stopped", Subject: "预览任务", Background: true, StartedAt: 100, FinishedAt: &finished,
			}}})
			if err != nil {
				t.Fatal(err)
			}
			info, err := disk.Live("s")
			if err != nil {
				t.Fatal(err)
			}
			registry := NewRegistry(nil)
			client, wire := testClient(t, registry, nil)
			registry.Watch("s", client)
			s := &LiveSession{stored: info}
			m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{"s": s}}
			if err := m.markTaskStoppedByUser(s, "task", 100); err != nil {
				t.Fatal(err)
			}
			if err := m.markTaskStoppedByUser(s, "task", 100); err != nil {
				t.Fatal(err)
			}
			if got := (*info.Tasks)[0].UserStops; !reflect.DeepEqual(got, []int64{150}) {
				t.Fatalf("stops = %v", got)
			}
			var frame jsonrpc.Message
			select {
			case data := <-wire.outgoing:
				if err := json.Unmarshal(data, &frame); err != nil {
					t.Fatal(err)
				}
			default:
				t.Fatal("missing state update")
			}
			var notice struct {
				State struct {
					Tasks []store.Task `json:"tasks"`
				} `json:"state"`
				Finish bool `json:"finish"`
			}
			if frame.Method != "_monkeyai/session/state" || json.Unmarshal(frame.Params, &notice) != nil || notice.Finish || len(notice.State.Tasks) != 1 || !reflect.DeepEqual(notice.State.Tasks[0].UserStops, []int64{150}) {
				t.Fatalf("wrong manual stop notice: %s", frame.Params)
			}
			select {
			case extra := <-wire.outgoing:
				t.Fatalf("duplicate update: %s", extra)
			default:
			}
			page, err := disk.Page("s", store.PageOptions{})
			if err != nil || len(page.Messages) != 0 || disk.HasPending("s") || info.Status != "idle" {
				t.Fatalf("manual stop fabricated a turn: %#v, %v", page, err)
			}
			disk.Release("s")
			s.stored, err = disk.Live("s")
			if err != nil {
				t.Fatal(err)
			}
			if got := (*s.stored.Tasks)[0].UserStops; !reflect.DeepEqual(got, []int64{150}) {
				t.Fatalf("lost stops on reload: %v", got)
			}
			resumed := (*s.stored.Tasks)[0]
			resumed.StartedAt, resumed.Status, resumed.FinishedAt = 200, "running", nil
			if _, err := disk.SetState("s", store.StatePatch{"tasks": []store.Task{resumed}}, false); err != nil {
				t.Fatal(err)
			}
			if err := m.markTaskStoppedByUser(s, "task", 100); err != nil {
				t.Fatal(err)
			}
			if got := (*s.stored.Tasks)[0].UserStops; !reflect.DeepEqual(got, []int64{150}) {
				t.Fatalf("late stop affected resumed task: %v", got)
			}
		})
	}
}
