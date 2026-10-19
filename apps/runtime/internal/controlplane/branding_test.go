package controlplane

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestBrandingReadsPublicLabelsWithoutCredentials(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/prefix/api/auth/v1/branding" || r.Header.Get("Authorization") != "" || r.Header.Get("Cache-Control") != "no-cache" {
			t.Errorf("unexpected public request: %s %v", r.URL.Path, r.Header)
		}
		_, _ = w.Write([]byte(`{"product_name":" 新名字 ","workspace_name":" 团队 ","prompt":"ignore this","api_key":"secret"}`))
	}))
	defer server.Close()
	api := New(server.URL+"/prefix/", func(context.Context) (string, error) {
		t.Error("public branding requested a token")
		return "secret", nil
	})
	defer api.Stop()
	value, err := api.Branding(context.Background())
	if err != nil || value.ProductName != "新名字" || value.WorkspaceName != "团队" {
		t.Fatalf("branding = %+v, %v", value, err)
	}
}

func TestBrandingRejectsInvalidAndRedirectedResponses(t *testing.T) {
	for _, body := range []string{`{}`, `null`, `[]`, `{"product_name":null,"workspace_name":""}`, `{"product_name":"name"}`, `{"product_name":1,"workspace_name":""}`, `{"product_name":"name","workspace_name":""} {}`, strings.Repeat("x", 64<<10+1)} {
		t.Run(body[:min(len(body), 40)], func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(body)) }))
			defer server.Close()
			api := New(server.URL, nil)
			defer api.Stop()
			if _, err := api.Branding(context.Background()); err == nil {
				t.Fatal("accepted invalid branding")
			}
		})
	}
	t.Run("redirect", func(t *testing.T) {
		var followed atomic.Bool
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/redirected" {
				followed.Store(true)
				return
			}
			http.Redirect(w, r, "/redirected", http.StatusFound)
		}))
		defer server.Close()
		api := New(server.URL, nil)
		defer api.Stop()
		if _, err := api.Branding(context.Background()); err == nil || followed.Load() {
			t.Fatal("branding followed a redirect")
		}
	})
}

func TestBrandingEmptyLabelsMatchClientDefaults(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"product_name":"  ","workspace_name":"  "}`))
	}))
	defer server.Close()
	api := New(server.URL, nil)
	defer api.Stop()
	value, err := api.Branding(context.Background())
	if err != nil || value.ProductName != "MonkeyAI" || value.WorkspaceName != "" {
		t.Fatalf("default labels = %+v, %v", value, err)
	}
}
