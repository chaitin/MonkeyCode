package app

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 使用真实引擎、SQLite、会话存储和本机 ACP；仅模型服务是离线替身。
func TestSchedulesWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			Stream   bool
			Messages json.RawMessage
		}
		json.NewDecoder(r.Body).Decode(&p)
		if !p.Stream {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"choices":[{"message":{"content":"测试回执"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if strings.Contains(string(p.Messages), "你是只读验收者") {
			writeFixtureTextVerification(w, "测试回执")
			return
		}
		w.Write([]byte(`data: {"choices":[{"index":0,"delta":{"content":"测试回执"},"finish_reason":"stop"}]}

data: [DONE]

`))
	}))
	t.Cleanup(model.Close)
	a, _ := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead)
	a.opts.DeploymentMode = remote.DesktopManaged
	a.opts.MachineID = "device"
	a.opts.ServerURL = model.URL
	a.opts.UserID = "fixture"
	a.identity = identity.New(identity.Options{ServerURL: model.URL, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(s string) { t.Log(s) }})
	if err := a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}); err != nil {
		t.Fatal(err)
	}
	a.startSchedules()
	a.registerSchedules()
	if !a.schedulesReady() {
		t.Fatal("supervisor not running")
	}
	id := uuid.NewString()
	spec := schedule.Spec{Name: "验证", Prompt: "请给出测试回执", Rule: "daily", Clock: "09:00", Zone: "UTC", Notice: "none", Effort: "default", Model: "fixture"}
	source := filepath.Join(t.TempDir(), "说明 #1.txt")
	const contents = "保存时的文件内容"
	if err := os.WriteFile(source, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
	spec.Attachments = []schedule.Attachment{{Name: filepath.Base(source), URI: store.FileURL(source)}}
	wire := newRemoteTestTransport()
	conn := a.Connect(context.Background(), wire, true)
	reply := wire.call(t, "_monkeyai/schedules/save", map[string]any{"id": id, "revision": 0, "enabled": true, "spec": spec})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	conn.Close()
	if err := os.Remove(source); err != nil {
		t.Fatal(err)
	}
	other := newRemoteTestTransport()
	nonPage := a.Connect(context.Background(), other, false)
	if other.call(t, "_monkeyai/schedules/list", map[string]any{}).Error == nil {
		t.Fatal("non-page can read plans")
	}
	nonPage.Close()
	var sid string
	for n := 0; n < 2; n++ {
		if err := a.schedules.Manual(id, uuid.NewString(), time.Now()); err != nil {
			t.Fatal(err)
		}
		deadline := time.After(24 * time.Second)
		tick := time.NewTicker(50 * time.Millisecond)
		for {
			select {
			case <-deadline:
				t.Fatal("run did not finish")
			case <-tick.C:
			}
			rows, e := a.schedules.Runs(id)
			if e != nil {
				t.Fatal(e)
			}
			if rows[0].Status == "queued" || rows[0].Status == "running" {
				continue
			}
			if rows[0].Status != "completed" || rows[0].Session == "" {
				t.Fatal(rows[0])
			}
			if n == 1 && sid != rows[0].Session {
				t.Fatal("did not reuse")
			}
			sid = rows[0].Session
			break
		}
		tick.Stop()
	}
	history, e := a.store.Page(sid, store.PageOptions{})
	if e != nil {
		t.Fatal(e)
	}
	b, _ := json.Marshal(history)
	if !strings.Contains(string(b), "测试回执") {
		t.Fatal("missing history")
	}
	copies := map[string]bool{}
	for _, message := range history.Messages {
		if message.Role != "user" {
			continue
		}
		for _, part := range message.Parts {
			if part.Type != "file" || part.Name != filepath.Base(source) {
				continue
			}
			path, err := store.FileURLToPath(part.URI)
			if err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(path)
			if err != nil || string(data) != contents {
				t.Fatalf("附件副本不完整: %v", err)
			}
			copies[path] = true
		}
	}
	if len(copies) != 2 {
		t.Fatalf("两轮运行没有收到各自的附件: %s", b)
	}
}
