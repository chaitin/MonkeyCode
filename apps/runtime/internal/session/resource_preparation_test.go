/**
 * [INPUT]: 依赖真实会话创建入口、resources_test 的管理器与 library_test 的可控连接器目录。
 * [OUTPUT]: 验证新建重试固定默认凭证，手动选择按刷新后的目录校验；凭证失效或不支持绑定时最多同步一次，普通 400 不重试，普通 403 不推断资源类型，失败释放准备引用。
 * [POS]: 新建会话资源准备的回归测试；与恢复会话共用目录替身，不连接模型服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// ---------- 新建恢复 ----------

func TestNewSessionResyncsWhenCredentialNeedsAuthorization(t *testing.T) {
	for _, test := range []struct {
		name     string
		replaced bool
		explicit bool
	}{
		{"reauthorized", false, false},
		{"deleted-default-credential", true, false},
		{"explicit-reauthorized", false, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			source := &connectorSource{}
			source.publish(independentConnector(connectorKept, credentialKept))
			source.rejectUnauthorized(connectorKept)
			m, sync := resourcesManager(t, source)
			meta := map[string]any{"model": "fixture"}
			if test.explicit {
				meta["resourceChanges"] = []any{map[string]any{"kind": "connector_credential", "connectorId": connectorKept, "credentialId": credentialKept}}
			} else {
				preferences := bothEnabled(map[string]string{connectorKept: credentialKept})
				if _, err := m.deps.Local.SetResourcePreferences(preferences); err != nil {
					t.Fatal(err)
				}
			}
			wantCredential := credentialKept
			if test.replaced {
				wantCredential = credentialOther
			}
			sync.onSync = func() {
				source.publish(independentConnector(connectorKept, wantCredential))
				source.mu.Lock()
				source.resolve = nil
				source.mu.Unlock()
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			created, err := m.NewSession(ctx, t.TempDir(), meta, nil)
			if err != nil {
				t.Fatalf("refreshed authorization must allow creation: %v", err)
			}
			requests := source.requests()
			if sync.count() != 1 || len(requests) != 2 {
				t.Fatalf("expected one sync and two resolve requests, got %d and %d", sync.count(), len(requests))
			}
			bindings := requests[1]["connector_bindings"].(map[string]string)
			if test.replaced && len(bindings) != 0 {
				t.Fatalf("retry must discard a credential absent from the refreshed directory: %v", bindings)
			}
			if !test.replaced && bindings[connectorKept] != credentialKept {
				t.Fatalf("re-authorization must keep the selected credential: %v", bindings)
			}
			info, err := m.deps.Store.Get(created["sessionId"].(string))
			if err != nil || info == nil || info.ResourcePreferences == nil || info.ResourcePreferences.ConnectorBindings[connectorKept] != wantCredential {
				t.Fatalf("created session must persist the resolved credential: info=%+v err=%v", info, err)
			}
			assertNoPreparationLeases(t, m.deps.Library)
		})
	}
}

// ---------- 拒绝与清理 ----------

func TestNewSessionReportsResolutionFailureWithoutChangingChoices(t *testing.T) {
	for _, test := range []struct {
		name      string
		failure   error
		message   string
		syncs     int
		unchanged bool
	}{
		{"authorization-required", &controlplane.Error{Status: 403, Code: "authorization_required", Message: "POST https://example.invalid/api/v1/resources/resolve: HTTP 403"}, "Connector 1111", 1, false},
		{"forbidden", &controlplane.Error{Status: 403, Code: "forbidden", Message: "HTTP 403"}, "无权使用", 0, false},
		{"unknown-forbidden", &controlplane.Error{Status: 403, Message: "HTTP 403"}, "无权使用", 0, false},
		{"not-found", &controlplane.Error{Status: 404, Message: "HTTP 404"}, "所选资源已在服务端删除或变更", 1, false},
		{"unsupported-binding", &controlplane.Error{Status: 400, Code: "credential_binding_unsupported", Message: "此连接不使用独立凭证绑定"}, "此连接不使用独立凭证绑定", 1, true},
		{"invalid-binding", &controlplane.Error{Status: 400, Code: "credential_binding_invalid", Message: "凭证绑定无效"}, "凭证绑定无效", 0, true},
		{"login-required", &controlplane.Error{Status: 401, Message: "需要重新登录"}, "需要重新登录", 0, true},
		{"server-unavailable", &controlplane.Error{Status: 503, Message: "HTTP 503"}, "HTTP 503", 0, true},
		{"cancelled", context.Canceled, "context canceled", 0, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			source := &connectorSource{}
			source.publish(independentConnector(connectorKept, credentialKept, credentialOther))
			source.rejectWith(connectorKept, test.failure)
			m, sync := resourcesManager(t, source)
			preferences := bothEnabled(map[string]string{connectorKept: credentialKept})
			if _, err := m.deps.Local.SetResourcePreferences(preferences); err != nil {
				t.Fatal(err)
			}
			preferences = m.deps.Local.ResourcePreferences()
			// 初始目录尚未反映撤权；错误提示须读取同步后的目录，不能猜测凭证状态。
			sync.onSync = func() {
				source.publish(revoked(independentConnector(connectorKept, credentialKept, credentialOther), credentialKept))
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture"}, nil)
			if err == nil || !strings.Contains(err.Error(), test.message) {
				t.Fatalf("resolution failure must explain %q, got %v", test.message, err)
			}
			if test.unchanged && !errors.Is(err, test.failure) {
				t.Fatalf("unrelated errors must pass through unchanged: %v", err)
			}
			if test.name == "authorization-required" && (!strings.Contains(err.Error(), "重新认证") || strings.Contains(err.Error(), "https://")) {
				t.Fatalf("authorization failure must give credential guidance instead of the raw URL: %v", err)
			}
			requests := source.requests()
			if sync.count() != test.syncs || len(requests) != test.syncs+1 {
				t.Fatalf("unexpected recovery attempts: syncs=%d requests=%d", sync.count(), len(requests))
			}
			for _, request := range requests {
				if request["connector_bindings"].(map[string]string)[connectorKept] != credentialKept {
					t.Fatalf("an existing revoked credential must not silently switch to the authorized alternative: %v", request)
				}
			}
			if created != nil || len(m.deps.Store.List()) != 0 {
				t.Fatalf("failed preparation must not publish a session: %v", created)
			}
			if got := m.deps.Local.ResourcePreferences(); !reflect.DeepEqual(got, preferences) {
				t.Fatalf("failure must retain the user's choices: got %+v want %+v", got, preferences)
			}
			assertNoPreparationLeases(t, m.deps.Library)
		})
	}
}

func TestNewSessionDoesNotRetryAuthorizationWithoutSyncOrAfterCancellation(t *testing.T) {
	for _, cancelled := range []bool{false, true} {
		t.Run(map[bool]string{false: "no-catalog-sync", true: "cancelled-request"}[cancelled], func(t *testing.T) {
			source := &connectorSource{}
			source.publish(revoked(independentConnector(connectorKept, credentialKept), credentialKept))
			m, sync := resourcesManager(t, source)
			if _, err := m.deps.Local.SetResourcePreferences(bothEnabled(map[string]string{connectorKept: credentialKept})); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			failure := &controlplane.Error{Status: 403, Code: "authorization_required", Message: "HTTP 403"}
			if cancelled {
				source.resolve = func(map[string]any) (*resourcesync.ExpertManifest, error) {
					cancel()
					return nil, failure
				}
			} else {
				m.resources.deps.syncCatalogs = nil
				source.rejectWith(connectorKept, failure)
			}
			_, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture"}, nil)
			if cancelled && !errors.Is(err, context.Canceled) {
				t.Fatalf("request cancellation must remain recognizable: %v", err)
			}
			if !cancelled && (err == nil || !strings.Contains(err.Error(), "Connector 1111")) {
				t.Fatalf("without sync, use the known credential status to explain the failure: %v", err)
			}
			if sync.count() != 0 || len(source.requests()) != 1 {
				t.Fatalf("recovery must stop after the first request: syncs=%d requests=%d", sync.count(), len(source.requests()))
			}
			assertNoPreparationLeases(t, m.deps.Library)
		})
	}
}

func TestNewSessionRejectsExplicitCredentialInvalidatedDuringRefresh(t *testing.T) {
	for _, deleted := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoked", true: "deleted"}[deleted], func(t *testing.T) {
			source := &connectorSource{}
			source.publish(independentConnector(connectorKept, credentialKept, credentialOther))
			source.rejectUnauthorized(connectorKept)
			m, sync := resourcesManager(t, source)
			sync.onSync = func() {
				if deleted {
					source.publish(independentConnector(connectorKept, credentialOther))
				} else {
					source.publish(revoked(independentConnector(connectorKept, credentialKept, credentialOther), credentialKept))
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			changes := []any{map[string]any{"kind": "connector_credential", "connectorId": connectorKept, "credentialId": credentialKept}}
			created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "resourceChanges": changes}, nil)
			if err == nil || !strings.Contains(err.Error(), "Connector 1111") || !strings.Contains(err.Error(), "重新认证") {
				t.Fatalf("an explicitly chosen credential must retain the named authorization failure after refresh: %v", err)
			}
			if created != nil || len(m.deps.Store.List()) != 0 || len(m.deps.Local.ResourcePreferences().ConnectorBindings) != 0 {
				t.Fatal("failed explicit selection must not create a session or change defaults")
			}
			if sync.count() != 1 || len(source.requests()) != 1 {
				t.Fatalf("refreshed validation must reject the explicit credential before another resolve: syncs=%d requests=%d", sync.count(), len(source.requests()))
			}
			assertNoPreparationLeases(t, m.deps.Library)
		})
	}
}

func TestNewSessionRetryKeepsInitialCredentialWhenDefaultsChange(t *testing.T) {
	source := &connectorSource{}
	source.publish(independentConnector(connectorKept, credentialKept, credentialOther))
	source.resolve = func(input map[string]any) (*resourcesync.ExpertManifest, error) {
		if input["connector_bindings"].(map[string]string)[connectorKept] == credentialKept {
			return nil, &controlplane.Error{Status: 403, Code: "authorization_required", Message: "HTTP 403"}
		}
		return source.answer(input), nil
	}
	m, sync := resourcesManager(t, source)
	if _, err := m.deps.Local.SetResourcePreferences(bothEnabled(map[string]string{connectorKept: credentialKept})); err != nil {
		t.Fatal(err)
	}
	sync.onSync = func() {
		// 另一会话在这次请求等待目录时切换凭证，只应影响之后创建的会话。
		if _, err := m.deps.Local.RememberConnectorBindings(map[string]string{connectorKept: credentialOther}); err != nil {
			t.Fatal(err)
		}
		source.publish(revoked(independentConnector(connectorKept, credentialKept, credentialOther), credentialKept))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture"}, nil)
	if err == nil || !strings.Contains(err.Error(), "Connector 1111") || created != nil {
		t.Fatalf("retry must reject the original revoked credential instead of creating under another identity: created=%v err=%v", created, err)
	}
	if sync.count() != 1 || len(source.requests()) != 2 {
		t.Fatalf("expected one sync and two attempts using the initial credential: syncs=%d requests=%d", sync.count(), len(source.requests()))
	}
	for _, request := range source.requests() {
		if request["connector_bindings"].(map[string]string)[connectorKept] != credentialKept {
			t.Fatalf("retry changed the credential selected for this request: %v", request)
		}
	}
	if m.deps.Local.ResourcePreferences().ConnectorBindings[connectorKept] != credentialOther {
		t.Fatal("failed creation must preserve the other session's updated default")
	}
	assertNoPreparationLeases(t, m.deps.Library)
}

func TestNewSessionGenericForbiddenDoesNotBlameConnectorAuthorization(t *testing.T) {
	message := connectorResolutionMessage(&controlplane.Error{Status: 403, Code: "permission_denied"}, nil)
	if !strings.Contains(message, "HTTP 403") || !strings.Contains(message, "资源") || strings.Contains(message, "工具菜单") || strings.Contains(message, "重新认证") {
		t.Fatalf("a generic resolve rejection must cover expert, skill and rule permissions too: %s", message)
	}
}

func assertNoPreparationLeases(t *testing.T, library *Library) {
	t.Helper()
	library.mu.Lock()
	defer library.mu.Unlock()
	for key := range library.leases {
		if strings.HasPrefix(key, "create-") {
			t.Fatalf("preparation lease was not released: %s", key)
		}
	}
}
