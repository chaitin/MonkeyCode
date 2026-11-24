package schedule

import (
	"context"
	"database/sql"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestScheduledAttachmentSnapshot(t *testing.T) {
	dir := t.TempDir()
	s, e := Open(dir, "user")
	mustOK(t, e)
	defer func() { s.Close() }()
	now := time.Date(2026, 11, 24, 8, 59, 0, 0, time.UTC)
	id := uuid.NewString()
	spec := testSpec()
	source := filepath.Join(t.TempDir(), "截图 #1.png")
	original := []byte{137, 80, 78, 71, 13, 10, 26, 10}
	mustOK(t, os.WriteFile(source, original, 0600))
	spec.Prompt = ""
	spec.Attachments = []Attachment{{Name: "截图 #1.png", URI: store.FileURL(source)}}
	mustOK(t, s.Save(id, 0, spec, true, now))
	mustOK(t, os.Remove(source))
	mustOK(t, s.Close())
	s, e = Open(dir, "user")
	mustOK(t, e)
	plan, e := s.Plan(id)
	mustOK(t, e)
	ref := plan.Attachments[0]
	if !strings.HasPrefix(ref.URI, attachmentPrefix) {
		t.Fatal("持久计划保留了源文件路径")
	}
	mustOK(t, s.Save(id, 1, plan.Spec, true, now))
	if e = s.Save(uuid.NewString(), 0, plan.Spec, true, now); !errors.Is(e, ErrAttachment) {
		t.Fatal("不应跨计划复用", e)
	}
	due := now.Add(time.Minute)
	mustOK(t, s.Register(due))
	run, e := s.Claim(context.Background(), due)
	mustOK(t, e)
	mustOK(t, s.Remove(id, 2))
	got, _, e := s.AttachmentContent(run.Plan, run.Spec.Attachments[0])
	mustOK(t, e)
	if string(got) != string(original) {
		t.Fatal("已领取的定时轮次丢失原图")
	}
	mustOK(t, s.Finish(run.ID, "completed", ""))
	_, _, e = s.AttachmentContent(id, ref)
	if !errors.Is(e, sql.ErrNoRows) {
		t.Fatal("无人使用的附件未释放", e)
	}
}
