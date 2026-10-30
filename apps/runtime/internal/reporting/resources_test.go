/**
 * [INPUT]: 依赖上报夹具、资源发现快照与真实本机持久化。
 * [OUTPUT]: 验证首轮与热更新工具身份、命名空间、归属隔离，以及写入失败后的后台、封存和重启恢复。
 * [POS]: MCP 工具身份从发现到报告的回归；保留未知名称过滤和开轮快照。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func mcpSnapshot(revision int64, names ...string) *engine.ResourceSnapshot {
	snapshot := &engine.ResourceSnapshot{Revision: revision, StateVersion: 1, Items: []engine.ResourceItem{
		{ID: "mcp-server/c1", Kind: "mcp_server", Name: "c1", Enabled: true, Status: "disconnected"},
	}}
	for _, name := range names {
		snapshot.Items = append(snapshot.Items, engine.ResourceItem{ID: "mcp-tool/c1/" + name, Kind: "tool", Name: name, ParentID: "mcp-server/c1", Enabled: true, Available: true, Status: "ready"})
	}
	return snapshot
}

func TestMCPDiscoveryPreservesToolNamesAndOpeningSnapshot(t *testing.T) {
	for _, recovery := range []string{"finished", "pending", "sealed"} {
		t.Run(recovery, func(t *testing.T) {
			s, info := fixture(t, nil)
			if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(7), Servers: map[string]string{"c1": store.ConnectorServerKey(connectorID), "crm": store.ConnectorServerKey(connectorID)}}); err != nil {
				t.Fatal(err)
			}
			snapshotID := s.states[sessionID].Pending.Turn.SnapshotID
			before, err := os.ReadFile(s.snapshotPath(sessionID, snapshotID))
			if err != nil {
				t.Fatal(err)
			}
			if err := s.DiscoverTools(sessionID, mcpSnapshot(7, "lookup__history", "review"), map[string]string{"c1": store.ConnectorServerKey(connectorID), "crm": store.ConnectorServerKey(connectorID)}); err != nil {
				t.Fatal(err)
			}
			// 模型命名空间与稳定服务名都归到同一个连接器；重复结果不重复计数。
			for i, name := range []string{"mcp__c1__lookup__history", "mcp__crm__lookup__history", "mcp__c1__review", "mcp__c1__private prompt"} {
				id := string(rune('a' + i))
				appendEvent(t, s, "event/stream", map[string]any{"type": "tool_call", "tool_call_id": id, "data": map[string]any{"name": name, "input": map[string]any{"secret": "private input"}}}, "in", int64(i*3+1))
				for j := 0; j < 2; j++ {
					appendEvent(t, s, "event/stream", map[string]any{"type": "tool_result", "tool_call_id": id, "data": map[string]any{"tool": name, "is_error": i >= 2, "content": "private output"}}, "in", int64(i*3+j+2))
				}
			}
			if recovery != "pending" {
				if err := s.Finish(sessionID, &engine.TurnStopped{SessionID: sessionID, StopReason: "complete"}); err != nil {
					t.Fatal(err)
				}
			}
			if recovery != "finished" {
				reopened, err := New(s.opts)
				if err != nil {
					t.Fatal(err)
				}
				defer reopened.cancel()
				s = reopened
			}
			out := report(t, s, 1)
			if out.SnapshotID != snapshotID || out.Recovered != (recovery == "pending") || len(out.Tools) != 3 {
				t.Fatalf("unexpected recovered report: %+v", out)
			}
			want := map[string][2]int{"lookup__history": {2, 0}, "review": {1, 1}, "": {1, 1}}
			for _, tool := range out.Tools {
				counts, ok := want[tool.Target]
				if !ok || tool.ResourceID != connectorID || tool.Category != "connector" || tool.Name != "mcp" || tool.Calls != counts[0] || tool.Failed != counts[1] {
					t.Fatalf("tool identity or counts changed: %+v", tool)
				}
				delete(want, tool.Target)
			}
			data, _ := json.Marshal(out)
			if bytes.Contains(data, []byte("private")) || bytes.Contains(data, []byte("resource_revision")) {
				t.Fatalf("local identity or tool content leaked: %s", data)
			}
			after, err := os.ReadFile(s.snapshotPath(sessionID, snapshotID))
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("discovery rewrote the opening snapshot: %v", err)
			}
		})
	}
}

func TestMCPDiscoveryRejectsOtherConfigurationsAndSealedTurns(t *testing.T) {
	s, info := fixture(t, nil)
	servers := map[string]string{"c1": store.ConnectorServerKey(connectorID)}
	if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(7), Servers: map[string]string{"c1": store.ConnectorServerKey(connectorID)}}); err != nil {
		t.Fatal(err)
	}
	unknown := &engine.ResourceSnapshot{Revision: 7, Items: []engine.ResourceItem{{ID: "mcp-tool/other/foreign", Kind: "tool", Name: "foreign"}}}
	for _, snapshot := range []*engine.ResourceSnapshot{mcpSnapshot(6, "old"), unknown, nil} {
		if err := s.DiscoverTools(sessionID, snapshot, servers); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"old", "foreign"} {
		if got := classify("mcp__c1__"+name, s.states[sessionID].Pending.Resources); got.Target != "" {
			t.Fatalf("accepted a tool from another configuration: %+v", got)
		}
	}
	if err := s.DiscoverTools(sessionID, mcpSnapshot(7, "lookup"), servers); err != nil {
		t.Fatal(err)
	}
	// 后续断开、同一通知重发都不丢掉已经确认的名称，也不重复写状态。
	previous := s.states[sessionID]
	for _, snapshot := range []*engine.ResourceSnapshot{mcpSnapshot(7), mcpSnapshot(7, "lookup")} {
		if err := s.DiscoverTools(sessionID, snapshot, servers); err != nil {
			t.Fatal(err)
		}
		if s.states[sessionID] != previous {
			t.Fatal("unchanged discovery rewrote the state")
		}
	}
	// 封存写入失败时，终态已固定；迟到发现不能改变重试内容。
	if err := os.MkdirAll(s.sealedPath(sessionID, 1), 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err == nil {
		t.Fatal("expected sealed path collision")
	}
	previous = s.states[sessionID]
	if err := s.DiscoverTools(sessionID, mcpSnapshot(7, "late"), servers); err != nil {
		t.Fatal(err)
	}
	if s.states[sessionID] != previous {
		t.Fatal("late discovery changed a fixed terminal context")
	}
	if err := os.Remove(s.sealedPath(sessionID, 1)); err != nil {
		t.Fatal(err)
	}
	finished(t, s)
	before, _ := os.ReadFile(s.reportPath(sessionID, 1))
	if err := s.DiscoverTools(sessionID, mcpSnapshot(7, "late"), servers); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(s.reportPath(sessionID, 1))
	if !bytes.Equal(before, after) {
		t.Fatal("late discovery changed a committed report")
	}
}

func TestMCPDiscoveryAcceptsNewToolsOnlyForUnchangedOwners(t *testing.T) {
	s, info := fixture(t, nil)
	servers := map[string]string{"c1": store.ConnectorServerKey(connectorID), "crm": store.ConnectorServerKey(connectorID)}
	if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(7), Servers: servers}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name    string
		servers map[string]string
		want    bool
	}{
		{"lookup", servers, true},
		{"foreign", map[string]string{"c1": "server/22222222-2222-4222-8222-222222222222", "crm": "server/22222222-2222-4222-8222-222222222222"}, false},
		{"unmapped", nil, false},
	} {
		if err := s.DiscoverTools(sessionID, mcpSnapshot(9, tc.name), tc.servers); err != nil {
			t.Fatal(err)
		}
		for _, namespace := range []string{"c1", "crm"} {
			got := classify("mcp__"+namespace+"__"+tc.name, s.states[sessionID].Pending.Resources)
			if (got.Target == tc.name) != tc.want {
				t.Fatalf("%s: unexpected identity: %+v", tc.name, got)
			}
		}
	}
}

func TestMCPDiscoveryRetriesFailedPersistence(t *testing.T) {
	for _, recovery := range []string{"background", "finish", "restart", "memory"} {
		t.Run(recovery, func(t *testing.T) {
			s, info := fixture(t, nil)
			if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(1)}); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(s.folder(sessionID), "state.json")
			if err := os.Rename(path, path+".backup"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0700); err != nil {
				t.Fatal(err)
			}
			if recovery == "memory" {
				if err := os.Mkdir(s.discoveryPath(sessionID), 0700); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.DiscoverTools(sessionID, mcpSnapshot(1, "lookup"), nil); err == nil {
				t.Fatal("discovery ignored persistence failure")
			}
			if got := classify("mcp__c1__lookup", s.states[sessionID].Pending.Resources); got.Target != "" {
				t.Fatal("failed write changed the committed whitelist")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(path+".backup", path); err != nil {
				t.Fatal(err)
			}
			if recovery == "memory" {
				if err := os.Remove(s.discoveryPath(sessionID)); err != nil {
					t.Fatal(err)
				}
			}
			appendEvent(t, s, "event/stream", map[string]any{"type": "tool_call", "tool_call_id": "call", "data": map[string]any{"name": "mcp__c1__lookup"}}, "in", 1)
			appendEvent(t, s, "event/stream", map[string]any{"type": "tool_result", "tool_call_id": "call", "data": map[string]any{"tool": "mcp__c1__lookup", "is_error": false}}, "in", 2)
			if recovery == "background" {
				done := make(chan struct{})
				go func() { s.buildLoop(); close(done) }()
				t.Cleanup(func() { s.cancel(); <-done })
				deadline := time.Now().Add(3 * time.Second)
				for {
					var saved diskState
					if err := readJSON(path, &saved); err != nil {
						t.Fatal(err)
					}
					if classify("mcp__c1__lookup", saved.Pending.Resources).Target == "lookup" {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("background retry did not persist discovery")
					}
					time.Sleep(10 * time.Millisecond)
				}
			}
			if recovery == "restart" {
				reopened, err := New(s.opts)
				if err != nil {
					t.Fatal(err)
				}
				defer reopened.cancel()
				s = reopened
			} else if err := s.Finish(sessionID, &engine.TurnStopped{StopReason: "complete"}); err != nil {
				t.Fatal(err)
			}
			out := report(t, s, 1)
			if len(out.Tools) != 1 || out.Tools[0].Target != "lookup" || out.Tools[0].Calls != 1 || out.Tools[0].Failed != 0 {
				t.Fatalf("lost discovered identity without repeated notification: %+v", out.Tools)
			}
			if _, err := os.Stat(s.discoveryPath(sessionID)); !os.IsNotExist(err) {
				t.Fatalf("discovery fallback was not reclaimed: %v", err)
			}
		})
	}
}

func TestMCPDiscoveryFallbackDoesNotCrossRejectedTurns(t *testing.T) {
	s, info := fixture(t, nil)
	if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(1)}); err != nil {
		t.Fatal(err)
	}
	p := s.states[sessionID].Pending
	stale := toolDiscovery{Turn: p.Turn.Index, StartedAt: p.Turn.StartedAt, Resources: mcpToolIdentities(mcpSnapshot(1, "stale"), p.Resources)}
	if err := s.Rejected(sessionID); err != nil {
		t.Fatal(err)
	}
	if err := s.Begin(Begin{Info: info, Resources: mcpSnapshot(1)}); err != nil {
		t.Fatal(err)
	}
	if err := durableJSON(s.discoveryPath(sessionID), stale); err != nil {
		t.Fatal(err)
	}
	appendEvent(t, s, "event/stream", map[string]any{"type": "tool_call", "tool_call_id": "call", "data": map[string]any{"name": "mcp__c1__stale"}}, "in", 1)
	finished(t, s)
	out := report(t, s, 1)
	if len(out.Tools) != 1 || out.Tools[0].Target != "" {
		t.Fatalf("stale discovery leaked across rejected turn: %+v", out.Tools)
	}
}
