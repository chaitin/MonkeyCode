// [INPUT]: 依赖真实临时目录、上传服务和可控字节流。
// [OUTPUT]: 验证续传、崩溃恢复、配额、隔离、摘要和回收。
// [POS]: 上传持久化与文件边界回归，不依赖中转替身。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/google/uuid"
)

func fixture(t *testing.T) (*Service, device.Identity, Options) {
	t.Helper()
	workspace := t.TempDir()
	opts := Options{ProfileDir: t.TempDir(), Workspace: func(id string) string {
		if id == "session" || id == "other" {
			return workspace
		}
		return ""
	}}
	s, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s, device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}, opts
}

func request(data []byte) Request {
	sum := sha256.Sum256(data)
	return Request{UploadID: uuid.NewString(), SessionID: "session", Name: "图片 测试.png", Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
}

func finish(t *testing.T, s *Service, target device.Identity, data []byte) Snapshot {
	t.Helper()
	r := request(data)
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	if len(data) > 0 {
		if _, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader(data)); err != nil {
			t.Fatal(err)
		}
	}
	out, err := s.Complete(context.Background(), target, r.SessionID, r.UploadID)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestResumeFromDurableOffsetAndCompleteAcrossRestart(t *testing.T) {
	s, target, opts := fixture(t)
	data := []byte("first chunk / final chunk")
	r := request(data)
	created, err := s.Create(target, r)
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.Create(target, r)
	if err != nil || again.UploadID != created.UploadID || again.ExpiresAt != created.ExpiresAt {
		t.Fatalf("create retry: %+v %v", again, err)
	}
	changed := r
	changed.Name = "changed"
	if _, err := s.Create(target, changed); !errors.Is(err, ErrConflict) {
		t.Fatalf("conflict: %v", err)
	}
	first, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader(data[:7]))
	if err != nil || first.Offset != 7 {
		t.Fatalf("first chunk: %+v %v", first, err)
	}
	if got, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader(data)); !errors.Is(err, ErrOffset) || got.Offset != 7 {
		t.Fatalf("lost acknowledgement: %+v %v", got, err)
	}
	s.Close()
	// 模拟字节已写、偏移尚未提交时进程退出。
	path := filepath.Join(opts.ProfileDir, "runtime", "uploads", r.UploadID, "content.part")
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString("uncommitted tail")
	_ = f.Close()
	restarted, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	if got, err := restarted.Status(target, r.SessionID, r.UploadID); err != nil || got.Offset != 7 {
		t.Fatalf("restore: %+v %v", got, err)
	}
	if _, err := restarted.Write(context.Background(), target, r.SessionID, r.UploadID, 7, bytes.NewReader(data[7:])); err != nil {
		t.Fatal(err)
	}
	// 偏移已达文件末尾时不会再 PUT，完成入口也须忽略未确认尾部。
	extra, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = extra.WriteString("uncommitted tail after full offset")
	_ = extra.Close()
	completed, err := restarted.Complete(context.Background(), target, r.SessionID, r.UploadID)
	if err != nil || completed.State != "completed" || completed.FileRef == nil {
		t.Fatalf("complete: %+v %v", completed, err)
	}
	fBytes, err := os.ReadFile(filepath.Join(opts.Workspace(r.SessionID), filepath.FromSlash(completed.FileRef.Path)))
	if err != nil || !bytes.Equal(fBytes, data) {
		t.Fatalf("published content: %q %v", fBytes, err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temporary bytes retained: %v", err)
	}
	if _, err := restarted.Complete(context.Background(), target, r.SessionID, r.UploadID); err != nil {
		t.Fatalf("complete retry: %v", err)
	}
}

func TestScopeAndInvalidInputNeverPublish(t *testing.T) {
	s, target, _ := fixture(t)
	r := request([]byte("abc"))
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	wrong := target
	wrong.MachineID = uuid.NewString()
	for _, test := range []struct {
		target  device.Identity
		session string
	}{{wrong, r.SessionID}, {target, "other"}} {
		if _, err := s.Write(context.Background(), test.target, test.session, r.UploadID, 0, bytes.NewReader([]byte("abc"))); !errors.Is(err, ErrNotFound) {
			t.Fatalf("scope accepted: %v", err)
		}
	}
	if _, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader([]byte("abcd"))); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversize: %v", err)
	}
	if got, err := s.Status(target, r.SessionID, r.UploadID); err != nil || got.Offset != 0 {
		t.Fatalf("oversize advanced offset: %+v %v", got, err)
	}
	if _, err := s.Complete(context.Background(), target, r.SessionID, r.UploadID); !errors.Is(err, ErrIncomplete) {
		t.Fatalf("early complete: %v", err)
	}
	if _, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader([]byte("bad"))); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Complete(context.Background(), target, r.SessionID, r.UploadID); !errors.Is(err, ErrDigest) {
		t.Fatalf("digest: %v", err)
	}
	for _, name := range []string{"../secret", "C:\\secret", "a\nb", ".", ""} {
		bad := request(nil)
		bad.Name = name
		if _, err := s.Create(target, bad); !errors.Is(err, ErrInvalid) {
			t.Fatalf("name %q: %v", name, err)
		}
	}
}

func TestOffsetWriteFailureDoesNotAcknowledgeBytes(t *testing.T) {
	s, target, _ := fixture(t)
	r := request([]byte("hello"))
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	s.writeFile = func(string, []byte) error { return errors.New("disk unavailable") }
	if got, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader([]byte("hello"))); err == nil || got.Offset != 0 {
		t.Fatalf("false acknowledgement: %+v %v", got, err)
	}
	s.writeFile = durableWrite
	if _, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, bytes.NewReader([]byte("hello"))); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Complete(context.Background(), target, r.SessionID, r.UploadID); err != nil {
		t.Fatal(err)
	}
}

