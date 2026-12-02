package model

import (
	"context"
	"log/slog"
	"strings"
	"unicode/utf8"
)

const ModelErrorLogLimit = 4096

// LogModelRequestError records bounded upstream diagnostics, never request bodies
// or authentication headers. Redact the configured key before truncating echoes.
func LogModelRequestError(ctx context.Context, logger *slog.Logger, kind string, item Model, status int, body []byte, cause error) {
	if logger == nil {
		logger = slog.Default()
	}
	summary := func(value string) (string, bool) {
		oversized := len(value) > ModelErrorLogLimit
		if item.APIKey != "" {
			value = strings.ReplaceAll(value, item.APIKey, "[REDACTED]")
		}
		truncated := len(value) > ModelErrorLogLimit
		if truncated {
			value = value[:ModelErrorLogLimit]
			for !utf8.ValidString(value) && len(value) > 0 {
				value = value[:len(value)-1]
			}
		}
		return value, truncated || oversized
	}
	upstream, truncated := summary(string(body))
	message := ""
	if cause != nil {
		message, _ = summary(cause.Error())
	}
	logger.ErrorContext(ctx, "模型请求失败", "module", "model", "model_kind", kind,
		"model_id", item.ID, "model_name", item.ModelID, "protocol", item.Protocol,
		"upstream_status", status, "upstream_body", upstream, "upstream_body_truncated", truncated, "error", message)
}
