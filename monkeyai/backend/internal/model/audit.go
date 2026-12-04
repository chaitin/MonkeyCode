package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

// AuditText uses the administrator-selected model and its configured network policy.
// Unlike the interactive probe, it must never log or return raw upstream diagnostics.
func (s *Service) AuditText(ctx context.Context, id, instructions, prompt string) (string, error) {
	item, err := s.repository.Get(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return "", &web.Error{Status: 404, Code: "audit_model_unavailable"}
	}
	if err != nil {
		return "", web.Internal("internal_error")
	}
	if item.OwnershipType != "system" || !item.Enabled || item.Kind != KindText {
		return "", web.BadRequest("audit_model_unavailable")
	}
	upstream, err := textRequest(item, instructions, prompt)
	if err != nil {
		return "", web.BadRequest("audit_model_unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	transport, err := s.textTransport(ctx, item)
	if err != nil {
		return "", &web.Error{Status: 502, Code: "audit_upstream_failed"}
	}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, upstream.URL, bytes.NewReader(upstream.Body))
	if err != nil {
		return "", web.BadRequest("audit_model_unavailable")
	}
	req.Header = upstream.Header
	client := http.Client{Transport: netpolicy.Wrap(transport, s.network), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return "", auditTransportError(ctx, err)
	}
	defer res.Body.Close()
	if res.StatusCode == 408 || res.StatusCode == 504 {
		return "", &web.Error{Status: 504, Code: "audit_timeout"}
	}
	if res.StatusCode != 200 {
		return "", &web.Error{Status: 502, Code: "audit_upstream_failed"}
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, probeResponseLimit+1))
	if err != nil {
		return "", auditTransportError(ctx, err)
	}
	if len(body) <= probeResponseLimit && completedAuditResponse(item.Protocol, body) {
		if text, ok := probeContent(item.Protocol, body); ok {
			return text, nil
		}
	}
	return "", &web.Error{Status: 502, Code: "audit_invalid_result"}
}

func auditTransportError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return ctx.Err()
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return &web.Error{Status: 504, Code: "audit_timeout"}
	}
	if errors.Is(err, netpolicy.ErrDenied) {
		return &web.Error{Status: 403, Code: "audit_network_denied"}
	}
	return &web.Error{Status: 502, Code: "audit_upstream_failed"}
}

func completedAuditResponse(protocol Protocol, body []byte) bool {
	type part struct {
		Type    string
		Status  string
		Content []struct{ Type string }
	}
	var reply struct {
		Status  string
		Error   json.RawMessage
		Stop    string `json:"stop_reason"`
		Choices []struct {
			Finish  string `json:"finish_reason"`
			Message struct{ Refusal string }
		}
		Output []part
	}
	if json.Unmarshal(body, &reply) != nil || (len(reply.Error) > 0 && string(reply.Error) != "null") {
		return false
	}
	switch protocol {
	case ProtocolOpenAIChat:
		return len(reply.Choices) == 1 && reply.Choices[0].Message.Refusal == "" && (reply.Choices[0].Finish == "stop" || reply.Choices[0].Finish == "")
	case ProtocolOpenAIResponses:
		if reply.Status != "" && reply.Status != "completed" {
			return false
		}
		for _, out := range reply.Output {
			if out.Status != "" && out.Status != "completed" {
				return false
			}
			for _, p := range out.Content {
				if p.Type == "refusal" {
					return false
				}
			}
		}
		return true
	case ProtocolAnthropic:
		return reply.Stop == "end_turn" || reply.Stop == "stop_sequence" || reply.Stop == ""
	}
	return false
}
