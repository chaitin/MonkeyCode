/**
 * [INPUT]: 依赖会话快照、持久化存储与 HTTP 替身。
 * [OUTPUT]: 验证标题上传、改名并发、重启重试和清空标题，以及上传标题去掉 NUL。
 * [POS]: 保护会话元数据的版本及重试契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestTitleUploadSurvivesRenameDuringRequestAndRestart(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	requests := make(chan Session, 4)
	s, info := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		var metadata Session
		if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		requests <- metadata
		if metadata.StateSeq == 2 {
			close(entered)
			<-release
		}
		fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":0}`, metadata.StateSeq)
	})
	info.Title, info.TitleSource = ptr("第一个标题"), "prompt"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { s.syncSession(context.Background(), sessionID); close(done) }()
	<-entered
	// 故意改写原指针，检查已经排队的快照是否与本机会话共享标题。
	*info.Title = "手动改名 🎉"
	info.TitleSource = "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	unblock()
	<-done
	first := <-requests
	if value(first.Title) != "第一个标题" || first.TitleSource != "prompt" {
		t.Fatalf("in-flight title changed: %+v", first)
	}
	st := s.states[sessionID]
	if st.AckedState != 2 || st.Session.StateSeq != 3 {
		t.Fatalf("old ACK discarded the new title: %+v", st)
	}
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Stop()
	reopened.applyPolicy(true, "")
	reopened.syncSession(context.Background(), sessionID)
	second := <-requests
	if second.StateSeq != 3 || value(second.Title) != "手动改名 🎉" || second.TitleSource != "user" {
		t.Fatalf("restart lost the rename: %+v", second)
	}
	if reopened.states[sessionID].AckedState != 3 {
		t.Fatal("renamed title was not acknowledged")
	}
}

func TestTitleSnapshotOwnsItsValueAndCanBeCleared(t *testing.T) {
	s, _ := fixture(t, nil)
	const id = "10000000-0000-4000-8000-000000000002"
	title := "自动标题"
	info := &store.SessionInfo{ID: id, CreatedAt: stamp(), Mode: "auto", Title: &title, TitleSource: "agent"}
	if err := s.Register(info, false); err != nil {
		t.Fatal(err)
	}
	title = "改写本地指针"
	if value(s.states[id].Session.Title) != "自动标题" {
		t.Fatal("registration retained the mutable local title")
	}
	info.Title = ptr("自动标题")
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	if s.states[id].Session.StateSeq != 1 {
		t.Fatal("unchanged title incremented state_seq")
	}
	info.TitleSource = "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	if s.states[id].Session.StateSeq != 2 {
		t.Fatal("a source-only change was lost")
	}
	empty := ""
	info.Title, info.TitleSource = &empty, ""
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(s.states[id].Session)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err = json.Unmarshal(data, &document); err != nil {
		t.Fatal(err)
	}
	if document["title"] != "" || document["title_source"] != nil {
		t.Fatalf("clear must send an empty title without a stale source: %s", data)
	}
}

func TestUploadedTitlesDropNul(t *testing.T) {
	s, info := fixture(t, nil)
	info.Title, info.TitleSource = ptr("前\x00后"), "user"
	if err := s.Update(info); err != nil {
		t.Fatal(err)
	}
	if title := value(s.states[sessionID].Session.Title); title != "前后" {
		t.Fatalf("snapshot kept NUL: %q", title)
	}
	start(t, s, info)
	finished(t, s)
	if title := value(report(t, s, 1).Title); title != "前后" {
		t.Fatalf("sealed turn kept NUL: %q", title)
	}
}

func TestLegacySessionSnapshotRetainsItsRetryPayload(t *testing.T) {
	s, _ := fixture(t, nil)
	before, _ := json.Marshal(s.states[sessionID].Session)
	reopened, err := New(s.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Stop()
	after, _ := json.Marshal(reopened.states[sessionID].Session)
	var document map[string]any
	_ = json.Unmarshal(after, &document)
	if string(before) != string(after) || document["title"] != nil || document["title_source"] != nil {
		t.Fatal("loading an old snapshot changed its retry payload")
	}
}
