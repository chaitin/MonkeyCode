package app

import (
	"errors"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func TestQueueAcceptsAllCanvasNodeReferenceTypes(t *testing.T) {
	for _, nodeType := range []string{"image", "html", "video", "audio", "text", "media-project"} {
		t.Run(nodeType, func(t *testing.T) {
			request, err := parseQueueRequest(params{
				"sessionId": "session-1", "action": "add", "id": "message-1", "text": "生成故事方案",
				"canvasNodes": []any{map[string]any{"id": "node-1", "title": " 文本容器 ", "nodeType": nodeType}},
			})
			if err != nil {
				t.Fatal(err)
			}
			if !request.HasCanvasNodes || len(request.CanvasNodes) != 1 || request.CanvasNodes[0].NodeType != nodeType || request.CanvasNodes[0].Title != "文本容器" {
				t.Fatalf("canvas reference not preserved: %#v", request.CanvasNodes)
			}
		})
	}
}

func TestQueueCanvasReferencesStillRejectInvalidMetadata(t *testing.T) {
	valid := func() map[string]any { return map[string]any{"id": "node-1", "title": "白板", "nodeType": "text"} }
	cases := map[string]any{
		"unknown type": []any{map[string]any{"id": "node-1", "title": "白板", "nodeType": "script"}},
		"missing ID":   []any{map[string]any{"title": "白板", "nodeType": "text"}},
		"blank title":  []any{map[string]any{"id": "node-1", "title": "  ", "nodeType": "text"}},
		"long title":   []any{map[string]any{"id": "node-1", "title": strings.Repeat("字", 257), "nodeType": "text"}},
		"duplicate ID": []any{valid(), valid()},
		"not an array": valid(),
	}
	tooMany := make([]any, 33)
	for i := range tooMany {
		tooMany[i] = valid()
	}
	cases["too many"] = tooMany
	for name, nodes := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := parseQueueRequest(params{"sessionId": "session-1", "action": "add", "id": "message-1", "text": "生成故事方案", "canvasNodes": nodes})
			var rpcErr *jsonrpc.Error
			if !errors.As(err, &rpcErr) || rpcErr.Code != jsonrpc.CodeInvalidParams {
				t.Fatalf("expected invalid params, got %v", err)
			}
			data, ok := rpcErr.Data.(map[string]any)
			if !ok || data["reason"] != "invalid_canvas_nodes" {
				t.Fatalf("expected invalid_canvas_nodes, got %#v", rpcErr.Data)
			}
		})
	}
}
