package workspace

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStatReturnsFingerprint(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "a.txt")
	if err := os.WriteFile(target, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(root, root, "a.txt")
	if err != nil {
		t.Fatal(err)
	}
	if !info.Exists || info.Size != 5 || info.MtimeMs <= 0 {
		t.Fatalf("unexpected stat: %+v", info)
	}
}

func TestStatMissing(t *testing.T) {
	root := t.TempDir()
	info, err := Stat(root, root, "nope.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected missing, got %+v", info)
	}
}
