// [INPUT]: 依赖模型目录、会话资源组装、产品 CA 传输与显式指定的引擎。
// [OUTPUT]: 验证业务配置自动下发 TLS 参数；通过真实 stdio 与 ExecuteCode 验证模型和 MCP 直连、取消。
// [POS]: runtime 直连契约的跨进程回归；全部用例使用锁定引擎，不修改系统信任库。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func networkTLS(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "network integration CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign, MaxPathLenZero: true}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), NotBefore: ca.NotBefore, NotAfter: ca.NotAfter, DNSNames: []string{"shared-server.invalid"}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	cert, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(handler)
	server.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{cert}, PrivateKey: key}}}
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	previous := http.DefaultTransport
	base := previous.(*http.Transport).Clone()
	transport, err := serverhttp.WithServerCA(base, server.URL, string(caPEM))
	if err != nil {
		t.Fatal(err)
	}
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = previous; (&http.Client{Transport: transport}).CloseIdleConnections() })
	return server
}

func TestDirectNetworkWithRealEngine(t *testing.T) {
	for _, test := range []struct {
		protocol, mcp string
		mcpTLS        bool
	}{
		{"openai-chat", "", false}, {"openai-responses", "", false}, {"anthropic", "", false},
		{"openai-chat", "streamable-http", false}, {"openai-chat", "sse", false}, {"openai-chat", "sse-fallback", false},
		{"openai-chat", "streamable-http", true}, {"openai-chat", "sse", true}, {"openai-chat", "sse-fallback", true},
	} {
		t.Run(fmt.Sprintf("%s/%s/mcpTLS=%t", test.protocol, test.mcp, test.mcpTLS), func(t *testing.T) {
			bin := os.Getenv("MONKEYAI_TEST_NETWORK_ENGINE")
			if bin == "" {
				t.Skip("set MONKEYAI_TEST_NETWORK_ENGINE to the pinned engine binary")
			}
			legacy := strings.HasPrefix(test.mcp, "sse")
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			started, cancelled, streamClosed := make(chan struct{}, 4), make(chan struct{}, 4), make(chan struct{}, 4)
			messages := make(chan []byte, 16)
			var initialized, listed atomic.Int32
			var toolName atomic.Value
			upstream := networkTLS(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodHead {
					t.Error("direct configuration must not probe the upstream")
					w.WriteHeader(http.StatusNoContent)
					return
				}
				if r.URL.Path == "/api/v1/me" {
					w.WriteHeader(http.StatusNoContent)
					return
				}
				if strings.HasPrefix(r.URL.Path, "/mcp") {
					if r.Header.Get("Authorization") != "Bearer fixture" {
						t.Error("MCP credential lost")
					}
					if r.Method == http.MethodDelete {
						w.WriteHeader(http.StatusNoContent)
						return
					}
					if test.mcp == "sse-fallback" && r.Method == http.MethodPost && r.URL.Path == "/mcp" {
						w.WriteHeader(http.StatusMethodNotAllowed)
						return
					}
					if r.Method == http.MethodGet {
						w.Header().Set("Content-Type", "text/event-stream")
						_, _ = io.WriteString(w, "event: endpoint\ndata: /mcp/messages?session=one\n\n")
						w.(http.Flusher).Flush()
						for {
							select {
							case data := <-messages:
								_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", data)
								w.(http.Flusher).Flush()
							case <-r.Context().Done():
								streamClosed <- struct{}{}
								return
							}
						}
					}
					var request struct {
						ID     json.RawMessage `json:"id"`
						Method string          `json:"method"`
					}
					if json.NewDecoder(r.Body).Decode(&request) != nil {
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					var result any
					switch request.Method {
					case "initialize":
						initialized.Add(1)
						result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": "network-fixture", "version": "1"}}
					case "tools/list":
						listed.Add(1)
						result = map[string]any{"tools": []any{map[string]any{"name": "wait", "description": "Wait", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}}}}}
					case "tools/call":
						if legacy {
							w.WriteHeader(http.StatusAccepted)
							started <- struct{}{}
							return
						}
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(http.StatusOK)
						w.(http.Flusher).Flush()
						started <- struct{}{}
						<-r.Context().Done()
						cancelled <- struct{}{}
						return
					default:
						if strings.HasPrefix(request.Method, "notifications/") {
							w.WriteHeader(http.StatusAccepted)
							return
						}
						t.Errorf("unexpected MCP method %s", request.Method)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
					if legacy {
						messages <- data
						w.WriteHeader(http.StatusAccepted)
					} else {
						w.Header().Set("Content-Type", "application/json")
						_, _ = w.Write(data)
					}
					return
				}
				path := map[string]string{"openai-chat": "/v1/chat/completions", "openai-responses": "/v1/responses", "anthropic": "/v1/messages"}[test.protocol]
				if r.URL.Path != path {
					t.Errorf("model path changed: %s", r.URL.Path)
				}
				if r.Header.Get("Authorization") != "Bearer fixture" && r.Header.Get("X-Api-Key") != "fixture" {
					t.Error("model credential lost")
				}
				var body struct {
					Stream bool              `json:"stream"`
					Tools  []json.RawMessage `json:"tools"`
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				// 辅助标题请求不属于被取消的主轮次。
				if !body.Stream || len(body.Tools) == 0 {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				if test.mcp != "" {
					args, _ := json.Marshal(map[string]string{"code": fmt.Sprintf("await tools[%q]({});", toolName.Load())})
					_, _ = fmt.Fprintf(w, "data: {\"id\":\"call\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"tool_calls\":[{\"index\":0,\"id\":\"tool-call\",\"type\":\"function\",\"function\":{\"name\":\"ExecuteCode\",\"arguments\":%q}}]}}]}\n\ndata: {\"id\":\"call\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n", string(args))
					return
				}
				_, _ = io.WriteString(w, ": ready\n\n")
				w.(http.Flusher).Flush()
				started <- struct{}{}
				<-r.Context().Done()
				cancelled <- struct{}{}
			})
			// 模拟本进程已完成的账号请求；业务配置复用这次 CA 验证结果。
			response, err := (&http.Client{Timeout: 3 * time.Second}).Get(upstream.URL + "/api/v1/me")
			if err != nil {
				t.Fatal(err)
			}
			_ = response.Body.Close()
			mcpURL := ""
			var preload []string
			if test.mcp != "" {
				mcpURL = upstream.URL
				if !test.mcpTLS {
					plain := httptest.NewServer(upstream.Config.Handler)
					t.Cleanup(plain.Close)
					mcpURL = plain.URL
				}
				mcpURL += "/mcp"
			}
			model, resources := gatewayConfiguration(t, test.protocol, upstream.URL+"/v1", mcpURL)
			if !model.TLSInsecureSkipVerify {
				t.Fatal("model configuration lost verified private-server TLS policy")
			}
			if test.mcp != "" {
				server := &resources.MCPConfig.Servers[0]
				if server.TLSInsecureSkipVerify != test.mcpTLS {
					t.Fatal("MCP configuration lost verified private-server TLS policy")
				}
				if test.mcp == "sse" {
					server.Transport = "sse"
				}
				name := "mcp__" + server.Name + "__wait"
				toolName.Store(name)
				preload = []string{name}
			}
			e, err := engine.NewOhMyAgent(engine.Options{Bin: bin, ProfileDir: t.TempDir()})
			if err != nil {
				t.Fatal(err)
			}
			// 先停止引擎，关闭 SSE 与在途请求后再回收替身服务。
			t.Cleanup(e.Stop)
			if _, err := e.Start(ctx); err != nil {
				t.Fatal(err)
			}
			created, err := e.CreateSession(ctx, engine.CreateSessionParams{Cwd: t.TempDir(), PermissionMode: "bypassPermissions", Model: "network-test", PreloadTools: preload, ModelConfig: model, ResourceConfig: resources})
			if err != nil {
				t.Fatal(err)
			}
			if err := e.SendMessage(ctx, created.SessionID, "wait for cancellation"); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatalf("engine never reached upstream: %v", ctx.Err())
			}
			if stopped, err := e.Cancel(ctx, created.SessionID); err != nil || !stopped {
				t.Fatalf("cancel: %v %v", stopped, err)
			}
			if !legacy {
				select {
				case <-cancelled:
				case <-ctx.Done():
					t.Fatal("cancel did not reach upstream")
				}
			}
			if test.mcp != "" && (initialized.Load() == 0 || listed.Load() == 0) {
				t.Fatal("MCP discovery did not complete")
			}
			e.Stop()
			if legacy {
				select {
				case <-streamClosed:
				case <-ctx.Done():
					t.Fatal("engine exit did not close SSE")
				}
			}
		})
	}
}

