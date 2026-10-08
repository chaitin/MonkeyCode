package session

import (
	"runtime"
	"strings"
	"testing"
)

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
