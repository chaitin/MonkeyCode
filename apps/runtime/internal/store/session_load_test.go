// [INPUT]: 依赖真实会话文件、活动时间诊断回调和公开存储读写入口。
// [OUTPUT]: 验证加载及大纲隔离、修订一致、损坏错误与原位修复后的恢复。
// [POS]: 在真实文件上控制读写交错，检查其他会话及同一会话的关闭、重开和删除。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestDamagedSessionDoesNotBlockOtherSessions(t *testing.T) {
	f := newHistoryFixture(t)
	f.create("healthy")
	f.turn("history")
	f.store.Release("session")
	original := f.read("events.jsonl")
	// 检查点末行触发活动时间诊断，检查点后的坏记录使本次加载失败。
	broken := bytes.ReplaceAll(original, []byte("turn/stopped"), []byte("turn\x00stopped"))
	f.write("events.jsonl", append(broken, []byte("{bad}\n")...))
	entered, resume := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(resume) })
	defer unblock()
	var attempts atomic.Int32
	s, err := NewStore(f.root, func(id string, _ error) {
		if id == "session" && attempts.Add(1) == 1 {
			close(entered)
			<-resume
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	const callers = 8
	results := make(chan error, callers)
	for range callers {
		go func() { results <- s.Prepare("session") }()
	}
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("故障加载尚未开始")
	}

	healthy := make(chan error, 1)
	go func() {
		if meta, err := s.Metadata("session"); err != nil || meta == nil || meta.ID != "session" {
			healthy <- fmt.Errorf("读取故障会话的元数据失败: %v", err)
			return
		}
		if list := s.List(); len(list) != 2 {
			healthy <- fmt.Errorf("列表丢失会话，得到 %d 条", len(list))
			return
		}
		page, preview, err := s.OpeningPage("healthy", PageOptions{})
		if err != nil || preview || page == nil {
			healthy <- fmt.Errorf("正常会话首屏失败 preview=%v err=%v", preview, err)
			return
		}
		_, err = s.SetState("healthy", StatePatch{"title": "still usable"}, false)
		healthy <- err
	}()
	select {
	case err := <-healthy:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("正常会话在等待故障会话")
	}
	unblock()
	for range callers {
		var invalid invalidRecord
		if err := <-results; !errors.As(err, &invalid) {
			t.Fatalf("expected invalid record, got %v", err)
		}
	}
	if err := s.Prepare("session"); err == nil || attempts.Load() != 1 {
		t.Fatalf("重复请求再次重建: attempts=%d err=%v", attempts.Load(), err)
	}
	if _, preview, err := s.OpeningPage("session", PageOptions{}); err == nil || preview {
		t.Fatalf("已知损坏仍返回加载预览: preview=%v err=%v", preview, err)
	}
	f.write("events.jsonl", original)
	if page, err := s.Page("session", PageOptions{}); err != nil || len(page.Messages) != 2 {
		t.Fatalf("修复事件后恢复失败: %v", err)
	}
}

func TestMalformedReplayIsASessionReadError(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("hello")
	f.write("replay.jsonl", bytes.ReplaceAll(f.read("replay.jsonl"), []byte(`"message":`), []byte(`"missing":`)))
	if _, err := f.store.Page("session", PageOptions{}); err == nil {
		t.Fatal("分页应返回回放损坏错误")
	}
	if _, err := f.store.Outline("session"); err == nil {
		t.Fatal("大纲应返回回放损坏错误")
	}
}

func TestIncrementalReplayCachesFailureAndDetectsRepair(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("checkpoint")
	f.store.Release("session")
	meta, replay, prefix := f.read("meta.json"), f.read("replay.jsonl"), f.read("events.jsonl")
	f.turn("new turn")
	badOffset := len(f.read("events.jsonl"))
	f.record("out", "session/destroy", map[string]any{})
	f.store.Release("session")
	good := f.read("events.jsonl")
	broken := bytes.Clone(good)
	copy(broken, bytes.ReplaceAll(prefix, []byte("turn/stopped"), []byte("turn\x00stopped")))
	broken[badOffset] = 0
	f.write("meta.json", meta)
	f.write("replay.jsonl", replay)
	f.write("events.jsonl", broken)
	stamp := time.Unix(1_700_000_000, 0)
	setStamp := func() {
		t.Helper()
		if err := os.Chtimes(f.path("events.jsonl"), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	setStamp()
	var attempts atomic.Int32
	s, err := NewStore(f.root, func(string, error) { attempts.Add(1) })
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if err := s.Prepare("session"); err == nil {
			t.Fatal("增量重建接受了坏行")
		}
	}
	if attempts.Load() != 1 || len(f.read("replay.jsonl")) <= len(replay) {
		t.Fatalf("增量回放写入后重复重建，次数 %d", attempts.Load())
	}
	f.write("events.jsonl", good)
	setStamp()
	page, err := s.Page("session", PageOptions{})
	if err != nil || len(page.Messages) != 4 {
		t.Fatalf("等长、保留修改时间的原位修复未生效: %v", err)
	}
}

func TestOutlineSnapshotAcrossAppendAndLifecycle(t *testing.T) {
	for _, action := range []string{"reopen", "delete"} {
		t.Run(action, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("first")
			f.create("healthy")
			s := f.store
			before, err := s.Outline("session")
			if err != nil {
				t.Fatal(err)
			}
			// 挂起真实大纲读者，同时追加一轮，并发请求重开或删除。
			index := s.cache["session"].outline
			index.mu.Lock()
			resume := sync.OnceFunc(index.mu.Unlock)
			defer resume()
			out := make(chan *Outline, 1)
			go func() { outline, _ := s.Outline("session"); out <- outline }()
			wait := func(ready func() bool) {
				t.Helper()
				deadline := time.Now().Add(3 * time.Second)
				for time.Now().Before(deadline) {
					if s.mu.TryLock() {
						ok := ready()
						s.mu.Unlock()
						if ok {
							return
						}
					}
					time.Sleep(time.Millisecond)
				}
				t.Fatal("会话并发操作未到达预期位置")
			}
			wait(func() bool { return s.readers["session"] != nil })
			f.turn("appended")
			s.Release("session")
			done := make(chan error, 1)
			go func() {
				if action == "delete" {
					done <- s.Delete("session")
				} else {
					done <- s.Prepare("session")
				}
			}()
			wait(func() bool { return s.loading["session"] != nil })
			if page, err := s.Page("healthy", PageOptions{}); err != nil || page.Session.ID != "healthy" {
				t.Fatal("其他会话分页等待大纲", err)
			}
			select {
			case <-done:
				t.Fatal("仍有读者时替换了回放")
			default:
			}
			resume()
			if got := <-out; got == nil || got.EventSeq != before.EventSeq || len(got.Entries) != 1 || got.Entries[0].Text != "first" {
				t.Fatal("大纲混入了稍后追加的轮次", got)
			}
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if action == "delete" {
				if info, err := s.Get("session"); info != nil || err != nil {
					t.Fatal("并发读者重新发布了已删除会话", err)
				}
			} else if got, err := s.Outline("session"); err != nil || len(got.Entries) != 2 {
				t.Fatal("重新打开后缺少已提交的轮次", err)
			}
		})
	}
}
