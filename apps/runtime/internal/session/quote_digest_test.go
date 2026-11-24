package session

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"os"
	"path/filepath"
	"testing"
)

func TestQuoteFingerprintsAreFromFirstWriteNotMetadata(t *testing.T) {
	cwd := t.TempDir()
	file := filepath.Join(cwd, "a.png")
	if err := os.WriteFile(file, []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	original := "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
	s, err := stageAttachments(cwd, []AttachmentSource{{Name: "a.png", Path: file}})
	if err != nil {
		t.Fatal(err)
	}
	defer s.discard()
	rel := s.references[0].Path
	match := originalDigestPath.FindStringSubmatch(rel)
	if len(match) != 2 || match[1] != original {
		t.Fatal(rel)
	}
	uri := store.FileURL(file)
	snap := sentFileSnapshot(cwd, []store.Part{{Type: "file", URI: uri}})
	if snap == nil || snap.SentFileSHA256[uri] != original {
		t.Fatal(snap)
	}
	path := filepath.Join(cwd, filepath.FromSlash(rel))
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, []byte("xyz"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	current, err := quoteDigest(context.Background(), cwd, rel)
	if err != nil || current == original {
		t.Fatal(current, err)
	}
}
