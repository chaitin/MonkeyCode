// [INPUT]: 真实 ACP 队列、隔离引擎及本机 PNG 附件。
// [OUTPUT]: 验证仅批注发送、固定图片复制、排队编辑和插话共享文字投影。
// [POS]: 浏览器批注端到端数据回归，不访问用户工作区。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrowserAnnotationPromptAndSteerKeepFixedImage(t *testing.T) {
	a, _, gate, id, _, _ := queueOperationFixture(t)
	wire := newRemoteTestTransport()
	conn := a.Connect(context.Background(), wire, true)
	t.Cleanup(conn.Close)
	path := filepath.Join(t.TempDir(), "marked.png")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(file, image.NewRGBA(image.Rect(0, 0, 100, 80))); err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	annotation := map[string]any{"version": 1, "id": "capture-1", "url": "file:///page.html", "title": "示例", "capturedAt": 1000, "width": 100, "height": 80, "baseUri": "file:///private/base.png", "items": []any{map[string]any{"id": "note-1", "number": 3, "text": "按钮改成深蓝", "rect": map[string]any{"x": .1, "y": .2, "width": .3, "height": .2}}}}
	attachment := map[string]any{"name": "网页批注.png", "uri": store.FileURL(path), "browserAnnotation": annotation}
	send := func(input map[string]any) {
		t.Helper()
		delete(input, "_meta")
		sendQueueRequest(t, wire, input)
		if reply := operationReply(t, wire); reply.Error != nil {
			t.Fatalf("RPC failed: %+v data=%+v input=%+v", reply.Error, reply.Error.Data, input)
		}
	}
	first := queueInput(id, "add", uuid.NewString(), uuid.NewString())
	first["text"], first["attachments"], first["sendIfIdle"] = "", []any{attachment}, true
	send(first)
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".messages")
		return err == nil && strings.Contains(string(data), "3. 按钮改成深蓝")
	})
	checkWire := func(suffix string) {
		data, err := os.ReadFile(gate + suffix)
		if err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{"baseUri", "private/base", "\"rect\"", "file:///page.html"} {
			if strings.Contains(string(data), secret) {
				t.Fatalf("leaked %s: %s", secret, data)
			}
		}
	}
	checkWire(".messages")
	waitQueueCondition(t, func() bool {
		page, err := a.store.Page(id, store.PageOptions{})
		if err != nil {
			return false
		}
		for _, m := range page.Messages {
			for _, p := range m.Parts {
				if p.BrowserAnnotation != nil {
					return true
				}
			}
		}
		return false
	})
	secondID := uuid.NewString()
	second := queueInput(id, "add", secondID, uuid.NewString())
	second["text"], second["attachments"] = "排队补充", []any{attachment}
	send(second)
	editID := uuid.NewString()
	begin := queueInput(id, "beginEdit", secondID, uuid.NewString())
	begin["editId"] = editID
	send(begin)
	update := queueInput(id, "update", secondID, uuid.NewString())
	update["text"], update["editId"] = "编辑后的补充", editID
	send(update)
	queue, err := a.store.Queue(id)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, m := range queue.Messages {
		if m.ID == secondID {
			found = true
			if len(m.Attachments) != 1 || m.Attachments[0].BrowserAnnotation == nil {
				t.Fatalf("queue metadata lost: %+v", m)
			}
		}
	}
	if !found {
		t.Fatal("queued annotation missing")
	}
	send(queueInput(id, "sendNow", secondID, uuid.NewString()))
	waitQueueCondition(t, func() bool {
		data, err := os.ReadFile(gate + ".steers")
		return err == nil && strings.Contains(string(data), "3. 按钮改成深蓝") && strings.Contains(string(data), "编辑后的补充")
	})
	checkWire(".steers")
	raw, _ := json.Marshal(annotation)
	if _, err := store.ParseBrowserAnnotation(raw); err != nil {
		t.Fatal(err)
	}
}
