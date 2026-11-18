// [INPUT]: 依赖账号 HTTP 替身、积分与反馈接口。
// [OUTPUT]: 验证分页解析、错误信封、缓存与反馈上传。
// [POS]: billing 包的控制面契约回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package billing

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

func creditAccount() map[string]any {
	return map[string]any{"id": "account", "user_id": "user", "version": "1", "balance": "18.600000", "quota": "15000", "period_start_at": "2026-09-01T00:00:00+08:00", "period_end_at": "2026-10-01T00:00:00+08:00"}
}
func creditEntry(id string) map[string]any {
	return map[string]any{"id": id, "transaction_id": nil, "entry_type": "charge", "category": "model", "item_name": "Model", "credit_delta": "-1", "balance_after": "10", "mode": "local", "occurred_at": "2026-09-20T09:00:00Z"}
}
func billingFixture(t *testing.T, serve http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer synthetic-access-token" {
			t.Error("billing did not use OAuth access token")
		}
		serve(w, r)
	}))
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "synthetic-access-token", nil })
	t.Cleanup(api.Stop)
	c := NewClient(api, "user", nil)
	t.Cleanup(c.Stop)
	return c
}
func billingJSON(w http.ResponseWriter, value any) { _ = json.NewEncoder(w).Encode(value) }
func expectBillingError(t *testing.T, result map[string]any, reason string) {
	t.Helper()
	if !reflect.DeepEqual(result, map[string]any{"data": nil, "error": reason}) {
		t.Fatalf("result=%v, want %s", result, reason)
	}
}

func TestBillingPreservesExactAmountsAndProjectsOnlyPublicFields(t *testing.T) {
	c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/settings" {
			billingJSON(w, map[string]any{"settings": map[string]any{"billing": map[string]any{"enabled": true, "charging_mode": "local", "remote_billing_api_key": "never-forward"}}})
			return
		}
		if r.URL.Path != "/api/v1/billing/account" {
			t.Errorf("path=%s", r.URL.Path)
		}
		account := creditAccount()
		account["internal"] = "never-forward"
		// 旧服务端还会带冻结与可用积分，而且两者对不上；照常展示余额，这两项不往前端转
		account["frozen"] = "42"
		account["available"] = "-23.4"
		billingJSON(w, account)
	})
	result := c.Overview(context.Background(), false)
	if result["error"] != nil {
		t.Fatal(result)
	}
	data := result["data"].(map[string]any)
	if !reflect.DeepEqual(data["account"], creditAccount()) || !reflect.DeepEqual(data["policy"], map[string]any{"enabled": true, "charging_mode": "local"}) {
		t.Fatalf("data=%v", data)
	}
	b, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "never-forward") || strings.Contains(string(b), "internal") {
		t.Fatalf("private fields leaked: %s", b)
	}
	for amount, units := range map[string]string{"999999999999999999.999999": "999999999999999999999999", "-0.000001": "-1", "0.1": "100000"} {
		if got := creditUnits(amount).String(); got != units {
			t.Fatalf("%s = %s, want %s", amount, got, units)
		}
	}
}

func TestBillingShowsAccountValuesAsTheServerSendsThem(t *testing.T) {
	// 负额度、结束早于开始这类数值，照常展示，不因为数字之间对不上就拒收整份账户
	for _, patch := range []map[string]any{{"quota": "-1"}, {"balance": "-5"}, {"period_end_at": "2020-01-01T00:00:00Z"}} {
		t.Run(fmt.Sprint(patch), func(t *testing.T) {
			c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/v1/settings" {
					billingJSON(w, map[string]any{"settings": map[string]any{}})
					return
				}
				value := creditAccount()
				for key, item := range patch {
					value[key] = item
				}
				billingJSON(w, value)
			})
			result := c.Overview(context.Background(), false)
			if result["error"] != nil {
				t.Fatal(result)
			}
			account := result["data"].(map[string]any)["account"].(map[string]any)
			for key, item := range patch {
				if account[key] != item {
					t.Fatalf("%s=%v, want %v", key, account[key], item)
				}
			}
		})
	}
}

