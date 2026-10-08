package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// 引擎不读 stdin、管道写满时，请求的写入会阻塞：超时与取消必须也盖住写入阶段，等写锁的后一个请求也一样，
// 不然拿着写锁的请求永远不返回，后面的取消也发不出去。写入最终完成时每条请求仍是完整的一行。
func TestCallGivesUpWhenTheEnginePipeIsBlocked(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()
	r := &rpc{cmd: &exec.Cmd{}, stdin: writer, pending: map[int64]*pending{}, exited: make(chan struct{}), onExchange: func(Exchange) {}, onNotification: func(string, json.RawMessage, json.RawMessage) {}, onStderr: func(string) {}, onExit: func(int) {}}
	// 一条比管道缓冲区大得多的请求：没人读，写到一半就堵住
	big := strings.Repeat("x", 4<<20)
	call := func(method string, params map[string]any) (time.Duration, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
		defer cancel()
		started := time.Now()
		_, err := r.call(ctx, method, params, "", callOptions{timeout: 30 * time.Millisecond})
		return time.Since(started), err
	}
	took, err := call("session/sendMessage", map[string]any{"message": big})
	if err == nil || took > 500*time.Millisecond {
		t.Fatalf("the blocked write returned after %v with %v; it must give up within its timeout", took, err)
	}
	// 写锁还被堵住的那次拿着：后面的取消也要在自己的超时内返回，而不是等那次写完
	took, err = call("session/cancel", map[string]any{"session_id": "s"})
	if err == nil || took > 500*time.Millisecond {
		t.Fatalf("a call waiting for the write lock returned after %v with %v", took, err)
	}
	var timeoutErr *TimeoutError
	if !errors.As(err, &timeoutErr) && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unexpected error: %v", err)
	}
	r.mu.Lock()
	left := len(r.pending)
	r.mu.Unlock()
	if left != 0 {
		t.Fatalf("%d abandoned requests still wait for replies nobody expects", left)
	}
	// 对端开始读之后，堵住的写照常写完：两条请求各占完整的一行，没有半截 JSON
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 1024), 8<<20)
	var methods []string
	for len(methods) < 2 && scanner.Scan() {
		var message struct {
			Method string `json:"method"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &message); err != nil {
			t.Fatalf("a request line is not complete JSON: %v", err)
		}
		methods = append(methods, message.Method)
	}
	if strings.Join(methods, ",") != "session/sendMessage,session/cancel" {
		t.Fatalf("requests reached the pipe as %v", methods)
	}
}
