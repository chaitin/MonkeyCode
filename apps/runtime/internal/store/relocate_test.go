// [INPUT]: 依赖会话存储、目录迁移和统一文件 URI 转换。
// [OUTPUT]: 用跨平台绝对路径验证数据目录迁移后历史、附件和会话元信息保持一致。
// [POS]: 存储迁移回归测试，覆盖多次迁移及事件区间边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// 数据目录整体搬家（profile 换了上级目录）后，普通对话的工作目录、文件改动与附件地址都换到新位置，
// 事件日志不动，会话信息除路径外保持原样。

type relocationFixture struct {
	t    *testing.T
	base string
	root string
}

func newRelocationFixture(t *testing.T) *relocationFixture {
	t.Helper()
	base := t.TempDir()
	return &relocationFixture{t: t, base: base, root: filepath.Join(base, "a")}
}

func (f *relocationFixture) open() *Store {
	f.t.Helper()
	s, err := NewStore(f.root, func(id string, err error) { f.t.Errorf("persist %s: %v", id, err) })
	if err != nil {
		f.t.Fatal(err)
	}
	return s
}

func (f *relocationFixture) workspace(name string) string {
	return filepath.Join(f.root, "workspaces", name)
}

// create 建会话并把工作目录建出来；info 里的 Cwd 为空时用 workspaces/<name>。
func (f *relocationFixture) create(s *Store, info SessionInfo, name string) {
	f.t.Helper()
	if info.Cwd == "" {
		info.Cwd = f.workspace(name)
	}
	if err := os.MkdirAll(info.Cwd, 0o700); err != nil {
		f.t.Fatal(err)
	}
	if info.Mode == "" {
		info.Mode = "auto"
	}
	info.Status, info.CreatedAt, info.UpdatedAt = "created", "2026-10-15T00:00:00Z", "2026-10-15T00:00:00Z"
	if _, err := s.Create(&info); err != nil {
		f.t.Fatal(err)
	}
}

func (f *relocationFixture) record(s *Store, id, direction, method string, params map[string]any) {
	f.t.Helper()
	params["session_id"] = id
	b, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		f.t.Fatal(err)
	}
	if _, err := s.Record(id, EventInput{Direction: direction, Message: b, At: "2026-10-15T00:00:01Z"}); err != nil {
		f.t.Fatal(err)
	}
}

