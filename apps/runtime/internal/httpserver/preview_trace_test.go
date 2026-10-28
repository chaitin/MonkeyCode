package httpserver

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestPreviewProxyDiagnostics(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if string(body) != "private-html" {
			t.Error("request body changed")
		}
		if r.Header.Get("Authorization") != "Bearer upstream-secret" {
			t.Error("upstream credential changed")
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("private-image"))
	}))
	defer upstream.Close()
	var mu sync.Mutex
	var logs []string
	server, err := Start(Options{Token: "local-secret", Capability: func(name string) http.Handler {
		if name != "monkeyai-render" {
			return nil
		}
		return ProxyCapability(CapabilityTarget{URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer upstream-secret"}})
	}, Log: func(line string) { mu.Lock(); defer mu.Unlock(); logs = append(logs, line) }})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	for _, clientID := range []string{strings.Repeat("a", 32), "private-header"} {
		request, _ := http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d/cap/monkeyai-render/mcp", server.Port), strings.NewReader("private-html"))
		request.Header.Set("Authorization", "Bearer local-secret")
		request.Header.Set("X-MonkeyAI-Preview-Client-ID", clientID)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != http.StatusOK || string(data) != "private-image" {
			t.Fatal("response changed")
		}
	}
	server.Close()
	mu.Lock()
	defer mu.Unlock()
	text := strings.Join(logs, " ")
	for _, stage := range []string{"received", "upstream-connected", "upstream-request-written", "upstream-response-started", "upstream-status-200", "returned"} {
		if !strings.Contains(text, "stage="+stage) {
			t.Errorf("missing stage %s: %s", stage, text)
		}
	}
	if !strings.Contains(text, "client_id="+strings.Repeat("a", 32)) || !strings.Contains(text, "client_id=unknown") {
		t.Fatal("client correlation missing")
	}
	for _, secret := range []string{"private", "secret", "Bearer"} {
		if strings.Contains(text, secret) {
			t.Errorf("diagnostics leaked %s", secret)
		}
	}
}