func TestBillingRejectsUnreadableFieldsAndForeignAccounts(t *testing.T) {
	for _, patch := range []map[string]any{{"balance": 18.6}, {"balance": "NaN"}, {"quota": nil}, {"user_id": "other"}, {"period_start_at": "2026-09-01"}, {"balance": "1.0000001"}} {
		t.Run(fmt.Sprint(patch), func(t *testing.T) {
			c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/v1/settings" {
					billingJSON(w, map[string]any{"settings": map[string]any{}})
					return
				}
				value := creditAccount()
				for key, item := range patch {
					value[key] = item
				}
				billingJSON(w, value)
			})
			expectBillingError(t, c.Overview(context.Background(), false), "invalid_response")
		})
	}
}

func TestBillingDistinguishesHTTPFailuresWithoutReturningTheBody(t *testing.T) {
	for status, reason := range map[int]string{401: "unauthorized", 403: "forbidden", 404: "unsupported", 501: "unsupported", 503: "unavailable"} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			c := billingFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(status)
				fmt.Fprint(w, "private-response-body")
			})
			expectBillingError(t, c.Overview(context.Background(), false), reason)
			result, err := c.Entries(context.Background(), nil)
			if err != nil {
				t.Fatal(err)
			}
			expectBillingError(t, result, reason)
		})
	}
}

func TestBillingPolicyFailureDoesNotHideAccountOrAssumeBillingEnabled(t *testing.T) {
	for _, mode := range []string{"unavailable", "missing", "unknown"} {
		t.Run(mode, func(t *testing.T) {
			c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/v1/settings" {
					billingJSON(w, creditAccount())
					return
				}
				switch mode {
				case "unavailable":
					w.WriteHeader(503)
				case "missing":
					fmt.Fprint(w, `{"settings":{}}`)
				case "unknown":
					fmt.Fprint(w, `{"settings":{"billing":{"enabled":true,"charging_mode":"future"}}}`)
				}
			})
			result := c.Overview(context.Background(), false)
			if result["error"] != nil {
				t.Fatal(result)
			}
			data := result["data"].(map[string]any)
			if !reflect.DeepEqual(data["account"], creditAccount()) {
				t.Fatal("policy failure hid the account")
			}
			var want any
			if mode == "unknown" {
				want = map[string]any{"enabled": true}
			}
			if !reflect.DeepEqual(data["policy"], want) {
				t.Fatalf("policy=%v, want %v", data["policy"], want)
			}
		})
	}
}

func TestBillingCoalescesReadsAndRevalidatesPolicyIndependently(t *testing.T) {
	var accounts, policies atomic.Int32
	c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/settings" {
			accounts.Add(1)
			billingJSON(w, creditAccount())
			return
		}
		if policies.Add(1) > 1 {
			if r.Header.Get("If-None-Match") != `"policy-v1"` {
				t.Error("missing policy ETag")
			}
			w.WriteHeader(304)
			return
		}
		w.Header().Set("ETag", `"policy-v1"`)
		fmt.Fprint(w, `{"settings":{"billing":{"enabled":true}}}`)
	})
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if result := c.Overview(context.Background(), false); result["error"] != nil {
				t.Errorf("overview=%v", result)
			}
		}()
	}
	wg.Wait()
	if accounts.Load() != 1 || policies.Load() != 1 {
		t.Fatalf("reads=%d policies=%d", accounts.Load(), policies.Load())
	}
	c.Overview(context.Background(), true)
	if accounts.Load() != 2 || policies.Load() != 1 {
		t.Fatal("account refresh must not invalidate the independent policy cache")
	}
	c.mu.Lock()
	c.cacheAt = time.Now().Add(-accountTTL - time.Second)
	c.policyAt = time.Now().Add(-policyTTL - time.Second)
	c.mu.Unlock()
	result := c.Overview(context.Background(), false)
	if result["error"] != nil || accounts.Load() != 3 || policies.Load() != 2 {
		t.Fatalf("revalidated=%v counts=%d/%d", result, accounts.Load(), policies.Load())
	}
	if !reflect.DeepEqual(result["data"].(map[string]any)["policy"], map[string]any{"enabled": true}) {
		t.Fatal("304 discarded policy")
	}
}

