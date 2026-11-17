// [INPUT]: 依赖真实 HTTP 替身、新版文档操作契约和客户端单篇/批量入口。
// [OUTPUT]: 验证固定入口转成 ids/expected_revisions，单篇失败不冒充成功，缺失或串库回执被拒绝。
// [POS]: REST 契约变化的回归；每次只发送一次写入，不为成功回执补读文档。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestKnowledgeNativeOperationRequests(t *testing.T) {
	kb, doc, other, actor := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, tc := range []struct {
		action, suffix string
		params, want   map[string]any
	}{
		{"documents/delete", "/kb/" + kb + "/documents/delete", map[string]any{"documentId": doc, "expectedRevision": float64(7)}, map[string]any{"ids": []any{doc}, "expected_revisions": map[string]any{doc: float64(7)}}},
		{"documents/move", "/kb/" + kb + "/documents/move", map[string]any{"documentId": doc, "input": map[string]any{"parent_id": nil, "prev_id": other, "expected_revision": float64(7)}}, map[string]any{"ids": []any{doc}, "parent_id": nil, "prev_id": other, "expected_revisions": map[string]any{doc: float64(7)}}},
		{"documents/restudy", "/kb/documents/restudy", map[string]any{"documentId": doc}, map[string]any{"kb_id": kb, "ids": []any{doc}}},
		{"documents/batch", "/kb/" + kb + "/documents/move", map[string]any{"input": map[string]any{"action": "move", "ids": []any{doc, other}, "parent_id": nil, "expected_revisions": map[string]any{doc: float64(7), other: float64(3)}}}, map[string]any{"ids": []any{doc, other}, "parent_id": nil, "expected_revisions": map[string]any{doc: float64(7), other: float64(3)}}},
	} {
		t.Run(tc.action+tc.suffix, func(t *testing.T) {
			var writes, reads atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					reads.Add(1)
					if r.URL.Path != "/api/v1/kb/"+kb {
						t.Error("unexpected document read", r.URL.Path)
					}
					w.Header().Set("ETag", "\"99\"")
					_ = json.NewEncoder(w).Encode(map[string]any{"id": kb, "revision": 99, "permissions": map[string]any{"can_read": true, "can_write_content": true}})
					return
				}
				writes.Add(1)
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !reflect.DeepEqual(body, tc.want) || r.Method != http.MethodPost || r.URL.Path != "/api/v1"+tc.suffix || r.Header.Get("If-Match") != "" {
					t.Error("native request mismatch", r.Method, r.URL.Path, body, err)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"succeeded": tc.want["ids"], "failed": []any{}})
			}))
			defer upstream.Close()
			api := New(upstream.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			client := NewResourceClient(api, actor)
			tc.params["id"] = kb
			before, _ := json.Marshal(tc.params)
			result, err := client.Knowledge(t.Context(), tc.action, tc.params)
			if err != nil || !reflect.DeepEqual(result.(map[string]any)["succeeded"], tc.want["ids"]) {
				t.Fatal("native receipt was rewritten", result, err)
			}
			after, _ := json.Marshal(tc.params)
			if string(before) != string(after) || writes.Load() != 1 || reads.Load() != 1 {
				t.Fatal("input changed, write replayed or unnecessary document read", writes.Load(), reads.Load())
			}
		})
	}
}

func TestKnowledgeSingleOperationRejectsFailedOrInvalidReceipt(t *testing.T) {
	kb, doc, other := uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, tc := range []struct {
		name, reason string
		result       map[string]any
	}{
		{"failed", "不能移动到自身或子节点下", map[string]any{"succeeded": []any{}, "failed": []any{map[string]any{"id": doc, "reason": "不能移动到自身或子节点下"}}}},
		{"missing", "invalid_knowledge_response", map[string]any{"succeeded": []any{}, "failed": []any{}}},
		{"foreign", "invalid_knowledge_response", map[string]any{"succeeded": []any{other}, "failed": []any{}}},
		{"duplicate", "invalid_knowledge_response", map[string]any{"succeeded": []any{doc}, "failed": []any{map[string]any{"id": doc, "reason": "failed"}}}},
		{"null", "invalid_knowledge_response", map[string]any{"succeeded": nil, "failed": []any{}}},
		{"bad-failure", "invalid_knowledge_response", map[string]any{"succeeded": []any{}, "failed": []any{map[string]any{"id": doc}}}},
		{"old-document-shape", "invalid_knowledge_response", map[string]any{"id": doc, "kb_id": kb}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var writes atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					w.Header().Set("ETag", "\"1\"")
					_ = json.NewEncoder(w).Encode(map[string]any{"id": kb, "revision": 1, "permissions": map[string]any{"can_read": true, "can_write_content": true}})
					return
				}
				writes.Add(1)
				_ = json.NewEncoder(w).Encode(tc.result)
			}))
			defer upstream.Close()
			api := New(upstream.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			client := NewResourceClient(api, "actor")
			for _, operation := range []string{"move", "delete", "restudy"} {
				result, err := client.Knowledge(t.Context(), "documents/"+operation, map[string]any{"id": kb, "documentId": doc, "input": map[string]any{"parent_id": nil}})
				if err == nil || !strings.Contains(err.Error(), tc.reason) || result != nil {
					t.Fatal("failed receipt treated as success", operation, result, err)
				}
			}
			if writes.Load() != 3 {
				t.Fatal("failed operation replayed", writes.Load())
			}
		})
	}
}
