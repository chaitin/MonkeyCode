// [INPUT]: 依赖会话存储、模型目录和本机引擎协议替身。
// [OUTPUT]: 验证模型切换落盘、引擎重启后的档位保存、专家切换结果读回，以及目录故障后的发送重试。
// [POS]: 会话模型切换回归，覆盖未加载会话与活动实例。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

type noticeCatalog struct{ creationCatalog }

func (noticeCatalog) Models() []models.AgentModel {
	ds := creationCatalog{}.Models()[0]
	ds.DisplayName = "DeepSeek"
	glm := ds
	glm.ID, glm.Model, glm.DisplayName = "glm", "glm-flash", "GLM 5.3 Flash"
	glm.SupportsVision = true
	return []models.AgentModel{ds, glm}
}

func TestConfirmedModelSwitchNotice(t *testing.T) {
	m, _ := resourcesManagerWith(t, &connectorSource{}, noticeCatalog{})
	s := storedSession(t, m, nil)
	if err := m.ensureActive(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	set := func(id string) error {
		_, err := m.SetModel(context.Background(), s.stored.ID, id, nil, false, nil, nil)
		return err
	}
	if err := set("glm"); err != nil {
		t.Fatal(err)
	}
	if err := set("glm"); err != nil {
		t.Fatal(err)
	}
	if err := set("missing"); err == nil {
		t.Fatal("不存在的模型不应切换成功")
	}
	if err := set("fixture"); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.NewStore(m.deps.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := reopened.Page(s.stored.ID, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	changes := page.Session.ModelSwitches
	if len(changes) != 2 || changes[0].At <= 0 || changes[0].From != "DeepSeek" || changes[0].To != "GLM 5.3 Flash" || changes[1].From != changes[0].To || changes[1].To != changes[0].From || len(page.Messages) != 0 {
		t.Fatalf("切换记录不正确，或产生了多余的助手回复：%+v, %+v", changes, page.Messages)
	}
}

func TestInactiveModelSwitchWithUnavailableExpert(t *testing.T) {
	m, _ := resourcesManagerWith(t, &connectorSource{}, noticeCatalog{})
	s := storedSession(t, m, nil)
	id := s.stored.ID
	if _, err := m.SetState(id, store.StatePatch{"model": "retired", "expertId": "reviewer", "context": store.Context{Used: 120, Window: 4096}}, false); err != nil {
		t.Fatal(err)
	}
	revision := s.stored.ConfigurationRevision
	if _, err := m.SetModel(t.Context(), id, "missing", nil, false, nil, &revision); err == nil {
		t.Fatal("失效的目标模型通过了校验")
	}
	thinking := &engine.Thinking{Enabled: true, Effort: "high"}
	result, err := m.SetModel(t.Context(), id, "glm", thinking, true, nil, &revision)
	if err != nil {
		t.Fatal(err)
	}
	if result["model"] != "glm" || result["contextWindow"] != int64(8192) || isActive(s) {
		t.Fatalf("未加载会话的模型切换回执错误: %v, phase=%s", result, s.phase)
	}
	if _, err := m.SetModel(t.Context(), id, "fixture", nil, false, nil, &revision); err == nil {
		t.Fatal("过期的配置版本覆盖了新选择")
	}
	reopened, err := store.NewStore(m.deps.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := reopened.Get(id)
	if err != nil || info == nil || info.Model != "glm" || info.Thinking == nil || *info.Thinking != *thinking || info.ExpertID != "reviewer" ||
		info.Context == nil || info.Context.Used != 120 || info.Context.Window != 8192 || len(info.ModelSwitches) != 1 {
		t.Fatalf("会话选择或上下文未正确保存: %+v, %v", info, err)
	}
	low := &engine.Thinking{Enabled: true, Effort: "low"}
	if _, err := m.SetThinking(t.Context(), id, true, low, nil, nil); err != nil || s.stored.Thinking == nil || *s.stored.Thinking != *low || isActive(s) {
		t.Fatalf("未加载会话未采用新档位: %v", err)
	}
	if err := m.ensureActive(t.Context(), s); !errors.Is(err, resourcesync.ErrExpertUnavailable) || isActive(s) {
		t.Fatalf("恢复时必须校验原专家: %v", err)
	}
}

func TestPromptIdentifiesUnavailableExpertDuringPreparation(t *testing.T) {
	var online atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/experts" {
			t.Errorf("意外的资源请求: %s", r.URL.Path)
		}
		if !online.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = io.WriteString(w, `{"version":"1","experts":[]}`)
	}))
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "fixture", nil })
	t.Cleanup(api.Stop)
	m, _ := resourcesManager(t, &connectorSource{})
	source := resourcesync.NewResourceSync(resourcesync.ResourceOptions{API: api, ProfileDir: m.deps.ProfileDir})
	t.Cleanup(source.Stop)
	m.resources.deps.resources = source
	s := storedSession(t, m, nil)
	if _, err := m.SetState(s.stored.ID, store.StatePatch{"expertId": "reviewer"}, false); err != nil {
		t.Fatal(err)
	}
	input := []map[string]any{{"type": "text", "text": "continue"}}
	_, err := m.Prompt(t.Context(), s.stored.ID, input, nil)
	if err == nil || err.Error() != "对话资源暂时无法加载，请重试" || source.Ready("experts") {
		t.Fatalf("目录请求失败时应提示重试: %v", err)
	}
	online.Store(true)
	_, err = m.Prompt(t.Context(), s.stored.ID, input, nil)
	if err == nil || err.Error() != "expert_unavailable" || isActive(s) || !source.Ready("experts") {
		t.Fatalf("发送前未指出失效的专家: %v", err)
	}
}

