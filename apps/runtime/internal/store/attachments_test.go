package store

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestSplitAttachmentMessageAllCanvasNodeTypes(t *testing.T) {
	var lines []string
	var nodes []canvasNode
	for i, nodeType := range []string{"image", "html", "video", "audio", "text", "media-project"} {
		node := canvasNode{ID: fmt.Sprintf("node-%d", i), Title: "分镜 03 · 生长与压苗", NodeType: nodeType}
		nodes = append(nodes, node)
		encoded, err := json.Marshal(map[string]string{"id": node.ID, "title": node.Title, "nodeType": node.NodeType})
		if err != nil {
			t.Fatal(err)
		}
		line := "[画布节点] " + string(encoded)
		lines = append(lines, line)
		t.Run(nodeType, func(t *testing.T) {
			got := splitAttachmentMessage("继续\n"+line, t.TempDir())
			if got.Text != "继续" || !reflect.DeepEqual(got.CanvasNodes, []canvasNode{node}) {
				t.Fatalf("unexpected split: %#v", got)
			}
		})
	}
	message := "继续\n[图片] .monkeyai/uploads/attachment-1/1-hero.png\t\"hero.png\"\n" + strings.Join(lines, "\n") + "\n" + `[画布节点] {"id":"attached","title":"参考图","nodeType":"image","attachmentPath":".monkeyai/uploads/attachment-1/1-hero.png"}`
	nodes = append(nodes, canvasNode{ID: "attached", Title: "参考图", NodeType: "image"})
	got := splitAttachmentMessage(message, t.TempDir())
	if got.Text != "继续" || !reflect.DeepEqual(got.CanvasNodes, nodes) || len(got.Files) != 1 || got.Files[0].CanvasNodeID != "attached" {
		t.Fatalf("mixed selection lost node or attachment metadata: %#v", got)
	}
	if text := PromptText(message, t.TempDir()); text != "继续" {
		t.Fatalf("node metadata leaked into prompt text: %q", text)
	}
}

func TestSplitAttachmentMessagePreservesInvalidCanvasReferences(t *testing.T) {
	for _, line := range []string{
		`[画布节点] {"id":"node","title":"未知","nodeType":"unknown"}`,
		`[画布节点] {"id":"","title":"白板","nodeType":"text"}`,
		`[画布节点] {"id":"node","title":"","nodeType":"text"}`,
		`[画布节点] {not json}`,
	} {
		message := "继续\n" + line
		got := splitAttachmentMessage(message, t.TempDir())
		if got.Text != message || len(got.CanvasNodes) != 0 {
			t.Fatalf("invalid reference was consumed: %#v", got)
		}
	}
}

func TestCanvasReferencesProjectAndRecoverAsChips(t *testing.T) {
	f := newHistoryFixture(t)
	message := "继续\n" + `[画布节点] {"id":"text-1","title":"分镜 03 · 生长与压苗","nodeType":"text"}` + "\n" + `[画布节点] {"id":"project-1","title":"成片工程","nodeType":"media-project"}`
	f.start(message)
	f.finish()
	want := []Part{
		{Type: "canvas_node", ID: "text-1", Title: "分镜 03 · 生长与压苗", NodeType: "text"},
		{Type: "canvas_node", ID: "project-1", Title: "成片工程", NodeType: "media-project"},
		textPart("text", "继续"),
	}
	assertParts := func(s *Store) {
		t.Helper()
		page := f.page(s, PageOptions{})
		if len(page.Messages) == 0 || !reflect.DeepEqual(page.Messages[0].Parts, want) {
			t.Fatalf("expected canvas chips and clean body, got %#v", page.Messages)
		}
	}
	assertParts(f.store)
	f.store.FlushAll()
	// 模拟旧版检查点及其错误展示数据，必须从原始事件重建。
	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = SchemaVersion - 1
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	f.write("replay.jsonl", []byte("old projection must not be read\n"))
	assertParts(f.open())
}