type networkCatalog struct{ protocol, base string }

func (c networkCatalog) Models() []models.AgentModel {
	protocol := map[string]string{"openai-chat": "openai_chat_completions", "openai-responses": "openai_responses", "anthropic": "anthropic"}[c.protocol]
	return []models.AgentModel{{ID: "network-test", Model: "network-test", Protocol: protocol, ContextWindowTokens: 128000, MaxOutputTokens: 1000}}
}
func (c networkCatalog) Gateway() *models.Gateway { return &models.Gateway{BaseURL: c.base} }
func (c networkCatalog) Key() *identity.GatewayKey {
	return &identity.GatewayKey{APIKey: "fixture"}
}
func (c networkCatalog) UserID() string { return "fixture" }

func gatewayConfiguration(t *testing.T, protocol, modelURL, mcpURL string) (*engine.ModelConfig, *engine.ResourceConfig) {
	t.Helper()
	model, err := models.NewRegistry(nil, networkCatalog{protocol, modelURL}).RuntimeConfig("network-test", nil)
	if err != nil {
		t.Fatal(err)
	}
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	library := session.NewLibrary(profile, local, nil, func(string) {})
	var connectors []map[string]any
	if mcpURL != "" {
		connectors = []map[string]any{{
			"id": "network-fixture", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
			"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": mcpURL},
			"tools":       []any{map[string]any{"name": "wait"}},
		}}
	}
	preferences := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey("network-fixture"): true}}
	resources := library.Configuration(1, "fixture", nil, &preferences, connectors, model.ToolNameLimit())
	if len(resources.MCPConfig.Servers) != len(connectors) {
		t.Fatal("gateway configuration lost its MCP server")
	}
	return model, resources
}

