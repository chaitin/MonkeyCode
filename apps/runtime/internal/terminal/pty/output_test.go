// [INPUT]: 依赖真实 io.Pipe、跨环边界字节流和关闭期限。
// [OUTPUT]: 验证有界缓冲保真及无人读取时的强制排空。
// [POS]: 三种 PTY 共用输出通道的故障回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"
	"time"
)

func TestOutputPreservesBytesAcrossRingWrap(t *testing.T) {
	data := bytes.Repeat([]byte("UTF-8:你好👨‍👩‍👧‍👦\x1b[6n"), 16000)
	out := newOutput(bytes.NewReader(data))
	got, err := io.ReadAll(out)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("output changed: bytes=%d error=%v", len(got), err)
	}
}

func TestOutputCloseWithoutReaderReportsTruncation(t *testing.T) {
	reader, writer := io.Pipe()
	out := newOutput(reader)
	done := make(chan struct{})
	go func() { _, _ = writer.Write(bytes.Repeat([]byte("x"), 1024*1024)); _ = writer.Close(); close(done) }()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	out.finish(ctx, func() { _ = reader.Close() })
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("producer remained blocked")
	}
	got, err := io.ReadAll(out)
	if !errors.Is(err, ErrOutputTruncated) || len(got) > 128*1024 {
		t.Fatalf("unbounded or unreported truncation: %d %v", len(got), err)
	}
}
