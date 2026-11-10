// [INPUT]: 依赖真实远程 ACP、会话存储与 session/list 摘要投影。
// [OUTPUT]: 验证跨端已读时刻的服务端盖章、只前进不后退、持久化与广播。 验证列表透出精简目标状态。
// [POS]: 已读状态的跨端回归；不改动会话活动时间，也不产生正文流量。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestSessionReadAtAdvancesSharedAcrossClientsAndPersists(t *testing.T) {
	a, auth, _ := operationApp(t)
	// operationApp 只装了写路径；列表投影要单独注册才读得到。
	a.registerSessionReads()
	const id = "read-state-session"
	if _, err := a.store.Create(&store.SessionInfo{ID: id, Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: "2026-10-17T00:00:00Z", UpdatedAt: "2026-10-17T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	first, second := newRemoteTestTransport(), newRemoteTestTransport()
	for _, wire := range []*remoteTestTransport{first, second} {
		conn, err := a.ConnectRemote(context.Background(), wire, auth)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(conn.Close)
		// 不打开会话，只观察侧栏摘要：已读本来就是给"没在看的人"看的。
		a.clients.Watch(id, conn)
	}
	// 已读会广播摘要，回复前面可能先来一帧通知；用只等回执的读法。
	markRead := func(wire *remoteTestTransport) jsonrpc.Message {
		t.Helper()
		data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/session/flags", "params": map[string]any{"sessionId": id, "read": true}})
		if err != nil {
			t.Fatal(err)
		}
		wire.in <- data
		return operationReply(t, wire)
	}

	// 第一个客户端看过：回执带上服务端盖章的时刻。
	receipt := markRead(first)
	if receipt.Error != nil {
		t.Fatal(receipt.Error)
	}
	var result struct {
		ReadAt string `json:"readAt"`
	}
	if err := json.Unmarshal(receipt.Result, &result); err != nil || result.ReadAt == "" {
		t.Fatalf("missing readAt receipt: %s %v", receipt.Result, err)
	}
	readAt := result.ReadAt

	// 另一端不开会话也该收到摘要，否则无从得知"别处看过了"。
	frame := interactionFrame(t, second, "_monkeyai/session/state")
	var change struct {
		State map[string]any `json:"state"`
	}
	if err := json.Unmarshal(frame.Params, &change); err != nil || change.State["readAt"] != readAt {
		t.Fatalf("missing readAt projection: %s %v", frame.Params, err)
	}

	// 重复上报是幂等的：时刻不回退。
	again := markRead(first)
	if again.Error != nil {
		t.Fatal(again.Error)
	}
	if err := json.Unmarshal(again.Result, &result); err != nil || result.ReadAt != readAt {
		t.Fatalf("readAt went backwards: %s %v", again.Result, err)
	}

	// 已读不参与活动时间：任务不会因为被查看就跳到列表最前。
	info, err := a.store.Get(id)
	if err != nil || info == nil || info.UpdatedAt != "2026-10-17T00:00:00Z" {
		t.Fatalf("read state moved activity time: %+v %v", info, err)
	}

	// 落盘：重开 profile 仍读得到，否则重启后跨端抑制就失效了。
	reopened, err := store.NewStore(a.opts.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	persisted, err := reopened.Get(id)
	if err != nil || persisted == nil || persisted.ReadAt != readAt {
		t.Fatalf("read state not persisted: %+v %v", persisted, err)
	}

	// session/list 的 _meta 必须透出它，否则客户端列表页读不到。
	listData, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/list", "params": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	first.in <- listData
	listed := operationReply(t, first)
	if listed.Error != nil {
		t.Fatalf("session/list failed: %+v", listed.Error)
	}
	var page struct {
		Sessions []struct {
			SessionID string         `json:"sessionId"`
			Meta      map[string]any `json:"_meta"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(listed.Result, &page); err != nil {
		t.Fatalf("session/list: %s %v", listed.Result, err)
	}
	found := false
	for _, item := range page.Sessions {
		if item.SessionID == id {
			found = true
			if item.Meta["readAt"] != readAt {
				t.Fatalf("session/list dropped readAt: %+v", item.Meta)
			}
		}
	}
	if !found {
		t.Fatal("session/list omitted the session")
	}
}

func TestSessionReadAtRequiresWritableSession(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	reply := wire.call(t, "_monkeyai/session/flags", map[string]any{"sessionId": "any", "read": true})
	if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "permission_denied" {
		t.Fatalf("read-only controller admitted: %+v", reply)
	}
}

func TestSessionListIncludesCompactGoalState(t *testing.T) {
	a, auth, _ := operationApp(t)
	a.registerSessionReads()
	if _, err := a.store.Create(&store.SessionInfo{ID: "goal-list", Cwd: t.TempDir(), Mode: "auto", Status: "idle", Goal: json.RawMessage(`{"status":"active","is_current":true,"state_version":7,"objective":"目标正文不进摘要"}`)}); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	reply := wire.call(t, "session/list", map[string]any{})
	var page struct {
		Sessions []struct {
			Meta struct {
				Goal *store.GoalSummary `json:"goalSummary"`
			} `json:"_meta"`
		} `json:"sessions"`
	}
	if reply.Error != nil || json.Unmarshal(reply.Result, &page) != nil || len(page.Sessions) != 1 {
		t.Fatalf("invalid list: %+v", reply)
	}
	goal := page.Sessions[0].Meta.Goal
	if goal == nil || goal.Status != "active" || !goal.IsCurrent || goal.StateVersion != 7 {
		t.Fatalf("lost goal summary: %+v", goal)
	}
}