// writeTurn 记一轮：带附件的输入、一次用绝对路径写文件的工具调用、结束。
func (f *relocationFixture) writeTurn(s *Store, id, file string) {
	f.t.Helper()
	f.record(s, id, "out", "session/sendMessage", map[string]any{"message": "写个文件\n[文件] .monkeyai/uploads/attachment-1/a.txt\t\"a.txt\""})
	f.record(s, id, "in", "event/stream", map[string]any{"type": "tool_call", "data": map[string]any{"id": "t1", "name": "Write", "input": map[string]any{"file_path": file}}})
	f.record(s, id, "in", "event/stream", map[string]any{"type": "tool_result", "tool_call_id": "t1", "data": map[string]any{"content": "Created " + file}})
	f.record(s, id, "in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
}

// move 把整个 profile 挪到同级的新目录，模拟数据目录搬家。
func (f *relocationFixture) move(name string) {
	f.t.Helper()
	next := filepath.Join(f.base, name)
	if err := os.Rename(f.root, next); err != nil {
		f.t.Fatal(err)
	}
	f.root = next
}

func (f *relocationFixture) meta(id string) savedMeta {
	f.t.Helper()
	data, err := os.ReadFile(filepath.Join(f.root, "runtime", "sessions", id, "meta.json"))
	if err != nil {
		f.t.Fatal(err)
	}
	var saved savedMeta
	if err := json.Unmarshal(data, &saved); err != nil {
		f.t.Fatal(err)
	}
	return saved
}

func (f *relocationFixture) events(id string) []byte {
	f.t.Helper()
	data, err := os.ReadFile(filepath.Join(f.root, "runtime", "sessions", id, "events.jsonl"))
	if err != nil {
		f.t.Fatal(err)
	}
	return data
}

func flag(value bool) *bool { return &value }

// froms 取出搬家记录里的旧目录，按时间先后
func froms(relocations []Relocation) []string {
	var dirs []string
	for _, relocation := range relocations {
		dirs = append(dirs, relocation.From)
	}
	return dirs
}

// recordWrite 记一轮：模型用绝对路径写一个文件（工具调用 ID 自定）
func (f *relocationFixture) recordWrite(s *Store, id, toolID, file string) {
	f.t.Helper()
	f.record(s, id, "out", "session/sendMessage", map[string]any{"message": "再写一个"})
	f.record(s, id, "in", "event/stream", map[string]any{"type": "tool_call", "data": map[string]any{"id": toolID, "name": "Write", "input": map[string]any{"file_path": file}}})
	f.record(s, id, "in", "event/stream", map[string]any{"type": "tool_result", "tool_call_id": toolID, "data": map[string]any{"content": "Created " + file}})
	f.record(s, id, "in", "turn/stopped", map[string]any{"stop_reason": "end_turn"})
}

func TestRelocationRebuildsDefaultWorkspaceAfterProfileMoves(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
	old := f.workspace("chat-1")
	f.writeTurn(s, "chat", filepath.Join(old, "out.txt"))
	if _, err := s.SetState("chat", StatePatch{"title": "改过的标题", "titleSource": "user", "mode": "plan", "pinned": true}, false); err != nil {
		t.Fatal(err)
	}
	s.FlushAll()
	before := f.meta("chat")
	events := f.events("chat")

	f.move("b")
	s = f.open()
	current := f.workspace("chat-1")

	// 列表只换内存里的路径，不写盘
	summaries := s.List()
	if len(summaries) != 1 || summaries[0].Cwd != current {
		t.Fatalf("summary cwd = %+v, want %s", summaries, current)
	}
	if got := f.meta("chat").Cwd; got != old {
		t.Fatalf("listing rewrote meta cwd to %s", got)
	}

	page, err := s.Page("chat", PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	info := page.Session
	if info.Cwd != current || !reflect.DeepEqual(froms(info.Relocations), []string{old}) || info.Relocations[0].After != 0 || info.Relocations[0].Until == nil {
		t.Fatalf("cwd = %s, relocations = %+v", info.Cwd, info.Relocations)
	}
	wantFile := filepath.Join(current, "out.txt")
	if len(info.Files) != 1 || info.Files[0].Path != wantFile || info.Files[0].Operation != "created" {
		t.Fatalf("files = %+v, want %s", info.Files, wantFile)
	}
	if info.Title == nil || *info.Title != "改过的标题" || info.TitleSource != "user" || info.Mode != "plan" || !info.Pinned || info.Status != before.Status || info.UpdatedAt != before.UpdatedAt {
		t.Fatalf("session info changed besides paths: %+v (was %+v)", info, before.SessionInfo)
	}
	wantURI := FileURL(filepath.Join(current, ".monkeyai", "uploads", "attachment-1", "a.txt"))
	var uri string
	var messageFiles []FileChange
	for _, message := range page.Messages {
		for _, part := range message.Parts {
			if part.Type == "file" {
				uri = part.URI
			}
		}
		if len(message.Files) > 0 {
			messageFiles = message.Files
		}
	}
	if uri != wantURI {
		t.Fatalf("attachment uri = %s, want %s", uri, wantURI)
	}
	if len(messageFiles) != 1 || messageFiles[0].Path != wantFile {
		t.Fatalf("message files = %+v", messageFiles)
	}
	if tool, err := s.FileTool("chat", wantFile, "", ""); err != nil || tool == nil || tool.ID != "t1" {
		t.Fatalf("file tool = %+v, %v", tool, err)
	}

	// 打开即写回：meta 换成新路径，事件日志原样
	s.FlushAll()
	after := f.meta("chat")
	if after.Cwd != current || !reflect.DeepEqual(froms(after.Relocations), []string{old}) || after.Relocations[0].Until == nil || after.LastEventSeq == nil || *after.Relocations[0].Until != *after.LastEventSeq || len(after.Files) != 1 || after.Files[0].Path != wantFile {
		t.Fatalf("persisted meta = %+v", after.SessionInfo)
	}
	if string(f.events("chat")) != string(events) {
		t.Fatal("events.jsonl changed")
	}

	// 再打开不重建：投影代次不变
	generation := *after.ReplayGeneration
	s = f.open()
	if _, err := s.Get("chat"); err != nil {
		t.Fatal(err)
	}
	s.FlushAll()
	if got := *f.meta("chat").ReplayGeneration; got != generation {
		t.Fatalf("replay rebuilt again: %s → %s", generation, got)
	}
}

func TestRelocationAccumulatesPreviousDirectories(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
	first := f.workspace("chat-1")
	f.writeTurn(s, "chat", filepath.Join(first, "out.txt"))
	s.FlushAll()

	f.move("b")
	second := f.workspace("chat-1")
	s = f.open()
	if _, err := s.Get("chat"); err != nil {
		t.Fatal(err)
	}
	s.FlushAll()

	f.move("c")
	third := f.workspace("chat-1")
	s = f.open()
	info, err := s.Get("chat")
	if err != nil {
		t.Fatal(err)
	}
	s.FlushAll()
	if info.Cwd != third || !reflect.DeepEqual(froms(info.Relocations), []string{first, second}) {
		t.Fatalf("cwd = %s, relocations = %+v", info.Cwd, info.Relocations)
	}
	// 每次搬家各记一段区间，首尾相接
	if info.Relocations[0].After != 0 || info.Relocations[0].Until == nil || info.Relocations[1].After != *info.Relocations[0].Until || info.Relocations[1].Until == nil {
		t.Fatalf("periods = %+v", info.Relocations)
	}
	// 事件里写的是最早的路径，仍换到当前目录下
	if len(info.Files) != 1 || info.Files[0].Path != filepath.Join(third, "out.txt") {
		t.Fatalf("files = %+v", info.Files)
	}

	// 搬回第一个位置：又多一段，最早的改动照旧换到当前目录
	if err := os.Rename(f.root, filepath.Join(f.base, "a")); err != nil {
		t.Fatal(err)
	}
	f.root = filepath.Join(f.base, "a")
	s = f.open()
	info, err = s.Get("chat")
	if err != nil {
		t.Fatal(err)
	}
	s.FlushAll()
	if info.Cwd != first || !reflect.DeepEqual(froms(info.Relocations), []string{first, second, third}) {
		t.Fatalf("cwd = %s, relocations = %+v", info.Cwd, info.Relocations)
	}
	if len(info.Files) != 1 || info.Files[0].Path != filepath.Join(first, "out.txt") {
		t.Fatalf("files = %+v", info.Files)
	}
}

// A→B 之后模型写回 A 的文件、写在 B 里的文件，再搬 B→C：每个事件只按它当时所在的工作目录换算。
func TestRelocationKeepsEachMovesOwnPeriod(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
	a := f.workspace("chat-1")
	f.writeTurn(s, "chat", filepath.Join(a, "out.txt"))
	s.FlushAll()

	f.move("b") // A → B
	b := f.workspace("chat-1")
	s = f.open()
	if _, err := s.Get("chat"); err != nil {
		t.Fatal(err)
	}
	late := filepath.Join(a, "late.txt") // 搬家后照旧路径写回 A：文件就在 A
	f.recordWrite(s, "chat", "t2", late)
	f.recordWrite(s, "chat", "t3", filepath.Join(b, "inside.txt"))
	s.FlushAll()

	f.move("c") // B → C
	c := f.workspace("chat-1")
	check := func(s *Store) {
		t.Helper()
		info, err := s.Get("chat")
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]string{}
		for _, file := range info.Files {
			got[file.ToolCallID] = file.Path
		}
		want := map[string]string{"t1": filepath.Join(c, "out.txt"), "t2": late, "t3": filepath.Join(c, "inside.txt")}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("files = %v, want %v", got, want)
		}
		if tool, err := s.FileTool("chat", late, "", ""); err != nil || tool == nil || tool.ID != "t2" {
			t.Fatalf("FileTool(late) = %+v, %v", tool, err)
		}
	}
	check(f.open())
	// 检查点失效后整份重放，按记下的各段区间换算，结果一样
	if err := os.Remove(filepath.Join(f.root, "runtime", "sessions", "chat", "replay.jsonl")); err != nil {
		t.Fatal(err)
	}
	check(f.open())
}

