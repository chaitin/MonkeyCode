// [INPUT]: 依赖真实 HTTP 控制面与配对响应。
// [OUTPUT]: 验证配对响应的形状校验，拒绝非法 id、短 secret、错误 scheme 与偏离本机服务端的二维码。
// [POS]: 配对数据进入界面前的边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const (
	testPairingID     = "00000000-0000-4000-8000-000000000001"
	testPairingSecret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)

func pairingAPI(t *testing.T, handler http.HandlerFunc) (*API, *int32) {
	t.Helper()
	var requests int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	t.Cleanup(api.Stop)
	return api, &requests
}

func TestCreatePairingRejectsBadPayload(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{"非法配对 id", `{"pairing_id":"not-a-uuid","secret":"` + testPairingSecret + `","qr_payload":"monkeyai-mobile://pair/scan?server=https%3A%2F%2Fx","expires_in":60}`},
		{"过短 secret", `{"pairing_id":"` + testPairingID + `","secret":"short","qr_payload":"monkeyai-mobile://pair/scan?server=https%3A%2F%2Fx","expires_in":60}`},
		{"错误 scheme", `{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret + `","qr_payload":"monkeyai://pair/scan?server=@@SERVER@@","expires_in":60}`},
		{"过期窗口不合理", `{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret + `","qr_payload":"monkeyai-mobile://pair/scan?server=@@SERVER@@","expires_in":3600}`},
		{"缺少服务端", `{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret + `","qr_payload":"monkeyai-mobile://pair/scan?id=x","expires_in":60}`},
		{"错误 https 域名", `{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret + `","qr_payload":"https://evil.example/app-link/scan?v=1&server=@@SERVER@@&id=` + testPairingID + `&secret=` + testPairingSecret + `","expires_in":60}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			api, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				// @@SERVER@@ 用它自己实际监听的地址替换，保证「服务端不匹配」这一条不是误判。
				_, _ = w.Write([]byte(strings.ReplaceAll(tc.body, "@@SERVER@@", "http%3A%2F%2F"+r.Host)))
			})
			if _, err := api.CreatePairing(t.Context()); err == nil {
				t.Fatal("非法响应必须拒绝")
			}
		})
	}
}

func TestCreatePairingRejectsForeignServer(t *testing.T) {
	api, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret +
			`","qr_payload":"monkeyai-mobile://pair/scan?server=https%3A%2F%2Fevil.example","expires_in":60}`))
	})
	if _, err := api.CreatePairing(t.Context()); err == nil {
		t.Fatal("二维码指向其他服务端时必须拒绝")
	}
}

func TestCreatePairingAcceptsValidPayload(t *testing.T) {
	api, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret +
			`","qr_payload":"monkeyai-mobile://pair/scan?v=1&server=http%3A%2F%2F` + r.Host +
			`&id=` + testPairingID + `&secret=` + testPairingSecret + `","expires_in":60}`))
	})
	result, err := api.CreatePairing(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if result.ExpiresIn != 60 || result.ID != testPairingID {
		t.Fatalf("结果不合规: %+v", result)
	}
}

func TestCreatePairingAcceptsAppLinkPayload(t *testing.T) {
	for _, prefix := range []string{
		"https://work.baizhi.cloud/app-link/scan/?",
		"https://work.baizhi.cloud/app-link/scan?",
	} {
		t.Run(prefix, func(t *testing.T) {
			api, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"pairing_id":"` + testPairingID + `","secret":"` + testPairingSecret +
					`","qr_payload":"` + prefix + `v=1&server=http%3A%2F%2F` + r.Host +
					`&id=` + testPairingID + `&secret=` + testPairingSecret + `","expires_in":60}`))
			})
			result, err := api.CreatePairing(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if result.ExpiresIn != 60 || result.ID != testPairingID {
				t.Fatalf("结果不合规: %+v", result)
			}
		})
	}
}

func TestPairingStatusValidatesShape(t *testing.T) {
	api, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"` + testPairingID + `","status":"joined","expires_at":"2026-11-03T10:05:00Z","device":{"display_name":"Pixel","platform":"android","os_version":"14"}}`))
	})
	status, err := api.PairingStatus(t.Context(), testPairingID)
	if err != nil {
		t.Fatal(err)
	}
	if status.Status != PairingJoined || status.Device == nil || status.Device.DisplayName != "Pixel" {
		t.Fatalf("状态不合规: %+v", status)
	}

	bad, _ := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"` + testPairingID + `","status":"unknown","expires_at":"2026-11-03T10:05:00Z"}`))
	})
	if _, err := bad.PairingStatus(t.Context(), testPairingID); err == nil {
		t.Fatal("未知状态必须拒绝")
	}
}

func TestApprovePairingValidatesUserCode(t *testing.T) {
	api, requests := pairingAPI(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"approved"}`))
	})
	for _, code := range []string{"", "ABCD", "abcd-efgh", "ABCD-EFGHI", "ABCD_EFGH"} {
		if err := api.ApprovePairing(t.Context(), testPairingID, code); err == nil {
			t.Fatalf("非法配对码必须拒绝: %q", code)
		}
	}
	if atomic.LoadInt32(requests) != 0 {
		t.Fatal("非法配对码不应发出请求")
	}
	if err := api.ApprovePairing(t.Context(), testPairingID, "ABCD-EFGH"); err != nil {
		t.Fatal(err)
	}
}
