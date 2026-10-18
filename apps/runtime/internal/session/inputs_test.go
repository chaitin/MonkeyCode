// [INPUT]: 依赖附件复制、流式摘要与消息引用格式。
// [OUTPUT]: 验证文件命名、URI、上传流完整性及整批失败回收。
// [POS]: 消息附件复制与投影格式回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestUploadedAttachmentStreamIsRecheckedWhileCopying(t *testing.T) {
	workspace := t.TempDir()
	data := []byte("verified remote attachment")
	sum := sha256.Sum256(data)
	source := AttachmentSource{Name: "remote.png", Reader: bytes.NewReader(data), Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	staged, err := stageAttachments(workspace, []AttachmentSource{source})
	if err != nil {
		t.Fatal(err)
	}
	if len(staged.references) != 1 || !staged.references[0].IsImage {
		t.Fatalf("references: %+v", staged.references)
	}
	got, err := os.ReadFile(filepath.Join(workspace, filepath.FromSlash(staged.references[0].Path)))
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("copy: %q %v", got, err)
	}
	staged.discard()
	source.Reader = bytes.NewReader([]byte("tampered"))
	if _, err := stageAttachments(workspace, []AttachmentSource{source}); err == nil {
		t.Fatal("corrupt stream entered the queue")
	}
	entries, err := os.ReadDir(filepath.Join(workspace, ".monkeyai", "uploads"))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.IsDir() {
			t.Fatalf("failed batch retained: %s", entry.Name())
		}
	}
}

// 附件编号是十进制，第 10 个、第 44 个不能变成 ':' 和 '\'
func TestStorageNameNumbersPastNine(t *testing.T) {
	cases := map[int]string{0: "1-a.png", 9: "10-a.png", 43: "44-a.png", 99: "100-a.png"}
	for index, want := range cases {
		if got := storageName("a.png", index); got != want {
			t.Fatalf("index %d: got %q, want %q", index, got, want)
		}
	}
	if got := storageName("my file (1).PNG", 0); got != "1-my_file_1_.PNG" {
		t.Fatalf("unsafe characters: %q", got)
	}
}

// 引擎看到的附件行与画布节点行要和 TS 内核逐字相同：名字里的空白转成 \u 转义，节点字段按 id、title、nodeType、attachmentPath 排
func TestAttachmentMessageMatchesTheDocumentedLineFormat(t *testing.T) {
	files := []store.QueuedAttachment{{Path: ".monkeyai/uploads/attachment-1/1-hero.png", Name: "Selected hero.png", IsImage: true, CanvasNodeID: "node-1"}}
	nodes := []store.CanvasNodeRef{{ID: "node-1", Title: "Selected hero.png", NodeType: "image"}, {ID: "node-2", Title: "Other", NodeType: "html"}}
	got := attachmentMessage("调整这张图", files, nodes)
	want := "调整这张图\n" +
		"[图片] .monkeyai/uploads/attachment-1/1-hero.png\t\"Selected\\u0020hero.png\"\n" +
		`[画布节点] {"id":"node-1","title":"Selected hero.png","nodeType":"image","attachmentPath":".monkeyai/uploads/attachment-1/1-hero.png"}` + "\n" +
		`[画布节点] {"id":"node-2","title":"Other","nodeType":"html"}`
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestFileURLToPathFollowsNodeSemantics(t *testing.T) {
	if _, err := fileURLToPath("https://example.invalid/a.png"); err == nil {
		t.Fatal("non-file URL accepted")
	}
	if runtime.GOOS == "windows" {
		path, err := fileURLToPath("file:///C:/Users/a.png")
		if err != nil || path != `C:\Users\a.png` {
			t.Fatalf("drive letter: %q %v", path, err)
		}
		path, err = fileURLToPath("file://server/share/a.png")
		if err != nil || path != `\\server\share\a.png` {
			t.Fatalf("UNC: %q %v", path, err)
		}
		return
	}
	path, err := fileURLToPath("file:///tmp/a%20b.png")
	if err != nil || path != "/tmp/a b.png" {
		t.Fatalf("decoded: %q %v", path, err)
	}
	if _, err := fileURLToPath("file://server/tmp/a.png"); err == nil || !strings.Contains(err.Error(), "host") {
		t.Fatalf("foreign host accepted: %v", err)
	}
	if _, err := fileURLToPath("file:///tmp/a%2Fb.png"); err == nil {
		t.Fatal("encoded slash accepted")
	}
}
