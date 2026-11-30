/**
 * [INPUT]: 依赖真实创建入口、引擎适配器与隔离的 Go 子进程协议替身。
 * [OUTPUT]: 验证创建预算、迟到实例回收、操作映射先落盘与连接关闭后的创建完成；核对默认档继承与活动会话的模型配置刷新。
 * [POS]: 创建链路的回归测试；不连接模型服务，不等待生产环境的长超时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type creationCatalog struct{}

const operationSessionID = "20000000-0000-4000-8000-000000000001"

func (creationCatalog) Models() []models.AgentModel {
	return []models.AgentModel{{ID: "fixture", Model: "fixture", Protocol: models.ChatProtocols[0], ContextWindowTokens: 8192}}
}
func (creationCatalog) Gateway() *models.Gateway {
	return &models.Gateway{BaseURL: "https://gateway.example.test"}
}
func (creationCatalog) Key() *identity.GatewayKey { return &identity.GatewayKey{APIKey: "fixture"} }
func (creationCatalog) UserID() string            { return "fixture" }

func creationManager(t *testing.T) *Manager {
	t.Helper()
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	return &Manager{deps: Deps{
		ProfileDir: profile, Local: local, Models: models.NewRegistry(local, creationCatalog{}),
		Closing: func() bool { return false },
	}}
}

type reasoningCatalog struct {
	creationCatalog
	config models.ReasoningConfig
}

func (c *reasoningCatalog) Models() []models.AgentModel {
	list := c.creationCatalog.Models()
	list[0].Reasoning = &c.config
	return list
}

func TestSessionFollowsDeclaredDefaultAcrossCatalogChanges(t *testing.T) {
	m := creationManager(t)
	catalog := &reasoningCatalog{config: models.ReasoningConfig{SupportedEfforts: []string{"low", "high"}, DefaultEffort: "high"}}
	m.deps.Models = models.NewRegistry(m.deps.Local, catalog)
	inherited, err := m.creationConfig("fixture", nil, true)
	if err != nil || inherited.StoredThinking() != nil || inherited.ModelConfig.Thinking.Effort != "high" {
		t.Fatalf("create inherited: %+v, %v", inherited, err)
	}
	high := &engine.Thinking{Enabled: true, Effort: "high"}
	if err := m.deps.Local.RememberThinking("fixture", high); err != nil {
		t.Fatal(err)
	}
	chosen, err := m.creationConfig("fixture", nil, true)
	if err != nil || chosen.StoredThinking() == nil || *chosen.StoredThinking() != *high {
		t.Fatalf("create with preference: %+v, %v", chosen, err)
	}
	catalog.config.DefaultEffort = "low"
	if !m.stale(inherited, inherited.StoredThinking()) || m.stale(chosen, chosen.StoredThinking()) {
		t.Fatal("修改模型默认值只应刷新跟随默认的会话")
	}
	for _, prior := range []*Configuration{inherited, chosen} {
		got, err := m.savedSessionConfig("fixture", prior.StoredThinking())
		if err != nil || (prior == inherited && got.ModelConfig.Thinking.Effort != "low") || (prior == chosen && got.ModelConfig.Thinking.Effort != "high") {
			t.Fatalf("restore: %+v, %v", got, err)
		}
	}
	catalog.config.SupportedEfforts = []string{"low"}
	got, err := m.savedSessionConfig("fixture", chosen.StoredThinking())
	if err != nil || got.StoredThinking() == nil || got.ModelConfig.Thinking.Effort != "high" {
		t.Fatalf("恢复已删除档位: %+v, %v", got, err)
	}
	if err := m.deps.Local.RememberThinking("fixture", nil); err != nil || len(m.deps.Local.ModelThinking()) != 0 {
		t.Fatalf("清除档位偏好: %v", err)
	}
}

func TestSetThinkingRefreshesActiveModelCapabilities(t *testing.T) {
	m, _ := resourcesManager(t, &connectorSource{})
	s := storedSession(t, m, nil)
	ctx := context.Background()
	if err := m.ensureActive(ctx, s); err != nil {
		t.Fatal(err)
	}
	// 模拟目录已撤销图片输入，活动实例仍在使用先前的配置。
	m.mu.Lock()
	s.modelConfigStale = true
	s.capabilitySupportsImages = boolPtr(true)
	m.mu.Unlock()
	if _, err := m.SetThinking(ctx, s.stored.ID, true, &engine.Thinking{Enabled: true, Effort: "low"}, nil, nil); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.modelConfigStale || s.capabilitySupportsImages == nil || *s.capabilitySupportsImages {
		t.Fatal("完整配置生效后，能力服务应使用新的图片输入开关")
	}
}

func TestNewSessionBoundsEveryCreationMode(t *testing.T) {
	for _, once := range []bool{false, true} {
		t.Run(map[bool]string{false: "persistent", true: "run-once"}[once], func(t *testing.T) {
			m := creationManager(t)
			stopped := errors.New("stop before initialization")
			started := time.Now()
			var logged []string
			m.deps.Log = func(line string) { logged = append(logged, line) }
			m.deps.EnsureEngine = func(ctx context.Context) error {
				deadline, bounded := ctx.Deadline()
				remaining := time.Until(deadline)
				if !bounded || deadline.Before(started.Add(newSessionTimeout)) || remaining > newSessionTimeout {
					t.Fatalf("creation must carry one 150s deadline, got %v (bounded %v)", remaining, bounded)
				}
				return stopped
			}
			_, err := m.NewSession(context.Background(), t.TempDir(), map[string]any{"model": "fixture", "runOnce": once}, nil)
			if !errors.Is(err, stopped) {
				t.Fatalf("unexpected creation result: %v", err)
			}
			// 界面只拿到原因码，失败原因（引擎、能力的原文）必须留在运行日志里
			if len(logged) != 1 || !strings.Contains(logged[0], "[session/new] ") || !strings.Contains(logged[0], stopped.Error()) {
				t.Fatalf("creation failure logged %q", logged)
			}
		})
	}
	if newSessionTimeout+creationCleanupTimeout >= 180*time.Second {
		t.Fatal("creation and rollback must finish before the ACP client's 180s deadline")
	}
}

func TestNewSessionRejectsCancelledCallerBeforeSideEffects(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := (&Manager{}).NewSession(ctx, "", nil, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled creation returned %v", err)
	}
}

func TestMediaModelsFromMeta(t *testing.T) {
	for _, test := range []struct {
		name         string
		meta         map[string]any
		image, video string
	}{
		{"缺失", map[string]any{}, "", ""},
		{"不是对象", map[string]any{"mediaModels": "image-1"}, "", ""},
		{"只点名图片", map[string]any{"mediaModels": map[string]any{"image": "image-1"}}, "image-1", ""},
		{"两者都点名", map[string]any{"mediaModels": map[string]any{"image": "image-1", "video": "video-1"}}, "image-1", "video-1"},
		{"类型不对就忽略", map[string]any{"mediaModels": map[string]any{"image": 1, "video": true}}, "", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			image, video := mediaModelsFromMeta(test.meta)
			if image != test.image || video != test.video {
				t.Fatalf("got (%q, %q), want (%q, %q)", image, video, test.image, test.video)
			}
		})
	}
}

func TestCreationCleanupOutlivesTheRequestButRemainsBounded(t *testing.T) {
	type key struct{}
	ctx, cancel := context.WithCancel(context.WithValue(context.Background(), key{}, "request"))
	cancel()
	cleanup, stop := creationCleanupContext(ctx)
	defer stop()
	deadline, bounded := cleanup.Deadline()
	if cleanup.Err() != nil || cleanup.Value(key{}) != "request" || !bounded || time.Until(deadline) > creationCleanupTimeout {
		t.Fatalf("cleanup must retain request values with its own bounded lifetime: %v", cleanup.Err())
	}
}

func TestCreationStagesShareCallerBudgetAndDestroyLateEngineSession(t *testing.T) {
	for _, once := range []bool{false, true} {
		t.Run(map[bool]string{false: "persistent", true: "run-once"}[once], func(t *testing.T) {
			m := creationManager(t)
			gate := filepath.Join(t.TempDir(), "release-create")
			binary, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			e, err := engine.NewOhMyAgent(engine.Options{Bin: binary, Args: []string{"-test.run=^TestCreationEngineProcess$", "--"}, ProfileDir: m.deps.ProfileDir, Env: map[string]string{"MONKEYAI_TEST_CREATION_ENGINE": gate}})
			if err != nil {
				t.Fatal(err)
			}
			sessions, err := store.NewStore(m.deps.ProfileDir, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(sessions.FlushAll)
			reporter, err := reporting.New(reporting.Options{ProfileDir: m.deps.ProfileDir, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000001", ClientType: "desktop"}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(reporter.Stop)
			t.Cleanup(func() { _ = os.WriteFile(gate, nil, 0o600); e.Stop() })
			m.deps.Engine, m.deps.Store, m.deps.Reporting = e, sessions, reporter
			m.deps.Clients = NewRegistry(nil)
			m.deps.Log = func(string) {}
			m.deps.APIKey = func() string { return "fixture" }
			m.deps.Library = NewLibrary(m.deps.ProfileDir, m.deps.Local, nil, m.deps.Log)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := e.Start(ctx); err != nil {
				t.Fatal(err)
			}
			caller, stop := context.WithTimeout(context.Background(), 500*time.Millisecond)
			defer stop()
			deadline, _ := caller.Deadline()
			m.deps.EnsureEngine = func(ctx context.Context) error {
				if got, _ := ctx.Deadline(); !got.Equal(deadline) {
					t.Fatal("creation extended the caller's deadline")
				}
				// 启动阶段先消费一部分预算，后续 session/create 不能重新计时。
				select {
				case <-time.After(100 * time.Millisecond):
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			m = NewManager(m.deps)
			_, err = m.NewSession(caller, t.TempDir(), map[string]any{"model": "fixture", "runOnce": once}, nil)
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("blocked creation returned %v", err)
			}
			if late := time.Since(deadline); late > time.Second || len(sessions.List()) != 0 || m.oneShots.Has("late-session") {
				t.Fatalf("expired creation must return promptly without publishing a session: returned %v after the deadline, sessions=%d, oneShot=%v", late, len(sessions.List()), m.oneShots.Has("late-session"))
			}
			if err := os.WriteFile(gate, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			until := time.Now().Add(3 * time.Second)
			for {
				if data, err := os.ReadFile(gate + ".destroyed"); err == nil && string(data) == "late-session" {
					break
				}
				if time.Now().After(until) {
					t.Fatal("late engine session was not destroyed")
				}
				time.Sleep(5 * time.Millisecond)
			}
		})
	}
}

func operationCreationManager(t *testing.T) (*Manager, string) {
	t.Helper()
	m := creationManager(t)
	gate := filepath.Join(t.TempDir(), "create")
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	e, err := engine.NewOhMyAgent(engine.Options{Bin: binary, Args: []string{"-test.run=^TestCreationEngineProcess$", "--"}, ProfileDir: m.deps.ProfileDir, Env: map[string]string{"MONKEYAI_TEST_CREATION_ENGINE": gate}})
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := store.NewStore(m.deps.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sessions.FlushAll)
	reporter, err := reporting.New(reporting.Options{ProfileDir: m.deps.ProfileDir, Device: reporting.Device{MachineID: uuid.NewString(), ClientType: "desktop"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reporter.Stop)
	t.Cleanup(func() { _ = os.WriteFile(gate, nil, 0o600); e.Stop() })
	m.deps.Engine, m.deps.Store, m.deps.Reporting = e, sessions, reporter
	m.deps.Clients = NewRegistry(nil)
	m.deps.Log = func(string) {}
	m.deps.APIKey = func() string { return "fixture" }
	m.deps.Library = NewLibrary(m.deps.ProfileDir, m.deps.Local, nil, m.deps.Log)
	m.deps.EnsureEngine = func(ctx context.Context) error { _, err := e.Start(ctx); return err }
	return NewManager(m.deps), gate
}

func TestAcceptedCreationFinishesAfterObserverDisconnects(t *testing.T) {
	m, gate := operationCreationManager(t)
	target := device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}
	ops := operation.New(m.deps.ProfileDir, target.UserID)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		ops.Close(ctx)
	})
	digest, _ := operation.Digest(map[string]any{"cwd": "", "model": "fixture"})
	request := operation.Request{OperationID: uuid.NewString(), Method: "session/new", Target: target, Digest: digest}
	run := func(ctx context.Context, attempt *operation.Attempt) (any, error) {
		return m.NewSessionForOperation(ctx, "", map[string]any{"model": "fixture"}, nil, attempt.BindSession)
	}
	waiter, cancel := context.WithCancel(context.Background())
	defer cancel()
	first := make(chan error, 1)
	go func() { _, err := ops.Execute(waiter, request, run); first <- err }()
	until := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(gate + ".creating"); err == nil {
			break
		}
		if time.Now().After(until) {
			t.Fatal("creation did not reach the engine")
		}
		time.Sleep(5 * time.Millisecond)
	}
	record, err := ops.Get(target, request.OperationID)
	if err != nil || record.SessionID != operationSessionID {
		t.Fatalf("engine started without operation mapping: %+v %v", record, err)
	}
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	response, err := ops.Execute(ctx, request, run)
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(response, &created) != nil || created.SessionID != operationSessionID {
		t.Fatalf("response: %s", response)
	}
	if len(m.deps.Store.List()) != 1 {
		t.Fatal("reconnect created another session")
	}
	if record, err := ops.Get(target, request.OperationID); err != nil || record.State != operation.Completed {
		t.Fatalf("completion: %+v %v", record, err)
	}
}

func TestCreationCannotSubmitUntilItsSessionMappingIsDurable(t *testing.T) {
	m, gate := operationCreationManager(t)
	want := errors.New("disk full while saving operation mapping")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := m.NewSessionForOperation(ctx, "", map[string]any{"model": "fixture"}, nil, func(string) error { return want })
	if !errors.Is(err, want) {
		t.Fatalf("mapping failure: %v", err)
	}
	if _, err := os.Stat(gate + ".creating"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("engine created before mapping was saved")
	}
	data, err := os.ReadFile(gate + ".deleted")
	if err != nil || string(data) != operationSessionID {
		t.Fatalf("preallocated engine directory not reclaimed: %s %v", data, err)
	}
	if len(m.deps.Store.List()) != 0 {
		t.Fatal("failed mapping published a session")
	}
}

// ---------- 隔离引擎替身 ----------
func TestCreationEngineProcess(t *testing.T) {
	gate := os.Getenv("MONKEYAI_TEST_CREATION_ENGINE")
	if gate == "" {
		return
	}
	encoder := json.NewEncoder(os.Stdout)
	_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "system/ready", "params": map[string]any{"capabilities": []string{"sessionResources", "session/generate_id", "sessionDelete"}}})
	decoder := json.NewDecoder(os.Stdin)
	for {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				SessionID string `json:"session_id"`
			} `json:"params"`
		}
		if decoder.Decode(&request) != nil {
			break
		}
		result := map[string]any{}
		if request.Method == "session/generate_id" {
			result["session_id"] = operationSessionID
		}
		if request.Method == "session/create" {
			_ = os.WriteFile(gate+".creating", []byte(request.Params.SessionID), 0o600)
			for {
				if _, err := os.Stat(gate); err == nil {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			result["session_id"] = "late-session"
			if request.Params.SessionID != "" {
				result["session_id"] = request.Params.SessionID
			}
		}
		if request.Method == "session/delete" {
			_ = os.WriteFile(gate+".deleted", []byte(request.Params.SessionID), 0o600)
			result["deleted"] = true
		}
		if request.Method == "session/destroy" {
			_ = os.WriteFile(gate+".destroyed", []byte(request.Params.SessionID), 0o600)
		}
		_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
	}
	os.Exit(0)
}
