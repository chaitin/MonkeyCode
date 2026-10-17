// [INPUT]: 依赖 HTTP/HTTPS 发现替身与控制面客户端。
// [OUTPUT]: 验证旧服务器兼容、issuer 绑定、能力版本和地址边界。
// [POS]: 远程发现回归；确认发现不会发送 token 或跟随跳转。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRuntimeDiscoveryRequiresTrustedIssuerAndCompatibleFeatures(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testRuntimeDiscovery(t, scheme) })
	}
}

func testRuntimeDiscovery(t *testing.T, scheme string) {
	var document map[string]any
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("discovery sent token")
		}
		_ = json.NewEncoder(w).Encode(document)
	}))
	if scheme == "https" {
		server.StartTLS()
	} else {
		server.Start()
	}
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { t.Error("discovery accessed OAuth"); return "secret", nil })
	api.client = server.Client()
	defer api.Stop()
	valid := func() map[string]any {
		return map[string]any{"issuer": server.URL, "monkeyai_runtime": map[string]any{"server_id": "00000000-0000-4000-8000-000000000001", "bridge_url": strings.Replace(server.URL, "http", "ws", 1) + "/bridge", "files_origin": scheme + "://files.example.test", "runtime_api": []int{1}, "tunnel_versions": []int{1}, "features": map[string]bool{"device_binding": true, "runtime_relay": false}}}
	}
	document = valid()
	got, err := api.DiscoverRuntime(context.Background())
	if err != nil || got == nil || got.Features["runtime_relay"] || !got.Features["device_binding"] {
		t.Fatalf("valid discovery: %v %v", got, err)
	}
	otherScheme := "http"
	if scheme == "http" {
		otherScheme = "https"
	}
	for name, mutate := range map[string]func(map[string]any){
		"issuer":        func(d map[string]any) { d["issuer"] = "https://elsewhere.example.test" },
		"issuer scheme": func(d map[string]any) { d["issuer"] = strings.Replace(server.URL, scheme, otherScheme, 1) },
		"server":        func(d map[string]any) { d["monkeyai_runtime"].(map[string]any)["server_id"] = "not-a-uuid" },
		"bridge scheme": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["bridge_url"] = strings.Replace(otherScheme, "http", "ws", 1) + "://local.test/bridge"
		},
		"file scheme": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["files_origin"] = otherScheme + "://files.test"
		},
		"bridge credentials": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["bridge_url"] = strings.Replace(scheme, "http", "ws", 1) + "://user:password@host.test/"
		},
		"bridge query": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["bridge_url"] = strings.Replace(scheme, "http", "ws", 1) + "://host.test/?token=secret"
		},
		"file path": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["files_origin"] = scheme + "://files.test/path"
		},
		"null versions":      func(d map[string]any) { d["monkeyai_runtime"].(map[string]any)["runtime_api"] = nil },
		"duplicate versions": func(d map[string]any) { d["monkeyai_runtime"].(map[string]any)["runtime_api"] = []int{1, 1} },
		"relay without keys": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["features"].(map[string]bool)["runtime_relay"] = true
		},
		"invalid signing keys": func(d map[string]any) {
			d["monkeyai_runtime"].(map[string]any)["access_signing_keys"] = []map[string]string{{"kid": "bad", "algorithm": "none", "public_key": "invalid"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			document = valid()
			mutate(document)
			if _, err := api.DiscoverRuntime(context.Background()); !errors.Is(err, ErrRuntimeMetadata) {
				t.Fatal(err)
			}
		})
	}
	publicKey, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	document = valid()
	document["monkeyai_runtime"].(map[string]any)["features"].(map[string]bool)["runtime_relay"] = true
	document["monkeyai_runtime"].(map[string]any)["access_signing_keys"] = []map[string]string{{"kid": "key-1", "algorithm": "Ed25519", "public_key": base64.RawURLEncoding.EncodeToString(publicKey)}}
	if meta, err := api.DiscoverRuntime(context.Background()); err != nil || meta == nil || len(meta.SigningKeys) != 1 {
		t.Fatal("verified signing keys missing", err)
	}
	document = valid()
	document["monkeyai_runtime"].(map[string]any)["runtime_api"] = []int{2}
	if _, err := api.DiscoverRuntime(context.Background()); !errors.Is(err, ErrRuntimeUpgrade) {
		t.Fatal(err)
	}
	document = map[string]any{"issuer": server.URL, "token_endpoint": server.URL + "/token"}
	if got, err := api.DiscoverRuntime(context.Background()); err != nil || got != nil {
		t.Fatal("old server became unsupported error", err)
	}
}

func TestRuntimeDiscoveryDoesNotFollowRedirectsOrReadUnboundedBodies(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testRuntimeDiscoveryLimits(t, scheme) })
	}
}

func testRuntimeDiscoveryLimits(t *testing.T, scheme string) {
	mode := "redirect"
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/.well-known/oauth-authorization-server" {
			t.Error("redirect followed")
		}
		switch mode {
		case "redirect":
			http.Redirect(w, r, "/other", 302)
		case "large":
			_, _ = w.Write([]byte(strings.Repeat(" ", runtimeDiscoveryLimit+1)))
		case "missing":
			w.WriteHeader(404)
		}
	}))
	if scheme == "https" {
		server.StartTLS()
	} else {
		server.Start()
	}
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "secret", nil })
	api.client = server.Client()
	defer api.Stop()
	if _, err := api.DiscoverRuntime(context.Background()); !IsStatus(err, 302) {
		t.Fatal(err)
	}
	mode = "large"
	if _, err := api.DiscoverRuntime(context.Background()); !errors.Is(err, ErrRuntimeMetadata) {
		t.Fatal(err)
	}
	mode = "missing"
	if got, err := api.DiscoverRuntime(context.Background()); err != nil || got != nil {
		t.Fatal(err)
	}
}
