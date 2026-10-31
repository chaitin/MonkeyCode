// [INPUT]: 依赖真实 ACP、两个控制端、会话存储与隔离引擎进程。
// [OUTPUT]: 验证旧版本在引擎调用前拒绝、模式广播、列表专家身份与配置版本重启保留。
// [POS]: 多端配置写入的应用集成回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestConfigurationRevisionRejectsInvalidMetadata(t *testing.T) {
	for _, value := range []any{nil, "1", float64(-1), 1.5, float64(1 << 53)} {
		if _, err := configurationRevision(context.Background(), params{"_meta": map[string]any{"expectedRevision": value}}); err == nil {
			t.Fatalf("invalid revision accepted: %v", value)
		}
	}
	if version, err := configurationRevision(context.Background(), params{}); err != nil || version != nil {
		t.Fatal("legacy local configuration was rejected")
	}
}

func TestConfigurationRevisionRejectsStaleControllersAndBroadcastsMode(t *testing.T) {
	a, auth, gate, id, first, _ := queueOperationFixture(t)
	a.registerSessionReads()
	info, err := a.store.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	revision := info.ConfigurationRevision
	second := newRemoteTestTransport()
	other, err := a.ConnectRemote(context.Background(), second, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(other.Close)
	a.sessions.Touch(id, other)
	call := func(wire *remoteTestTransport, method string, params map[string]any) jsonrpc.Message {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		wire.in <- data
		return operationReply(t, wire)
	}
	checkError := func(reply jsonrpc.Message, reason string) {
		t.Helper()
		if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != reason {
			t.Fatalf("expected %s: %+v", reason, reply)
		}
	}
	checkError(call(first, "session/set_mode", map[string]any{"sessionId": id, "modeId": "plan"}), "configuration_version_required")
	if _, err := os.Stat(gate + ".modes"); !os.IsNotExist(err) {
		t.Fatal("missing version reached engine")
	}
	meta := map[string]any{"expectedRevision": revision}
	reply := call(first, "session/set_mode", map[string]any{"sessionId": id, "modeId": "plan", "_meta": meta})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	change := interactionFrame(t, second, "_monkeyai/session/state")
	var state struct {
		State struct {
			Mode     string `json:"mode"`
			Revision uint64 `json:"configurationRevision"`
		} `json:"state"`
	}
	if json.Unmarshal(change.Params, &state) != nil || state.State.Mode != "plan" || state.State.Revision != revision+1 {
		t.Fatalf("other controller did not receive versioned mode: %s", change.Params)
	}
	for method, params := range map[string]map[string]any{
		"session/set_mode":                {"modeId": "auto"},
		"_monkeyai/session/model/set":     {"model": "fixture"},
		"_monkeyai/session/thinking/set":  {"thinking": nil},
		"_monkeyai/session/resources/set": {"change": map[string]any{"kind": "builtin_tool", "name": "Read", "enabled": false}},
	} {
		params["sessionId"], params["_meta"] = id, meta
		checkError(call(second, method, params), "configuration_conflict")
	}
	data, err := os.ReadFile(gate + ".modes")
	if err != nil || string(data) != "plan\n" {
		t.Fatalf("stale write reached engine: %q %v", data, err)
	}
	listed := call(second, "session/list", map[string]any{})
	var list struct {
		Sessions []struct {
			ID   string         `json:"sessionId"`
			Meta map[string]any `json:"_meta"`
		} `json:"sessions"`
	}
	if listed.Error != nil || json.Unmarshal(listed.Result, &list) != nil {
		t.Fatalf("session list failed: %+v", listed)
	}
	found := false
	for _, item := range list.Sessions {
		if item.ID == id {
			found = true
			if item.Meta["expertId"] != info.ExpertID || item.Meta["configurationRevision"] != float64(revision+1) {
				t.Fatalf("list lost expert identity or revision: %+v", item.Meta)
			}
		}
	}
	if !found {
		t.Fatal("session missing from list")
	}
	a.store.Flush(id)
	reopened, err := store.NewStore(a.opts.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	persisted, err := reopened.Get(id)
	if err != nil || persisted.ConfigurationRevision != revision+1 || persisted.Mode != "plan" {
		t.Fatalf("configuration version not durable: %+v %v", persisted, err)
	}
}