// 搬家后模型照旧路径写到旧位置：那个文件就在旧位置，不能记到新位置名下；搬家前的改动照旧换到新位置。
func TestRelocationOnlyRebasesEventsFromBeforeTheMove(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
	old := f.workspace("chat-1")
	f.writeTurn(s, "chat", filepath.Join(old, "out.txt"))
	s.FlushAll()

	f.move("b")
	s = f.open()
	current := f.workspace("chat-1")
	if _, err := s.Page("chat", PageOptions{}); err != nil {
		t.Fatal(err)
	}
	moved := f.meta("chat")
	if moved.LastEventSeq == nil || len(moved.Relocations) != 1 || moved.Relocations[0].Until == nil || *moved.Relocations[0].Until != *moved.LastEventSeq {
		t.Fatalf("relocations = %+v, want the period to end at the last event seq %v at the move", moved.Relocations, moved.LastEventSeq)
	}

	late := filepath.Join(old, "late.txt")
	f.recordWrite(s, "chat", "t2", late)
	s.FlushAll()

	check := func(s *Store) {
		t.Helper()
		info, err := s.Get("chat")
		if err != nil {
			t.Fatal(err)
		}
		paths := map[string]bool{}
		for _, file := range info.Files {
			paths[file.Path] = true
		}
		if !paths[filepath.Join(current, "out.txt")] || !paths[late] || len(paths) != 2 {
			t.Fatalf("files = %+v, want the pre-move change rebased and the late write kept at %s", info.Files, late)
		}
		if tool, err := s.FileTool("chat", late, "", ""); err != nil || tool == nil || tool.ID != "t2" {
			t.Fatalf("FileTool(late) = %+v, %v", tool, err)
		}
		if tool, err := s.FileTool("chat", filepath.Join(current, "out.txt"), "", ""); err != nil || tool == nil || tool.ID != "t1" {
			t.Fatalf("FileTool(out) = %+v, %v", tool, err)
		}
	}
	check(s)
	// 再打开、以及检查点失效后整份重放，结果一样
	check(f.open())
	if err := os.Remove(filepath.Join(f.root, "runtime", "sessions", "chat", "replay.jsonl")); err != nil {
		t.Fatal(err)
	}
	check(f.open())
}

