package kb

import (
	"strings"
	"testing"
)

func TestLegacyOfficeUploadRejected(t *testing.T) {
	ole := []byte{0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1}
	for _, ext := range []string{"xls", "ppt", "doc", "XLS", "PPT", "DOC"} {
		for _, data := range [][]byte{ole, []byte("PK\x03\x04")} {
			_, _, err := importType("document."+ext, data)
			if err == nil || !strings.Contains(err.Error(), "客户端转换") {
				t.Fatalf("%s: expected conversion guidance, got %v", ext, err)
			}
		}
	}
	for _, ext := range []string{"xlsx", "pptx", "docx"} {
		if _, _, err := importType("renamed."+ext, ole); err == nil {
			t.Fatalf("accepted renamed OLE file as %s", ext)
		}
		// This checks the existing signature contract, not full Office parsing.
		if kind, _, err := importType("document."+strings.ToUpper(ext), []byte("PK\x03\x04")); err != nil || kind != ext {
			t.Fatalf("%s: %s %v", ext, kind, err)
		}
	}
}