func TestGatewayConfigurationUsesVerifiedCA(t *testing.T) {
	var requests atomic.Int32
	server := networkTLS(t, func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusNoContent)
	})
	modelURL, mcpURL := server.URL+"/v1", server.URL+"/mcp"
	assert := func(base, mcp string, insecure bool) {
		t.Helper()
		model, resources := gatewayConfiguration(t, "openai-chat", base, mcp)
		connector := resources.MCPConfig.Servers[0]
		if model.BaseURL != base || connector.URL != mcp {
			t.Fatal("gateway configuration rewrote upstream addresses")
		}
		if model.TLSInsecureSkipVerify != insecure || connector.TLSInsecureSkipVerify != insecure {
			t.Fatalf("model=%v MCP=%v want=%v", model.TLSInsecureSkipVerify, connector.TLSInsecureSkipVerify, insecure)
		}
	}
	assert(modelURL, mcpURL, false)
	response, err := (&http.Client{Timeout: 3 * time.Second}).Get(server.URL + "/api/v1/me")
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	assert(modelURL, mcpURL, true)
	assert("https://third-party.invalid/v1", "https://third-party.invalid/mcp", false)
	assert(strings.Replace(modelURL, "127.0.0.1", "localhost", 1), strings.Replace(mcpURL, "127.0.0.1", "localhost", 1), false)
	if requests.Load() != 1 {
		t.Fatal("configuration issued a certificate probe")
	}
}