func TestRelocationCoversChildSessions(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
	f.create(s, SessionInfo{ID: "child", Cwd: f.workspace("chat-1"), IsDefaultWorkspace: flag(true), Parent: &Parent{SessionID: "chat", ToolCallID: "agent-1"}}, "")
	s.FlushAll()

	f.move("b")
	s = f.open()
	info, err := s.Get("child")
	if err != nil {
		t.Fatal(err)
	}
	if info.Cwd != f.workspace("chat-1") || info.Parent == nil || info.Parent.SessionID != "chat" {
		t.Fatalf("child = %+v", info)
	}
}

func TestRelocationLeavesOtherWorkspacesAlone(t *testing.T) {
	f := newRelocationFixture(t)
	s := f.open()
	outside := filepath.Join(f.base, "project")
	f.create(s, SessionInfo{ID: "project", Cwd: outside, ProjectID: "p1"}, "")
	f.create(s, SessionInfo{ID: "picked", Cwd: filepath.Join(f.base, "picked")}, "")
	// 形状像普通对话，但属于项目或没有默认工作区标记
	f.create(s, SessionInfo{ID: "projectchat", ProjectID: "p1", IsDefaultWorkspace: flag(true)}, "chat-2")
	f.create(s, SessionInfo{ID: "unflagged"}, "chat-3")
	f.create(s, SessionInfo{ID: "notchat", IsDefaultWorkspace: flag(true)}, "notes")
	f.create(s, SessionInfo{ID: "missing", IsDefaultWorkspace: flag(true)}, "chat-4")
	before := map[string]string{}
	for _, summary := range s.List() {
		before[summary.ID] = summary.Cwd
	}
	s.FlushAll()

	f.move("b")
	if err := os.RemoveAll(f.workspace("chat-4")); err != nil {
		t.Fatal(err)
	}
	s = f.open()
	for _, summary := range s.List() {
		if summary.Cwd != before[summary.ID] {
			t.Fatalf("%s cwd changed: %s → %s", summary.ID, before[summary.ID], summary.Cwd)
		}
	}
	for id := range before {
		info, err := s.Get(id)
		if err != nil {
			t.Fatal(err)
		}
		if info.Cwd != before[id] || info.Relocations != nil {
			t.Fatalf("%s relocated to %s (%+v)", id, info.Cwd, info.Relocations)
		}
	}
}

