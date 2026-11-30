// [INPUT]: 依赖真实计划存储、模型目录和 ACP 保存入口。
// [OUTPUT]: 验证计划保留显式强度、跟随设备默认模型和校验媒体模型。
// [POS]: 调度配置写入与执行解析的回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"os"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

type scheduleChoiceCatalog struct{ operationCatalog }

func (c scheduleChoiceCatalog) Models() []models.AgentModel {
	return append((mediaModelsCatalog{}).Models(), models.AgentModel{ID: "kimi", Model: "kimi-k3@kimi", Protocol: "anthropic"})
}

func TestScheduleSaveValidatesEffort(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := operationAppWithEngine(t, scheduleChoiceCatalog{}, engine.Options{Bin: bin}, access.SessionRead)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const server = "https://fixture.invalid"
	a.identity = identity.New(identity.Options{ServerURL: server, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(string) {}})
	check(a.identity.Adopt(&identity.Credentials{Server: server, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}))
	db, err := schedule.Open(t.TempDir(), "fixture")
	check(err)
	a.schedules = db
	defer db.Close()
	a.registerSchedules()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, true)
	defer conn.Close()
	spec := schedule.Spec{Name: "配置测试", Prompt: "离线测试", Rule: "daily", Clock: "09:00", Zone: "UTC", Notice: "none", Model: "kimi", Effort: "medium"}
	save := func(id string, revision int, enabled bool, want string) {
		t.Helper()
		r := wire.call(t, "_monkeyai/schedules/save", map[string]any{"id": id, "spec": spec, "revision": revision, "enabled": enabled})
		if want == "" {
			if r.Error != nil {
				t.Fatal(r.Error)
			}
			return
		}
		if r.Error == nil {
			t.Fatalf("未拒绝 %s", want)
		}
		data, _ := r.Error.Data.(map[string]any)
		if data["reason"] != want {
			t.Fatalf("错误原因 %v，预期 %s", data, want)
		}
	}
	id := uuid.NewString()
	save(id, 0, true, "")
	id = uuid.NewString()
	spec.Effort = "high"
	save(id, 0, true, "")
	spec.Effort = "max"
	save(id, 1, true, "")
	p, err := db.Plan(id)
	check(err)
	cfg, err := a.sessions.ResolveScheduledConfig(p.Model, p.Effort)
	check(err)
	if cfg.ModelConfig.Thinking.Effort != "max" {
		t.Fatal("运行时丢失显式档位")
	}
	id = uuid.NewString()
	spec.Model = ""
	spec.Effort = "medium"
	check(a.local.SetDefaultModel("kimi"))
	save(id, 0, false, "")
	id = uuid.NewString()
	check(a.local.SetDefaultModel("fixture"))
	save(id, 0, true, "")
	p, err = db.Plan(id)
	check(err)
	if p.Model != "" {
		t.Fatal("保存时固化了默认模型")
	}
	check(a.local.SetDefaultModel("kimi"))
	spec.Prompt = "换默认模型后继续编辑"
	save(id, 1, false, "")
	save(id, 2, true, "")
	cfg, err = a.sessions.ResolveScheduledConfig("", "medium")
	check(err)
	if cfg.ModelConfig.Thinking.Effort != "medium" {
		t.Fatal("调整默认模型后，仍应按原计划执行 medium")
	}
	spec.Effort = "default"
	save(id, 3, true, "")
	cfg, err = a.sessions.ResolveScheduledConfig(spec.Model, spec.Effort)
	check(err)
	if cfg.Model != "kimi" {
		t.Fatal("未采用新的默认模型")
	}
	id = uuid.NewString()
	spec.Model = "removed"
	save(id, 0, true, "model_unavailable")
	check(db.Save(id, 0, spec, true, time.Now()))
	save(id, 1, false, "")
	id = uuid.NewString()
	spec.Model = ""
	spec.MediaModels = schedule.MediaModels{Image: "video-last"}
	save(id, 0, true, "model_unavailable")
	spec.MediaModels = schedule.MediaModels{Image: "image-last", Video: "video-last"}
	save(id, 0, true, "")
	p, err = db.Plan(id)
	check(err)
	if p.MediaModels != spec.MediaModels {
		t.Fatalf("重开计划时媒体选择不一致: %+v", p.MediaModels)
	}
}
