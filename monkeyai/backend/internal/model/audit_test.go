package model

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"net/http"
	"net/http/httptest"
	"testing"
)

type auditRepo struct {
	Repository
	item Model
}

func (r *auditRepo) Get(_ context.Context, id string) (Model, error) {
	if id != r.item.ID {
		return Model{}, ErrNotFound
	}
	return r.item, nil
}
func TestAuditTextProtocols(t *testing.T) {
	for _, tc := range []struct {
		proto       Protocol
		path, reply string
	}{{ProtocolOpenAIChat, "/chat/completions", `{"choices":[{"finish_reason":"stop","message":{"content":"audit text"}}]}`}, {ProtocolOpenAIResponses, "/responses", `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"audit text"}]}]}`}, {ProtocolAnthropic, "/v1/messages", `{"stop_reason":"end_turn","content":[{"type":"text","text":"audit text"}]}`}} {
		t.Run(string(tc.proto), func(t *testing.T) {
			calls := 0
			status := 200
			body := tc.reply
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var b struct {
					Model, System, Input, Instructions string
					Messages                           []struct{ Role, Content string }
					Tools                              json.RawMessage
				}
				if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
					t.Error(err)
				}
				if r.URL.Path != tc.path || b.Model != "upstream-model" || len(b.Tools) > 0 {
					t.Errorf("invalid request to %s", r.URL.Path)
				}
				switch tc.proto {
				case ProtocolOpenAIChat:
					if len(b.Messages) != 2 || b.Messages[0].Role != "system" || b.Messages[0].Content != "policy" || b.Messages[1].Content != "正文" {
						t.Error(b)
					}
				case ProtocolOpenAIResponses:
					if b.Instructions != "policy" || b.Input != "正文" {
						t.Error(b)
					}
				case ProtocolAnthropic:
					if len(b.Messages) != 1 || b.System != "policy" || b.Messages[0].Content != "正文" {
						t.Error(b)
					}
				}
				w.WriteHeader(status)
				fmt.Fprint(w, body)
			}))
			defer server.Close()
			repo := &auditRepo{item: Model{ID: "selected", ModelID: "upstream-model", Kind: KindText, Enabled: true, OwnershipType: "system", Protocol: tc.proto, BaseURL: server.URL, APIKey: "test-key"}}
			s := NewService(repo)
			call := func() (string, error) { return s.AuditText(t.Context(), "selected", "policy", "正文") }
			if got, err := call(); err != nil || got != "audit text" {
				t.Fatal(got, err)
			}
			body = "private upstream error"
			for _, pair := range [][2]int{{200, 502}, {403, 502}, {504, 504}} {
				status = pair[0]
				_, err := call()
				var e *web.Error
				if !errors.As(err, &e) || e.Status != pair[1] || e.Message != "" {
					t.Fatal(err)
				}
			}
			repo.item.Enabled = false
			_, _ = call()
			repo.item.Enabled = true
			repo.item.OwnershipType = "user"
			_, _ = call()
			repo.item.OwnershipType = "system"
			repo.item.Kind = KindImage
			_, _ = call()
			if calls != 4 {
				t.Fatal(calls)
			}
		})
	}
}
func TestAuditRejectsRefusedAndPartial(t *testing.T) {
	for _, tc := range []struct {
		p Protocol
		b string
	}{{ProtocolOpenAIChat, `{"choices":[{"message":{"refusal":"refused"}}]}`}, {ProtocolOpenAIChat, `{"choices":[{"finish_reason":"length"}]}`}, {ProtocolOpenAIResponses, `{"status":"incomplete"}`}, {ProtocolOpenAIResponses, `{"output":[{"content":[{"type":"refusal"}]}]}`}, {ProtocolAnthropic, `{"stop_reason":"refusal"}`}} {
		if completedAuditResponse(tc.p, []byte(tc.b)) {
			t.Error(tc)
		}
	}
}