func TestLoadRecoversExpertSwitchAfterModelWithdrawal(t *testing.T) {
	t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", "unknown")
	m, s := expertSwitchFixture(t)
	id := s.stored.ID
	if _, err := m.SetExpert(t.Context(), id, "reviewer", nil, nil); err == nil || s.stored.PendingExpertSwitch == nil {
		t.Fatalf("未建立结果未知的专家切换: %v", err)
	}
	if _, err := m.SetState(id, store.StatePatch{"model": "retired"}, false); err != nil {
		t.Fatal(err)
	}
	client, _ := testClient(t, m.deps.Clients, nil)
	m.deps.Clients.SetHistoryHTTP(client, true)
	ensureEngine := m.deps.EnsureEngine
	unreachable := errors.New("engine unreachable")
	m.deps.EnsureEngine = func(context.Context) error { return unreachable }
	m.mu.Lock()
	s.connectorError = "previous connector error"
	m.mu.Unlock()
	if _, err := m.LoadSession(t.Context(), id, client); !errors.Is(err, unreachable) || s.stored.PendingExpertSwitch == nil {
		t.Fatalf("无法确认专家时仍应返回读回失败的原因: %v", err)
	}
	m.deps.EnsureEngine = ensureEngine
	if _, err := m.LoadSession(t.Context(), id, client); err != nil {
		t.Fatal(err)
	}
	if s.stored.PendingExpertSwitch != nil || s.stored.ExpertID != "reviewer" {
		t.Fatal("加载历史后专家切换结果仍未确认")
	}
}

func TestModelSettingsAfterEngineRestart(t *testing.T) {
	for _, setting := range []string{"model", "thinking"} {
		t.Run(setting, func(t *testing.T) {
			m, _ := resourcesManagerWith(t, &connectorSource{}, noticeCatalog{})
			s := storedSession(t, m, nil)
			if err := m.ensureActive(t.Context(), s); err != nil {
				t.Fatal(err)
			}
			m.deps.EnsureEngine = func(ctx context.Context) error {
				if err := m.deps.Engine.DestroySession(ctx, s.stored.ID); err != nil {
					return err
				}
				m.mu.Lock()
				setPhase(s, PhaseCreated, m.log)
				m.resources.onEngineExit(s)
				m.mu.Unlock()
				return nil
			}
			thinking := &engine.Thinking{Enabled: true, Effort: "high"}
			if setting == "model" {
				result, err := m.SetModel(t.Context(), s.stored.ID, "glm", thinking, true, nil, nil)
				if err != nil || result["contextWindow"] != int64(8192) || s.stored.Model != "glm" {
					t.Fatalf("实例消失后模型未采用目录配置: %v, %v", result, err)
				}
			} else if _, err := m.SetThinking(t.Context(), s.stored.ID, true, thinking, nil, nil); err != nil {
				t.Fatal(err)
			}
			if isActive(s) || s.stored.Thinking == nil || *s.stored.Thinking != *thinking {
				t.Fatalf("实例消失后思考档位错误: %v", s.stored.Thinking)
			}
		})
	}
}

func TestConcurrentResumeAndModelSwitch(t *testing.T) {
	m, _ := resourcesManagerWith(t, &connectorSource{}, noticeCatalog{})
	s := storedSession(t, m, nil)
	id := s.stored.ID
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	started, resume := make(chan struct{}), make(chan struct{})
	var first sync.Once
	m.deps.EnsureEngine = func(ctx context.Context) error {
		first.Do(func() {
			close(started)
			select {
			case <-resume:
			case <-ctx.Done():
			}
		})
		return ctx.Err()
	}
	loaded := make(chan error, 1)
	go func() { loaded <- m.ensureActive(ctx, s) }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if s.configuring.TryLock() {
		s.configuring.Unlock()
		close(resume)
		<-loaded
		t.Fatal("恢复期间允许改写已读取的模型配置")
	}
	switched := make(chan error, 1)
	go func() {
		_, err := m.SetModel(ctx, id, "glm", nil, false, nil, nil)
		switched <- err
	}()
	close(resume)
	loadErr, switchErr := <-loaded, <-switched
	m.mu.Lock()
	defer m.mu.Unlock()
	if loadErr != nil || switchErr != nil || !isActive(s) || s.stored.Model != "glm" || s.capabilitySupportsImages == nil || !*s.capabilitySupportsImages {
		t.Fatalf("并发恢复后引擎能力与已存模型不一致: %v, %v, %s", loadErr, switchErr, s.stored.Model)
	}
}

func TestCloseDuringResumeKeepsSessionClosed(t *testing.T) {
	m, _ := resourcesManager(t, &connectorSource{})
	s := storedSession(t, m, nil)
	id := s.stored.ID
	m.deps.EnsureEngine = func(ctx context.Context) error { return m.CloseSession(ctx, id) }
	if err := m.ensureActive(t.Context(), s); err == nil || s.phase != PhaseClosing || m.Find(id) != nil {
		t.Fatalf("恢复期间关闭的会话又被激活: %v, %s", err, s.phase)
	}
}
