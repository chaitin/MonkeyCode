package setting

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestModelNetworkAdminGet(t *testing.T) {
	store := &memoryStore{records: map[string]Record{}}
	router := chi.NewRouter()
	router.Route("/api/admin/v1", NewService(store).RegisterAdmin)
	get := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/admin/v1/settings/model_network", nil))
		return w
	}
	check := func(want Record) {
		t.Helper()
		w := get()
		var got Record
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("读取模型网络设置：状态 %d，响应 %s", w.Code, w.Body.String())
		}
	}
	check(Record{Key: "model_network", SchemaVersion: 1, Value: json.RawMessage(`{"blocked_cidrs":[]}`)})
	if len(store.records) != 0 {
		t.Fatal("读取默认配置不应写入记录")
	}
	saved := Record{Key: "model_network", SchemaVersion: 2, Value: json.RawMessage(`{"blocked_cidrs":["10.0.0.0/8"]}`), UpdatedByUserID: "admin"}
	store.records[saved.Key] = saved
	check(saved)
	store.err = errors.New("数据库不可用")
	if w := get(); w.Code != http.StatusInternalServerError {
		t.Fatalf("读取失败时不应返回默认配置：%d", w.Code)
	}
}

func TestModelNetworkSettingsAreIndependent(t *testing.T) {
	ctx := t.Context()
	store := &memoryStore{records: map[string]Record{}}
	s := NewService(store)
	read := func(key string) []netip.Prefix {
		t.Helper()
		ips, err := s.blockedCIDRs(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		return ips
	}
	if len(read("model_network")) != 0 {
		t.Fatal("未配置时应为空")
	}
	for key, data := range map[string]string{"mcp": `{"blocked_cidrs":["10.0.0.0/8"]}`, "model_network": `{"blocked_cidrs":["::ffff:192.0.2.8/120"]}`} {
		if _, err := s.Put(ctx, key, json.RawMessage(data), 1, "admin"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Put(ctx, "model_network", json.RawMessage(`{"blocked_cidrs":["invalid"]}`), 1, "admin"); err == nil {
		t.Fatal("无效设置应被拒绝")
	}
	if x := read("model_network"); len(x) != 1 || x[0].String() != "192.0.2.0/24" {
		t.Fatal(x)
	}
	cfg, err := s.AgentConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := cfg.Settings["model_network"]; ok {
		t.Fatal("不应下发模型网络配置")
	}
	if _, err := s.Put(ctx, "model_network", json.RawMessage(`{"blocked_cidrs":[]}`), 1, "admin"); err != nil {
		t.Fatal(err)
	}
	if x := read("mcp"); len(x) != 1 || x[0].String() != "10.0.0.0/8" {
		t.Fatal(x)
	}
	store.err = errors.New("读取失败")
	if _, err := s.ModelBlockedCIDRs(ctx); !errors.Is(err, store.err) {
		t.Fatal(err)
	}
}
