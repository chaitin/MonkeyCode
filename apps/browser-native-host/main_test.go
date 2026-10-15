// [INPUT]: 依赖帧编解码与扩展来源校验函数。
// [OUTPUT]: 验证 Unicode、部分写入、非法帧和来源匹配。
// [POS]: 本机桥接的协议边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"strings"
	"testing"
)

type shortWriter struct{ bytes.Buffer }

func (w *shortWriter) Write(p []byte) (int, error) {
	if len(p) > 2 {
		p = p[:2]
	}
	return w.Buffer.Write(p)
}

func TestFramesPreserveUTF8AndPartialWrites(t *testing.T) {
	w := &shortWriter{}
	message := []byte(`{"text":"中文😀"}`)
	if err := writeFrame(w, message); err != nil {
		t.Fatal(err)
	}
	got, err := readFrame(bytes.NewReader(w.Bytes()))
	if err != nil || !bytes.Equal(got, message) {
		t.Fatalf("got %s, error %v", got, err)
	}
}

func TestRejectOversizeTruncatedAndInvalidFrames(t *testing.T) {
	var header [4]byte
	binary.NativeEndian.PutUint32(header[:], maxFrame+1)
	if _, err := readFrame(bytes.NewReader(header[:])); err == nil {
		t.Fatal("accepted oversized frame")
	}
	var good bytes.Buffer
	if err := writeFrame(&good, []byte(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := readFrame(bytes.NewReader(good.Bytes()[:good.Len()-1])); err != io.ErrUnexpectedEOF {
		t.Fatalf("truncated frame: %v", err)
	}
	var invalid bytes.Buffer
	if err := writeFrame(&invalid, []byte(`not json`)); err != nil {
		t.Fatal(err)
	}
	if _, err := readFrame(&invalid); err == nil {
		t.Fatal("accepted invalid JSON")
	}
	if err := writeFrame(io.Discard, []byte(strings.Repeat("a", maxFrame+1))); err == nil {
		t.Fatal("accepted oversized output")
	}
}

func TestAllowedOriginsAreExact(t *testing.T) {
	if !allowed("chrome-extension://" + allowedExtensionIDs + "/") {
		t.Fatal("expected configured extension")
	}
	for _, origin := range []string{"https://example.com/", "chrome-extension://" + allowedExtensionIDs + ".evil/", "chrome-extension://" + allowedExtensionIDs} {
		if allowed(origin) {
			t.Fatalf("accepted %q", origin)
		}
	}
}
