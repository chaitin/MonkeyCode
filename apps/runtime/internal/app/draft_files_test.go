// [INPUT]: 依赖真实草稿 RPC、持久文件和会话身份。
// [OUTPUT]: 验证原生草稿转远程引用、引用持久恢复和本机响应的安全转换。
// [POS]: 草稿跨控制端回归；不把响应投影写回原文件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestDraftAttachmentReferencesPersistAndProjectForEachController(t *testing.T) {
	a, auth, wire, id := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	a.registerSessionReads()
	a.registerDrafts()
	_ = wire.Close()
	wire = newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	info, _ := a.store.Get(id)
	path := ".monkeyai/uploads/attachment-old/photo.png"
	uri := store.FileURL(filepath.Join(info.Cwd, filepath.FromSlash(path)))
	local := newRemoteTestTransport()
	localConn := a.Connect(context.Background(), local, true)
	t.Cleanup(localConn.Close)
	input := map[string]any{"target": map[string]any{"sessionId": id}, "draft": map[string]any{"text": "reused", "files": []any{map[string]any{"name": "photo.png", "uri": uri}}}}
	if reply := uploadRPC(t, local, "_monkeyai/draft/set", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	reply := uploadRPC(t, wire, "_monkeyai/drafts", map[string]any{})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var book store.DraftBook
	if err := json.Unmarshal(reply.Result, &book); err != nil {
		t.Fatal(err)
	}
	file := book.Sessions[id].Files[0]
	if file.FileRef == nil || file.FileRef.Identity != auth.Authority().Identity() || file.FileRef.SessionID != id || file.FileRef.Path != path {
		t.Fatalf("remote draft: %+v", file)
	}
	// URI 只是展示字段，本机投影必须从已验证的引用重新生成。
	input["draft"] = map[string]any{"text": "reused", "files": []any{map[string]any{"name": file.Name, "uri": "file:///not-the-source.png", "fileRef": file.FileRef}}}
	if reply := uploadRPC(t, wire, "_monkeyai/draft/set", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	stored, err := store.Drafts(a.opts.ProfileDir)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := json.Marshal(stored)
	native := localDraftFiles(stored, auth.Authority().Identity(), a.store.Get).Sessions[id].Files[0]
	if native.URI != uri || native.FileRef != nil {
		t.Fatalf("local draft: %+v", native)
	}
	after, _ := json.Marshal(stored)
	if string(before) != string(after) {
		t.Fatal("local response mutated stored draft")
	}
	foreign := auth.Authority().Identity()
	foreign.MachineID = uuid.NewString()
	if localDraftFiles(stored, foreign, a.store.Get).Sessions[id].Files[0].FileRef == nil {
		t.Fatal("foreign reference became local path")
	}
	reply = uploadRPC(t, wire, "_monkeyai/drafts", map[string]any{})
	refs := projectedRefs(t, reply.Result)
	if len(refs) != 1 || refs[0] != *file.FileRef {
		t.Fatalf("reference lost on reload: %s", reply.Result)
	}
}
