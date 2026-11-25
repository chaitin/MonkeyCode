package schedule

import (
	"bytes"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestDetailLoadsLaterImagesFromSavedPlan(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, "detail")
	mustOK(t, err)
	defer s.Close()
	var data bytes.Buffer
	mustOK(t, png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 20, 10))))
	path := filepath.Join(dir, "sample.png")
	mustOK(t, os.WriteFile(path, data.Bytes(), 0600))
	spec := testSpec()
	for _, name := range []string{"first.png", "second.png", "third.png"} {
		spec.Attachments = append(spec.Attachments, Attachment{Name: name, URI: store.FileURL(path)})
	}
	id := uuid.NewString()
	mustOK(t, s.Save(id, 0, spec, false, time.Now()))
	mustOK(t, os.Remove(path))
	p, err := s.Plan(id)
	mustOK(t, err)
	previews, err := s.DetailImagePreviews(id)
	mustOK(t, err)
	if len(previews) != 2 || previews[p.Attachments[1].URI] == "" || previews[p.Attachments[2].URI] == "" {
		t.Fatal("missing saved thumbnails")
	}
}
