package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestModelRequestErrorLogIsBoundedAndRedactsKey(t *testing.T) {
	for _, kind := range []string{"embedding", "vision"} {
		t.Run(kind, func(t *testing.T) {
			var logs bytes.Buffer
			logger := slog.New(slog.NewJSONHandler(&logs, nil))
			LogModelRequestError(t.Context(), logger, kind, Model{ModelID: "example", APIKey: "provider-secret"}, 400,
				[]byte("provider-secret "+strings.Repeat("错", 2000)), errors.New("rejected provider-secret"))
			var record map[string]any
			if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
				t.Fatal(err)
			}
			body := record["upstream_body"].(string)
			if strings.Contains(logs.String(), "provider-secret") || !strings.Contains(body, "[REDACTED]") || len(body) > ModelErrorLogLimit || !utf8.ValidString(body) || record["upstream_body_truncated"] != true || record["model_kind"] != kind {
				t.Fatalf("invalid log: %s", logs.String())
			}
		})
	}
}

func TestEmbeddingHTTPErrorIncludesModelAndLogsUpstreamBody(t *testing.T) {
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"unsupported dimension provider-secret"}}`))
	}))
	defer upstream.Close()
	item := Model{ID: "configured-id", ModelID: "embedding-example", Kind: KindEmbedding, Protocol: ProtocolEmbedding, Enabled: true, BaseURL: upstream.URL, APIKey: "provider-secret"}
	_, err := NewService(&repositoryStub{}).EmbedConfiguredText(t.Context(), item, "private-document-input")
	if err == nil || !strings.Contains(err.Error(), "向量模型（embedding-example）") || !strings.Contains(err.Error(), "HTTP 400") {
		t.Fatalf("error=%v", err)
	}
	var record map[string]any
	if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if record["model_kind"] != "embedding" || record["upstream_status"] != float64(400) || !strings.Contains(record["upstream_body"].(string), "unsupported dimension") || strings.Contains(logs.String(), "provider-secret") || strings.Contains(logs.String(), "private-document-input") {
		t.Fatalf("log=%s", logs.String())
	}
}

func TestEmbeddingResponseValidationLogsOriginalBody(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		valid      bool
	}{
		{name: "error JSON", body: `{"error":{"message":"invalid model provider-secret"}}`},
		{name: "empty vector", body: `{"data":[{"embedding":[]}]}`},
		{name: "inconsistent dimensions", body: `{"data":[{"embedding":[1,2]},{"embedding":[1]}]}`},
		{name: "oversized dimensions", body: `{"data":[{"embedding":[` + strings.Repeat("0,", maxEmbeddingDimensions) + `0]}]}`},
		{name: "invalid JSON", body: `upstream invalid response`},
		{name: "valid vector", body: `{"data":[{"embedding":[1,2,3]}]}`, valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			previous := slog.Default()
			slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
			t.Cleanup(func() { slog.SetDefault(previous) })
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(tc.body)) }))
			defer upstream.Close()
			item := Model{ID: "configured-id", ModelID: "embedding-example", Kind: KindEmbedding, Protocol: ProtocolEmbedding, Enabled: true, BaseURL: upstream.URL, APIKey: "provider-secret"}
			result, err := NewService(&repositoryStub{}).EmbedConfiguredText(t.Context(), item, "private-document-input")
			if tc.valid {
				if err != nil || len(result.Vector) != 3 || logs.Len() != 0 {
					t.Fatalf("result=%v error=%v log=%s", result, err, logs.String())
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "向量模型（embedding-example）") {
				t.Fatalf("error=%v", err)
			}
			var record map[string]any
			// A single JSON record also ensures validation does not log the failure twice.
			if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
				t.Fatal(err)
			}
			expected := strings.ReplaceAll(tc.body, item.APIKey, "[REDACTED]")
			truncated := len(expected) > ModelErrorLogLimit
			if truncated {
				expected = expected[:ModelErrorLogLimit]
			}
			if record["upstream_body"] != expected || record["upstream_status"] != float64(200) || record["model_kind"] != "embedding" || record["upstream_body_truncated"] != truncated || strings.Contains(logs.String(), item.APIKey) || strings.Contains(logs.String(), "private-document-input") {
				t.Fatalf("log=%s", logs.String())
			}
		})
	}
}