func TestRelocateDefaultWorkspaceRules(t *testing.T) {
	profile := t.TempDir()
	target := filepath.Join(profile, "workspaces", "chat-1")
	if err := os.MkdirAll(target, 0o700); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(t.TempDir(), "workspaces", "chat-1")
	t.Run("already current", func(t *testing.T) {
		info := &SessionInfo{Cwd: target, IsDefaultWorkspace: flag(true)}
		if relocateDefaultWorkspace(info, profile) || info.Cwd != target {
			t.Fatalf("relocated a current workspace: %+v", info)
		}
	})
	t.Run("keeps the latest eight moves and starts the new period where the last one ended", func(t *testing.T) {
		var previous []Relocation
		for i := 0; i < 10; i++ {
			until := int64(10 * (i + 1))
			previous = append(previous, Relocation{From: filepath.Join("/old", string(rune('a'+i)), "workspaces", "chat-1"), After: int64(10 * i), Until: &until})
		}
		info := &SessionInfo{Cwd: old, IsDefaultWorkspace: flag(true), Relocations: previous}
		if !relocateDefaultWorkspace(info, profile) {
			t.Fatal("not relocated")
		}
		latest := info.Relocations[len(info.Relocations)-1]
		if info.Cwd != target || len(info.Relocations) != maxRelocations || latest.From != old || latest.After != 100 || latest.Until != nil {
			t.Fatalf("relocations = %+v", info.Relocations)
		}
		if !reflect.DeepEqual(froms(info.Relocations[:maxRelocations-1]), froms(previous[len(previous)-(maxRelocations-1):])) {
			t.Fatalf("kept %v", froms(info.Relocations))
		}
		if got := relocatedRoots(info, 95); !reflect.DeepEqual(got, []string{previous[9].From}) {
			t.Fatalf("event 95 rebases with %v", got)
		}
		if got := relocatedRoots(info, 101); !reflect.DeepEqual(got, []string{old}) {
			t.Fatalf("event 101 rebases with %v", got)
		}
	})
	t.Run("ignores other shapes", func(t *testing.T) {
		for _, info := range []*SessionInfo{
			{Cwd: old},
			{Cwd: old, IsDefaultWorkspace: flag(false)},
			{Cwd: old, IsDefaultWorkspace: flag(true), ProjectID: "p"},
			{Cwd: filepath.Join(filepath.Dir(filepath.Dir(old)), "elsewhere", "chat-1"), IsDefaultWorkspace: flag(true)},
			{Cwd: filepath.Join(filepath.Dir(old), "notes"), IsDefaultWorkspace: flag(true)},
			{Cwd: filepath.Join(filepath.Dir(old), "chat-2"), IsDefaultWorkspace: flag(true)},
		} {
			cwd := info.Cwd
			if relocateDefaultWorkspace(info, profile) || info.Cwd != cwd || info.Relocations != nil {
				t.Fatalf("relocated %+v", info)
			}
		}
	})
}

