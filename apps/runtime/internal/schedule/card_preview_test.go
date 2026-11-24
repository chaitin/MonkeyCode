package schedule

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestCalendarKeepsFirstAttachmentPreviewAfterEdit(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, "preview")
	mustOK(t, err)
	defer s.Close()
	var pngData bytes.Buffer
	mustOK(t, png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 400, 100))))
	attach := func(name string, data []byte) Attachment {
		path := filepath.Join(dir, name)
		mustOK(t, os.WriteFile(path, data, 0600))
		return Attachment{Name: name, URI: store.FileURL(path)}
	}
	spec := testSpec()
	spec.Prompt = "最初的任务正文"
	spec.Attachments = []Attachment{attach("走势.png", pngData.Bytes()), attach("观察.txt", []byte("开盘观察\n成交量"))}
	id, now := uuid.NewString(), time.Now()
	mustOK(t, s.Save(id, 0, spec, false, now))
	plan, err := s.Plan(id)
	mustOK(t, err)
	first, second := plan.Attachments[0], plan.Attachments[1]
	if first.Preview == nil || second.Preview != nil {
		t.Fatal("expected only the first attachment to have a preview")
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(first.Preview.Image, "data:image/jpeg;base64,"))
	mustOK(t, err)
	thumb, err := jpeg.DecodeConfig(bytes.NewReader(data))
	mustOK(t, err)
	if thumb.Width != 112 || thumb.Height != 28 {
		t.Fatal(thumb)
	}
	mustOK(t, s.Manual(id, uuid.NewString(), now))
	plan.Prompt = "修改后的正文"
	plan.Attachments = []Attachment{second, first}
	mustOK(t, s.Save(id, plan.Revision, plan.Spec, false, now))
	updated, err := s.Plan(id)
	mustOK(t, err)
	if p := updated.Attachments[0].Preview; p == nil || p.Text != "开盘观察 成交量" || updated.Attachments[1].Preview != nil {
		t.Fatal(updated.Attachments)
	}
	events, err := s.Calendar(now.UnixMilli(), now.UnixMilli()+1, now)
	mustOK(t, err)
	if len(events) != 1 || events[0].Prompt != spec.Prompt || events[0].Attachment == nil || events[0].Attachment.Preview == nil || events[0].Attachment.Preview.Image != first.Preview.Image {
		t.Fatal("historical card borrowed the edited plan")
	}
}
