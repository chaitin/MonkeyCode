// [INPUT]: 依赖工作区文件、复制预算与可取消读取。
// [OUTPUT]: 验证摘要、文件大小、类型、符号链接和预算释放。
// [POS]: 执行端文件复用边界回归；授权范围另由 app 测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
)

func TestReferencedSourceDigestBoundsAndCancellation(t *testing.T) {
	s, target, opts := fixture(t)
	base := opts.Workspace("session")
	data := []byte("old file bytes")
	if err := os.WriteFile(filepath.Join(base, "file.txt"), data, 0600); err != nil {
		t.Fatal(err)
	}
	ref := device.FileRef{Identity: target, SessionID: "session", Path: "file.txt"}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	release, err := s.BeginCopy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	source, err := s.OpenReference(ctx, ref)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	sum := sha256.Sum256(data)
	if source.Size != int64(len(data)) || source.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("metadata: %+v", source)
	}
	got, err := io.ReadAll(source)
	if err != nil || string(got) != string(data) {
		t.Fatalf("reader not rewound: %q %v", got, err)
	}
	cancel()
	if _, err := source.Read(make([]byte, 1)); !errors.Is(err, context.Canceled) {
		t.Fatalf("read after cancellation: %v", err)
	}
	if err := os.Mkdir(filepath.Join(base, "directory"), 0700); err != nil {
		t.Fatal(err)
	}
	ref.Path = "directory"
	if _, err := s.OpenReference(context.Background(), ref); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("directory accepted: %v", err)
	}
	large, err := os.Create(filepath.Join(base, "large.bin"))
	if err != nil {
		t.Fatal(err)
	}
	if err := large.Truncate(MaxFileBytes + 1); err != nil {
		t.Fatal(err)
	}
	_ = large.Close()
	ref.Path = "large.bin"
	if _, err := s.OpenReference(context.Background(), ref); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("oversize accepted: %v", err)
	}
	ref.Path = "missing"
	if _, err := s.OpenReference(context.Background(), ref); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing file: %v", err)
	}
	t.Run("symlink", func(t *testing.T) {
		if err := os.Symlink(filepath.Join(base, "file.txt"), filepath.Join(base, "link.txt")); err != nil {
			t.Skip(err)
		}
		ref.Path = "link.txt"
		if _, err := s.OpenReference(context.Background(), ref); !errors.Is(err, ErrNotFound) {
			t.Fatalf("symlink accepted: %v", err)
		}
	})
}

func TestMessageCopySharesTheUploadStreamBudget(t *testing.T) {
	s, _, _ := fixture(t)
	var release []func()
	for i := 0; i < 8; i++ {
		leave, err := s.BeginCopy(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		release = append(release, leave)
	}
	if _, err := s.BeginCopy(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("unbounded copy: %v", err)
	}
	for _, leave := range release {
		leave()
	}
	leave, err := s.BeginCopy(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	leave()
}