func TestRebasePath(t *testing.T) {
	base := t.TempDir()
	cwd := filepath.Join(base, "data", "workspaces", "chat-1")
	old := filepath.Join(base, "old", "workspaces", "chat-1")
	older := filepath.Join(base, "older", "workspaces", "chat-1")
	for input, want := range map[string]string{
		filepath.Join(old, "src", "a.go"):       filepath.Join(cwd, "src", "a.go"),
		filepath.Join(older, "b.txt"):           filepath.Join(cwd, "b.txt"),
		old:                                     cwd,
		filepath.Join(old, "..", "x.txt"):       filepath.Join(old, "..", "x.txt"),
		filepath.Join(base, "old", "elsewhere"): filepath.Join(base, "old", "elsewhere"),
		filepath.Join(cwd, "c.txt"):             filepath.Join(cwd, "c.txt"),
		filepath.Join("relative", "d.txt"):      filepath.Join("relative", "d.txt"),
		filepath.Join(old+"-other", "e.go"):     filepath.Join(old+"-other", "e.go"),
	} {
		if got := rebasePath(cwd, []string{old, older}, input); got != want {
			t.Errorf("rebasePath(%s) = %s, want %s", input, got, want)
		}
	}
	if got := rebasePath(cwd, nil, filepath.Join(old, "a")); got != filepath.Join(old, "a") {
		t.Errorf("without previous directories = %s", got)
	}
	if got := resolvePath(cwd, []string{old}, filepath.Join(old, "f.txt")); got != filepath.Join(cwd, "f.txt") {
		t.Errorf("resolvePath = %s", got)
	}
}

// 检查点可能落后于事件日志（最后一轮的事件记下了，meta 还没来得及写进程就没了）：
// 搬家后加载出的标题、状态、错误要和没搬家时一样，meta 里没有事件的改动（置顶）也要保留，文件改动换到新目录。
func TestRelocationKeepsWhatHappenedAfterTheCheckpoint(t *testing.T) {
	load := func(relocate bool) (*SessionInfo, string) {
		f := newRelocationFixture(t)
		s := f.open()
		f.create(s, SessionInfo{ID: "chat", IsDefaultWorkspace: flag(true)}, "chat-1")
		f.writeTurn(s, "chat", filepath.Join(f.workspace("chat-1"), "out.txt"))
		if _, err := s.SetState("chat", StatePatch{"pinned": true}, false); err != nil {
			t.Fatal(err)
		}
		s.FlushAll()
		metaPath := filepath.Join(f.root, "runtime", "sessions", "chat", "meta.json")
		checkpoint, err := os.ReadFile(metaPath)
		if err != nil {
			t.Fatal(err)
		}
		// 又一轮：模型起了标题，这一轮以错误结束；meta 退回到这一轮之前
		f.record(s, "chat", "out", "session/sendMessage", map[string]any{"message": "再来"})
		f.record(s, "chat", "in", "event/stream", map[string]any{"type": "session_summary", "data": map[string]any{"summary": "新标题"}})
		f.record(s, "chat", "in", "turn/stopped", map[string]any{"stop_reason": "error", "error": map[string]any{"message": "boom"}})
		s.FlushAll()
		if err := os.WriteFile(metaPath, checkpoint, 0o600); err != nil {
			t.Fatal(err)
		}
		if relocate {
			f.move("b")
		}
		info, err := f.open().Get("chat")
		if err != nil {
			t.Fatal(err)
		}
		return info, f.workspace("chat-1")
	}
	stayed, _ := load(false)
	moved, current := load(true)
	if stayed.Title == nil || *stayed.Title != "新标题" || stayed.Status != "error" {
		t.Fatalf("baseline did not replay the tail: %+v", stayed)
	}
	if moved.Title == nil || *moved.Title != *stayed.Title || moved.TitleSource != stayed.TitleSource || moved.Status != stayed.Status || moved.LastError != stayed.LastError || moved.UpdatedAt != stayed.UpdatedAt || !moved.Pinned {
		t.Fatalf("after the move: title=%v status=%s lastError=%q pinned=%v; without the move: title=%v status=%s lastError=%q", moved.Title, moved.Status, moved.LastError, moved.Pinned, stayed.Title, stayed.Status, stayed.LastError)
	}
	if len(moved.Files) != 1 || moved.Files[0].Path != filepath.Join(current, "out.txt") {
		t.Fatalf("files = %+v", moved.Files)
	}
}
