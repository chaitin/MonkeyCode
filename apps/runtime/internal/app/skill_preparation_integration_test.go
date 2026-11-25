package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

type skillIntegrationCatalog struct {
	cancelIntegrationCatalog
	model string
}

func (c skillIntegrationCatalog) Models() []models.AgentModel {
	rows := c.cancelIntegrationCatalog.Models()
	rows[0].Model = c.model
	return rows
}

func TestSkillOnDemandWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SKILL_ENGINE")
	if bin == "" {
		t.Skip("需要指定待验证的引擎")
	}
	for _, modelName := range []string{"fixture", "deepseek-fixture"} {
		t.Run(modelName, func(t *testing.T) { testSkillOnDemand(t, bin, modelName) })
	}
}

func testSkillOnDemand(t *testing.T, bin, modelName string) {
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	const marker = "private-skill-body-9876"
	var rounds, preparations atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Stream   bool
			Tools    []json.RawMessage
			Messages []struct {
				Content json.RawMessage
				Role    string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if !body.Stream {
			fmt.Fprint(w, `{"choices":[{"message":{"content":"技能测试"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		delta := map[string]any{"content": "完成"}
		reason := "stop"
		if len(body.Tools) > 0 {
			n := rounds.Add(1)
			var history string
			var loaded bool
			for _, m := range body.Messages {
				// Code Mode injects Skill instructions as a separate context message.
				loaded = loaded || strings.Contains(string(m.Content), marker)
				if m.Role == "tool" {
					history += string(m.Content)
				}
			}
			var tool, args string
			switch n {
			case 1:
				tool, args = "SkillSearch", `{"query":"dws"}`
			case 2:
				if !strings.Contains(history, "dws: 钉钉技能") || strings.Contains(history, "enabled:") || loaded || preparations.Load() != 0 {
					t.Errorf("搜索意外加载或未找到技能：%s", history)
				}
				tool, args = "Skill", `{"skill":"dws"}`
			case 3:
				if !loaded || preparations.Load() != 1 {
					t.Errorf("调用没有取得技能正文：%s", history)
				}
			}
			if tool != "" {
				if modelName == "deepseek-fixture" {
					payload, _ := json.Marshal(map[string]string{"code": "text((await tools." + tool + "(" + args + ")).content)"})
					tool, args = "ExecuteCode", string(payload)
				}
				delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprintf("c%d", n), "type": "function", "function": map[string]any{"name": tool, "arguments": args}}}}
				reason = "tool_calls"
			}
		}
		raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}}})
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
	}))
	t.Cleanup(model.Close)
	a, auth := operationAppWithEngine(t, skillIntegrationCatalog{cancelIntegrationCatalog{url: model.URL}, modelName}, engine.Options{Bin: bin}, access.SessionRead, access.SessionControl)
	a.engine.Handlers().PrepareSkill = append(a.engine.Handlers().PrepareSkill, func(engine.SkillPrepareRequest) { preparations.Add(1) })
	src := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "SKILL.md"), []byte("---\nname: dws\ndescription: 钉钉技能\n---\n"+marker), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := session.ImportLocalSkill(a.opts.ProfileDir, src); err != nil {
		t.Fatal(err)
	}
	a.library.Refresh()
	wire := newRemoteTestTransport()
	wire.out = make(chan []byte, 512)
	conn, err := a.ConnectRemote(ctx, wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1})
	reply, _ := fileProjectionRPC(t, wire, "session/new", map[string]any{"cwd": "", "_meta": map[string]any{"operationId": uuid.NewString(), "model": "fixture"}})
	var result struct{ SessionID string }
	if json.Unmarshal(reply.Result, &result) != nil || result.SessionID == "" {
		t.Fatalf("创建会话失败: %+v", reply)
	}
	stopped := make(chan *engine.TurnStopped, 1)
	a.engine.Handlers().TurnStopped = append(a.engine.Handlers().TurnStopped, func(stop *engine.TurnStopped) { stopped <- stop })
	in := queueInput(result.SessionID, "add", uuid.NewString(), uuid.NewString())
	in["text"] = "搜索钉钉技能，然后使用 dws"
	in["sendIfIdle"] = true
	reply, _ = fileProjectionRPC(t, wire, "_monkeyai/session/queue", in)
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	select {
	case <-ctx.Done():
		t.Fatal(ctx.Err(), rounds.Load(), preparations.Load())
	case e := <-stopped:
		if e.Error != "" || rounds.Load() != 3 {
			t.Fatalf("调用未完成：%+v, 回合 %d", e, rounds.Load())
		}
	}
}
