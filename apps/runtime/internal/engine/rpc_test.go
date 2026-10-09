/**
 * [INPUT]: 依赖 RPC 传输、真实管道与显式并发同步。
 * [OUTPUT]: 验证阻塞写入的取消和超时、迟到回复的唯一归属。
 * [POS]: 引擎传输边界回归；先确认写入开始，再验证写锁等待。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type observedPipeWriter struct {
	*os.File
	started chan struct{}
	once    sync.Once
}

func (w *observedPipeWriter) Write(data []byte) (int, error) {
	w.once.Do(func() { close(w.started) })
	return w.File.Write(data)
}

// 引擎不读 stdin、管道写满时，请求的写入会阻塞：超时与取消必须也盖住写入阶段，等写锁的后一个请求也一样，
// 不然拿着写锁的请求永远不返回，后面的取消也发不出去。写入最终完成时每条请求仍是完整的一行。
func TestCallGivesUpWhenTheEnginePipeIsBlocked(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()
	observed := &observedPipeWriter{File: writer, started: make(chan struct{})}
	r := &rpc{cmd: &exec.Cmd{}, stdin: observed, pending: map[int64]*pending{}, exited: make(chan struct{}), onExchange: func(Exchange) {}, onNotification: func(string, json.RawMessage, json.RawMessage) {}, onStderr: func(string) {}, onExit: func(int) {}}
	// 一条比管道缓冲区大得多的请求：没人读，写到一半就堵住
	big := strings.Repeat("x", 4<<20)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := r.call(ctx, "session/sendMessage", map[string]any{"message": big}, "", callOptions{})
		done <- err
	}()
	// 序列化可能超过请求超时；必须先确认写锁已被占用，不能依赖 goroutine 调度顺序。
	select {
	case <-observed.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the first request never started writing to the pipe")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("the blocked write returned %v after cancellation", err)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("cancellation did not release the caller blocked on the pipe")
	}
	// 写锁还被堵住的那次拿着：后面的取消也要在自己的超时内返回，而不是等那次写完
	started := time.Now()
	_, err = r.call(context.Background(), "session/cancel", map[string]any{"session_id": "s"}, "", callOptions{timeout: 30 * time.Millisecond})
	took := time.Since(started)
	if err == nil || took > 500*time.Millisecond {
		t.Fatalf("a call waiting for the write lock returned after %v with %v", took, err)
	}
	var timeoutErr *TimeoutError
	if !errors.As(err, &timeoutErr) {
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

// 回复与取消同时到：回复要么交给调用方（按成功返回），要么交给迟到回复处理，恰好一边，不能两头落空。
// 落空时放弃的 session/create 没人去销毁那个已经建好的实例，后面再恢复同一个会话会一直撞上"仍在恢复"。
func TestAReplyRacingCancellationGoesToExactlyOneSide(t *testing.T) {
	for i := 0; i < 400; i++ {
		reader, writer, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		r := &rpc{cmd: &exec.Cmd{}, stdin: writer, pending: map[int64]*pending{}, exited: make(chan struct{}), onExchange: func(Exchange) {}, onNotification: func(string, json.RawMessage, json.RawMessage) {}, onStderr: func(string) {}, onExit: func(int) {}}
		late := make(chan LateReply, 2)
		ctx, cancel := context.WithCancel(context.Background())
		type outcome struct {
			result json.RawMessage
			err    error
		}
		done := make(chan outcome, 1)
		go func() {
			result, err := r.call(ctx, "session/create", map[string]any{"resume": "s"}, "", callOptions{timeout: time.Minute, onLate: func(reply LateReply) { late <- reply }})
			done <- outcome{result, err}
		}()
		line, err := bufio.NewReader(reader).ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var request struct {
			ID int64 `json:"id"`
		}
		if err := json.Unmarshal(line, &request); err != nil {
			t.Fatal(err)
		}
		// 回复与取消一起放出去
		start := make(chan struct{})
		replied := make(chan struct{})
		go func() {
			<-start
			r.handleLine([]byte(`{"jsonrpc":"2.0","id":` + strconv.FormatInt(request.ID, 10) + `,"result":{"session_id":"s"}}`))
			close(replied)
		}()
		go func() { <-start; cancel() }()
		close(start)
		got := <-done
		<-replied
		switch {
		case got.err == nil:
			if string(got.result) != `{"session_id":"s"}` {
				t.Fatalf("iteration %d: unexpected result %s", i, got.result)
			}
			if len(late) != 0 {
				t.Fatalf("iteration %d: the caller took the reply and the late handler ran too", i)
			}
		default:
			select {
			case reply := <-late:
				if reply.Err != nil || string(reply.Result) != `{"session_id":"s"}` {
					t.Fatalf("iteration %d: the late handler got %+v", i, reply)
				}
			default:
				t.Fatalf("iteration %d: the caller returned %v and the reply never reached the late handler: it was dropped", i, got.err)
			}
		}
		r.mu.Lock()
		left := len(r.pending)
		r.mu.Unlock()
		if left != 0 {
			t.Fatalf("iteration %d: %d entries left waiting", i, left)
		}
		reader.Close()
		writer.Close()
	}
}
