/**
 * [INPUT]: 依赖模型发现入口与本地 HTTP 服务。
 * [OUTPUT]: 验证试调用及重试的引擎 User-Agent、协议、分页、错误分类与凭据边界。
 * [POS]: 模型发现的隔离回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/models"
)

const discoveryTestKey = "synthetic-provider-secret"

func discoveryInput(protocol, base string) map[string]any {
	return map[string]any{"protocol": protocol, "base_url": base, "api_key": discoveryTestKey, "model_id": "custom-model"}
}

func TestDiscoverModelsPreservesProviderOrderAndCapabilities(t *testing.T) {
	for _, protocol := range []string{"openai_chat_completions", "openai_responses"} {
		t.Run(protocol, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer "+discoveryTestKey {
					t.Errorf("unexpected request: %s %s %v", r.Method, r.URL, r.Header)
				}
				fmt.Fprint(w, `{"data":[{"id":"custom-x","name":"Custom X","context_length":32000,"top_provider":{"max_completion_tokens":4096},"architecture":{"input_modalities":["text","image"]}},{"id":"custom-x"},{"id":" mystery "},{"id":""},"garbage",{"id":42}]}`)
			}))
			defer server.Close()
			got, err := DiscoverModels(context.Background(), discoveryInput(protocol, server.URL+"/v1/"))
			if err != nil {
				t.Fatal(err)
			}
			want := []map[string]any{{"id": "custom-x", "display_name": "Custom X", "context_window_tokens": int64(32000), "max_output_tokens": int64(4096), "supports_vision": true}, {"id": "mystery"}}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("models=%#v, want %#v", got, want)
			}
		})
	}
}

func TestAnthropicDiscoveryPaginatesAndStopsOnRepeatedCursor(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if r.URL.Path != "/v1/models" || r.URL.Query().Get("limit") != "1000" || r.Header.Get("x-api-key") != discoveryTestKey || r.Header.Get("anthropic-version") != "2023-06-01" || r.Header.Get("Authorization") != "" {
			t.Errorf("incorrect Anthropic request: %s %v", r.URL, r.Header)
		}
		if n == 1 {
			fmt.Fprint(w, `{"data":[{"id":"first"}],"has_more":true,"last_id":"first"}`)
			return
		}
		if r.URL.Query().Get("after_id") != "first" {
			t.Error("missing pagination cursor")
		}
		fmt.Fprint(w, `{"data":[{"id":"first"},{"id":"second"}],"has_more":true,"last_id":"first"}`)
	}))
	defer server.Close()
	got, err := DiscoverModels(context.Background(), discoveryInput("anthropic", server.URL))
	if err != nil || !reflect.DeepEqual(got, []map[string]any{{"id": "first"}, {"id": "second"}}) || calls.Load() != 2 {
		t.Fatalf("models=%v, err=%v, calls=%d", got, err, calls.Load())
	}
}

func TestDiscoveryClassifiesHTTPAndMalformedResponsesWithoutExposingSecrets(t *testing.T) {
	for _, tc := range []struct {
		status       int
		body, reason string
	}{
		{401, discoveryTestKey, "upstream_unauthorized"}, {403, discoveryTestKey, "upstream_unauthorized"},
		{404, "", "upstream_models_unsupported"}, {405, "", "upstream_models_unsupported"}, {500, discoveryTestKey, "upstream_error"},
		{200, "<html>", "upstream_invalid_response"}, {200, `{"data":{}}`, "upstream_invalid_response"}, {200, "null", "upstream_invalid_response"},
	} {
		t.Run(fmt.Sprintf("%d/%s", tc.status, tc.body), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.status); fmt.Fprint(w, tc.body) }))
			defer server.Close()
			_, err := DiscoverModels(context.Background(), discoveryInput("openai_responses", server.URL))
			var failure *Error
			if !errors.As(err, &failure) || failure.Reason != tc.reason || strings.Contains(err.Error(), discoveryTestKey) {
				t.Fatalf("failure=%v", err)
			}
			if tc.status != 200 && (failure.Status == nil || *failure.Status != tc.status) {
				t.Fatalf("lost HTTP status: %+v", failure)
			}
		})
	}
}

func TestDiscoveryRejectsInvalidInputBeforeContactingProvider(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { calls.Add(1); fmt.Fprint(w, `{"data":[]}`) }))
	defer server.Close()
	for _, patch := range []map[string]any{{"protocol": "image_generation"}, {"base_url": "file:///tmp/secret"}, {"base_url": "https://user:pass@example.test"}, {"base_url": "relative"}, {"api_key": "  "}, {"api_key": 42}} {
		input := discoveryInput("openai_responses", server.URL)
		for key, value := range patch {
			input[key] = value
		}
		if _, err := DiscoverModels(context.Background(), input); err == nil {
			t.Fatalf("accepted invalid input: %v", patch)
		}
	}
	input := discoveryInput("openai_responses", server.URL)
	input["model_id"] = " "
	if _, err := TestModelRequest(context.Background(), input); err == nil {
		t.Fatal("empty model accepted")
	}
	if calls.Load() != 0 {
		t.Fatal("invalid input reached provider")
	}
}

func TestProviderRedirectNeverForwardsTheKey(t *testing.T) {
	var received atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { received.Add(1); fmt.Fprint(w, `{"data":[]}`) }))
	defer destination.Close()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL+"/stolen", http.StatusTemporaryRedirect)
	}))
	defer source.Close()
	input := discoveryInput("openai_responses", source.URL)
	if _, err := DiscoverModels(context.Background(), input); err == nil {
		t.Fatal("discovery followed redirect")
	}
	result, err := TestModelRequest(context.Background(), input)
	if err != nil || result["reason"] != "upstream_unreachable" {
		t.Fatalf("redirect result=%v, err=%v", result, err)
	}
	if received.Load() != 0 {
		t.Fatal("provider key was forwarded to redirect target")
	}
}

func TestModelProbeUsesProtocolSpecificBodyAndRetriesOnlyWithoutOutputCap(t *testing.T) {
	for _, tc := range []struct {
		protocol, path, cap string
		attempts            int
	}{
		{"openai_chat_completions", "/v1/chat/completions", "max_tokens", 2},
		{"openai_responses", "/v1/responses", "max_output_tokens", 2},
		{"anthropic", "/v1/messages", "max_tokens", 1},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n := calls.Add(1)
				if got, want := r.UserAgent(), "ohmyagent "+models.BundledEngineVersion(); got != want {
					t.Errorf("attempt %d User-Agent = %q, want %q", n, got, want)
				}
				if r.Method != "POST" || r.URL.Path != tc.path || r.Header.Get("Content-Type") != "application/json" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					w.WriteHeader(400)
					return
				}
				if body["model"] != "custom-model" {
					t.Errorf("model=%v", body["model"])
				}
				_, capped := body[tc.cap]
				if capped != (n == 1) {
					t.Errorf("attempt %d has cap=%v", n, capped)
				}
				if tc.protocol == "openai_responses" {
					if body["input"] != "ping" {
						t.Error("wrong Responses prompt")
					}
				} else if !reflect.DeepEqual(body["messages"], []any{map[string]any{"role": "user", "content": "ping"}}) {
					t.Errorf("wrong messages: %v", body)
				}
				if tc.protocol == "anthropic" {
					if r.Header.Get("x-api-key") != discoveryTestKey {
						t.Error("missing Anthropic key")
					}
				} else if r.Header.Get("Authorization") != "Bearer "+discoveryTestKey {
					t.Error("missing bearer")
				}
				if n == 1 {
					w.WriteHeader(422)
					fmt.Fprint(w, `{"error":{"message":"cap unsupported"}}`)
					return
				}
				fmt.Fprint(w, `{"model":"resolved-model"}`)
			}))
			defer server.Close()
			result, err := TestModelRequest(context.Background(), discoveryInput(tc.protocol, server.URL+"/v1/"))
			if err != nil || calls.Load() != int32(tc.attempts) {
				t.Fatalf("result=%v err=%v calls=%d", result, err, calls.Load())
			}
			if tc.protocol == "anthropic" {
				if result["ok"] != false || result["reason"] != "upstream_request_rejected" {
					t.Fatalf("result=%v", result)
				}
			} else if result["ok"] != true || result["model"] != "resolved-model" {
				t.Fatalf("result=%v", result)
			}
		})
	}
}

func TestModelProbeClassifiesFailuresAndRedactsProviderMessages(t *testing.T) {
	for status, reason := range map[int]string{400: "upstream_request_rejected", 401: "upstream_unauthorized", 403: "upstream_unauthorized", 404: "upstream_model_not_found", 429: "upstream_rate_limited", 503: "upstream_unavailable"} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"message": "rejected " + discoveryTestKey + "\n" + strings.Repeat("界", 220)}})
			}))
			defer server.Close()
			result, err := TestModelRequest(context.Background(), discoveryInput("openai_responses", server.URL))
			if err != nil || result["ok"] != false || result["reason"] != reason {
				t.Fatalf("result=%v err=%v", result, err)
			}
			message, _ := result["message"].(string)
			if strings.Contains(message, discoveryTestKey) || strings.Contains(message, "\n") || len([]rune(message)) > 201 {
				t.Fatalf("unsafe error: %q", message)
			}
			want := int32(1)
			if status == 400 {
				want = 2
			}
			if calls.Load() != want {
				t.Fatalf("attempts=%d, want %d", calls.Load(), want)
			}
		})
	}
}

func TestDiscoveryBoundsResponseSizeAndHonorsCancellation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", fmt.Sprint(maxBodyBytes+1))
		fmt.Fprint(w, "{")
	}))
	defer server.Close()
	_, err := DiscoverModels(context.Background(), discoveryInput("openai_responses", server.URL))
	var failure *Error
	if !errors.As(err, &failure) || failure.Reason != "upstream_invalid_response" {
		t.Fatalf("oversized response: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = DiscoverModels(ctx, discoveryInput("openai_responses", server.URL))
	if !errors.As(err, &failure) || failure.Reason != "upstream_unreachable" {
		t.Fatalf("cancelled discovery: %v", err)
	}
}