func TestFailedCleanupKeepsReservationWithoutBlockingOtherSlots(t *testing.T) {
	s, target, _ := fixture(t)
	old := request([]byte("old"))
	created, err := s.Create(target, old)
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return created.ExpiresAt.Add(time.Second) }
	s.writeFile = func(path string, data []byte) error {
		if strings.Contains(path, old.UploadID) {
			return os.ErrPermission
		}
		return durableWrite(path, data)
	}
	if _, err := s.Create(target, request([]byte("new"))); err != nil {
		t.Fatalf("failed cleanup blocked unrelated creation: %v", err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.slots) != 2 || s.slots[old.UploadID].reserved != 2*old.Size {
		t.Fatal("failed cleanup released disk reservation")
	}
}

func TestQuotaAndChunkBounds(t *testing.T) {
	s, target, _ := fixture(t)
	for i := 0; i < 4; i++ {
		r := request(nil)
		r.Size = MaxFileBytes
		if _, err := s.Create(target, r); err != nil {
			t.Fatal(err)
		}
	}
	r := request([]byte("x"))
	if _, err := s.Create(target, r); !errors.Is(err, ErrQuota) {
		t.Fatalf("reservation limit: %v", err)
	}
	s2, target2, _ := fixture(t)
	r = request(make([]byte, MaxChunkBytes+1))
	if _, err := s2.Create(target2, r); err != nil {
		t.Fatal(err)
	}
	if _, err := s2.Write(context.Background(), target2, r.SessionID, r.UploadID, 0, bytes.NewReader(make([]byte, MaxChunkBytes+1))); !errors.Is(err, ErrInvalid) {
		t.Fatalf("chunk limit: %v", err)
	}
}

func TestSlowSlotDoesNotBlockOtherUploads(t *testing.T) {
	s, target, _ := fixture(t)
	r := request([]byte("x"))
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	done := make(chan error, 1)
	started := make(chan struct{})
	go func() {
		_, err := s.Write(context.Background(), target, r.SessionID, r.UploadID, 0, &notifyingReader{Reader: reader, started: started})
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("slow upload never entered its byte read")
	}
	other := make(chan error, 1)
	go func() { _, err := s.Create(target, request(nil)); other <- err }()
	select {
	case err := <-other:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("slow stream held global lock")
	}
	_, _ = writer.Write([]byte("x"))
	_ = writer.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("upload did not settle")
	}
}

type notifyingReader struct {
	io.Reader
	started chan struct{}
	once    sync.Once
}

func (r *notifyingReader) Read(p []byte) (int, error) {
	r.once.Do(func() { close(r.started) })
	return r.Reader.Read(p)
}

func TestSlotExpiryCannotDeleteAConsumerCopy(t *testing.T) {
	s, target, opts := fixture(t)
	completed := finish(t, s, target, []byte("history attachment"))
	reader, _, err := s.OpenSource(context.Background(), target, completed.SessionID, completed.UploadID)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(opts.Workspace(completed.SessionID), "message-copy")
	if err := os.WriteFile(destination, data, 0600); err != nil {
		t.Fatal(err)
	}
	_ = reader.Close()
	s.now = func() time.Time { return completed.ExpiresAt.Add(time.Second) }
	if err := s.Cleanup(); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(destination); err != nil || !bytes.Equal(got, data) {
		t.Fatalf("consumer copy deleted: %q %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(opts.Workspace(completed.SessionID), filepath.FromSlash(completed.FileRef.Path))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("slot not reclaimed: %v", err)
	}
}

func TestPublishRejectsSymlinkOutsideWorkspace(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation requires privileges")
	}
	s, target, opts := fixture(t)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(opts.Workspace("session"), ".monkeyai")); err != nil {
		t.Fatal(err)
	}
	r := request(nil)
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Complete(context.Background(), target, r.SessionID, r.UploadID); err == nil {
		t.Fatal("workspace escape accepted")
	}
	entries, err := os.ReadDir(outside)
	if err != nil || len(entries) != 0 {
		t.Fatalf("outside modified: %v %v", entries, err)
	}
}

func TestDesignPurposesPreserveAttachmentLimitsAndReserveCopyPeak(t *testing.T) {
	s, target, opts := fixture(t)
	r := request(nil)
	r.Size = MaxDesignExportBytes
	r.Purpose = "design-export"
	if _, err := s.Create(target, r); err != nil {
		t.Fatal(err)
	}
	another := r
	another.UploadID = uuid.NewString()
	another.Size = 1
	if _, err := s.Create(target, another); !errors.Is(err, ErrQuota) {
		t.Fatalf("design quota: %v", err)
	}
	ordinary := request([]byte("chat"))
	if _, err := s.Create(target, ordinary); err != nil {
		t.Fatal("export consumed chat quota", err)
	}
	ordinary.UploadID = uuid.NewString()
	ordinary.Size = MaxFileBytes + 1
	if _, err := s.Create(target, ordinary); !errors.Is(err, ErrInvalid) {
		t.Fatalf("attachment limit: %v", err)
	}
	r.UploadID = uuid.NewString()
	r.Purpose = "design-import"
	r.Size = MaxDesignImportBytes + 1
	if _, err := s.Create(target, r); !errors.Is(err, ErrInvalid) {
		t.Fatalf("import limit: %v", err)
	}
	reopened, err := New(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err := reopened.Create(target, another); !errors.Is(err, ErrQuota) {
		t.Fatalf("restart lost design reservation: %v", err)
	}
}