func TestBillingEntriesAllowlistQueriesAndPreserveRefundPrecision(t *testing.T) {
	entry := creditEntry("refund")
	entry["entry_type"], entry["credit_delta"], entry["balance_after"] = "refund", "0.000125", "-8.4"
	c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if r.URL.Path != "/api/v1/billing/entries" || query.Get("page") != "2" || query.Get("content") != "中文 & ?" || query.Has("user_id") || query.Has("serverUrl") {
			t.Errorf("untrusted query: %s", r.URL)
		}
		private := map[string]any{}
		for key, value := range entry {
			private[key] = value
		}
		private["metadata"] = "never-forward"
		billingJSON(w, map[string]any{"page": 2, "page_size": 20, "total": 21, "items": []any{private}})
	})
	result, err := c.Entries(context.Background(), map[string]any{"page": float64(2), "content": "中文 & ?", "entry_type": "refund", "user_id": "someone-else", "serverUrl": "https://invalid.test"})
	if err != nil || result["error"] != nil {
		t.Fatalf("result=%v err=%v", result, err)
	}
	if got := result["data"].(map[string]any)["items"]; !reflect.DeepEqual(got, []map[string]any{entry}) {
		t.Fatalf("entries=%v", got)
	}
}

func TestBillingSkipsMalformedEntriesButRejectsInvalidPages(t *testing.T) {
	for _, mode := range []string{"mixed", "duplicate", "wrong-page", "invalid-json"} {
		t.Run(mode, func(t *testing.T) {
			var warnings []string
			c := billingFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				if mode == "invalid-json" {
					fmt.Fprint(w, "<html>")
					return
				}
				valid, malformed, future := creditEntry("valid"), creditEntry("malformed"), creditEntry("future")
				malformed["credit_delta"] = float64(-1)
				future["category"], future["entry_type"], future["mode"], future["credit_delta"] = "video", "grant", "prepaid", "5"
				items := []any{valid, malformed, future}
				page := 1
				if mode == "duplicate" {
					items = []any{valid, valid}
				}
				if mode == "wrong-page" {
					page = 2
				}
				billingJSON(w, map[string]any{"page": page, "page_size": 20, "total": 3, "items": items})
			})
			c.logf = func(line string) { warnings = append(warnings, line) }
			result, err := c.Entries(context.Background(), nil)
			if err != nil {
				t.Fatal(err)
			}
			if mode != "mixed" {
				expectBillingError(t, result, "invalid_response")
				if len(warnings) != 1 {
					t.Fatal(warnings)
				}
				return
			}
			items := result["data"].(map[string]any)["items"].([]map[string]any)
			if len(items) != 2 || items[0]["id"] != "valid" || items[1]["category"] != "video" || items[1]["entry_type"] != "grant" || items[1]["mode"] != "prepaid" || len(warnings) != 1 {
				t.Fatalf("items=%v warnings=%v", items, warnings)
			}
		})
	}
}

func TestBillingInvalidFiltersFailBeforeHTTP(t *testing.T) {
	var calls atomic.Int32
	c := billingFixture(t, func(w http.ResponseWriter, _ *http.Request) { calls.Add(1); w.WriteHeader(500) })
	for _, query := range []map[string]any{{"page": float64(0)}, {"page": 1.5}, {"page_size": float64(101)}, {"category": "unknown"}, {"mode": "cloud"}, {"entry_type": "grant"}, {"from": "2026-09-20"}, {"from": "2026-09-21T00:00:00Z", "until": "2026-09-20T00:00:00Z"}, {"content": strings.Repeat("中", 67)}} {
		if _, err := c.Entries(context.Background(), query); err == nil {
			t.Fatalf("accepted invalid query %v", query)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("invalid query reached server")
	}
}

func TestBillingStopDiscardsLateResultsAndPreventsNewRequests(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	c := billingFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path == "/api/v1/settings" {
			fmt.Fprint(w, `{"settings":{}}`)
			return
		}
		close(started)
		<-release
		billingJSON(w, creditAccount())
	})
	// Release even on assertion failure, before httptest.Server.Close waits.
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	result := make(chan map[string]any, 1)
	go func() { result <- c.Overview(context.Background(), false) }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("account request never arrived")
	}
	c.Stop()
	unblock()
	select {
	case got := <-result:
		expectBillingError(t, got, "unavailable")
	case <-time.After(5 * time.Second):
		t.Fatal("late result did not finish")
	}
	before := calls.Load()
	expectBillingError(t, c.Overview(context.Background(), true), "unavailable")
	entries, err := c.Entries(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	expectBillingError(t, entries, "unavailable")
	if calls.Load() != before {
		t.Fatal("stopped client made new requests")
	}
}
