// [INPUT]: 依赖真实 ACP、设备授权、操作日志与工作区附件。
// [OUTPUT]: 验证旧文件复用、权限边界、独立副本和响应重试后的去重。
// [POS]: 远程消息附件回归；直接检查磁盘字节和队列归属。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestRemoteReusedAttachmentsOwnCopiesAndRetryWithoutOriginal(t *testing.T) {
	a, auth, wire, id := uploadApp(t, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	info, _ := a.store.Get(id)
	path := "old-photo.png"
	original := filepath.Join(info.Cwd, path)
	data := []byte("old conversation attachment")
	if err := os.WriteFile(original, data, 0600); err != nil {
		t.Fatal(err)
	}
	ref := device.FileRef{Identity: auth.Authority().Identity(), SessionID: id, Path: path}
	if _, err := a.store.SetQueue(id, store.SessionQueue{Paused: true, Messages: []store.QueuedMessage{{ID: "waiting", Text: "keep paused", Attachments: []store.QueuedAttachment{}}}}); err != nil {
		t.Fatal(err)
	}
	input := queueInput(id, "add", "reuse", uuid.NewString())
	input["text"] = "again"
	attachments := []any{}
	// 超过八个附件仍只占一份消息复制预算，不会在第九个附件自锁。
	for i := 0; i < 32; i++ {
		attachments = append(attachments, map[string]any{"name": "old-photo.png", "fileRef": ref})
	}
	input["attachments"] = attachments
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error != nil {
		t.Fatalf("%v: %+v", reply.Error, reply.Error.Data)
	}
	queue, err := a.store.Queue(id)
	if err != nil || len(queue.Messages) != 2 || len(queue.Messages[1].Attachments) != 32 {
		t.Fatalf("queue: %+v %v", queue, err)
	}
	for _, file := range queue.Messages[1].Attachments {
		content, err := os.ReadFile(filepath.Join(info.Cwd, filepath.FromSlash(file.Path)))
		if err != nil || !bytes.Equal(content, data) || file.Path == path {
			t.Fatalf("copy: %+v %v", file, err)
		}
	}
	if err := os.Remove(original); err != nil {
		t.Fatal(err)
	}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	after, err := a.store.Queue(id)
	if err != nil || len(after.Messages) != 2 {
		t.Fatalf("duplicate enqueue: %+v %v", after, err)
	}
	missing := queueInput(id, "add", "missing", uuid.NewString())
	missing["text"] = "again"
	missing["attachments"] = []any{map[string]any{"name": "old-photo.png", "fileRef": ref}}
	failed := uploadRPC(t, wire, "_monkeyai/session/queue", missing)
	if failed.Error == nil {
		t.Fatal("missing source accepted")
	}
	if reason, ok := failed.Error.Data.(map[string]any); !ok || reason["reason"] != "file_unavailable" {
		t.Fatalf("wrong missing-file error: %#v", failed.Error)
	}
	if err := os.WriteFile(original, data, 0600); err != nil {
		t.Fatal(err)
	}
	if retry := uploadRPC(t, wire, "_monkeyai/session/queue", missing); retry.Error == nil {
		t.Fatal("failed operation was retried after source restoration")
	}
	if unchanged, _ := a.store.Queue(id); len(unchanged.Messages) != 2 {
		t.Fatalf("failed retry changed queue: %+v", unchanged)
	}
	if reply := uploadRPC(t, wire, "_monkeyai/session/queue", map[string]any{"sessionId": id, "action": "remove", "id": "reuse"}); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	for _, file := range queue.Messages[1].Attachments {
		if _, err := os.Stat(filepath.Join(info.Cwd, filepath.FromSlash(file.Path))); !os.IsNotExist(err) {
			t.Fatalf("queue copy not reclaimed: %v", err)
		}
	}
	if content, err := os.ReadFile(original); err != nil || !bytes.Equal(content, data) {
		t.Fatalf("removing queue entry removed original: %v", err)
	}
}

func TestRemoteAttachmentReferenceScopeAndReadPermission(t *testing.T) {
	for _, read := range []bool{true, false} {
		t.Run(map[bool]string{true: "read", false: "no-read"}[read], func(t *testing.T) {
			scopes := []string{access.SessionRead, access.SessionControl, access.FilesWrite}
			if read {
				scopes = append(scopes, access.FilesRead)
			}
			_, auth, wire, id := uploadApp(t, scopes...)
			base := device.FileRef{Identity: auth.Authority().Identity(), SessionID: id, Path: "old.txt"}
			refs := []device.FileRef{base, base, base, base}
			refs[0].MachineID = uuid.NewString()
			refs[1].ServerID = uuid.NewString()
			refs[2].UserID = uuid.NewString()
			refs[3].SessionID = "another"
			if !read {
				refs = append(refs, base)
			}
			for _, ref := range refs {
				input := queueInput(id, "add", uuid.NewString(), uuid.NewString())
				input["text"] = "again"
				input["attachments"] = []any{map[string]any{"name": "old.txt", "fileRef": ref}}
				reply := uploadRPC(t, wire, "_monkeyai/session/queue", input)
				if reply.Error == nil {
					t.Fatal("foreign reference accepted")
				}
				if data, ok := reply.Error.Data.(map[string]any); !ok || data["reason"] != "permission_denied" {
					t.Fatalf("scope result: %#v", reply.Error)
				}
			}
			var capabilities struct {
				AgentCapabilities struct {
					Meta struct {
						Uploads struct {
							FileReferences bool `json:"fileReferences"`
						} `json:"uploads"`
					} `json:"_meta"`
				} `json:"agentCapabilities"`
			}
			result := uploadRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1})
			if err := json.Unmarshal(result.Result, &capabilities); err != nil || capabilities.AgentCapabilities.Meta.Uploads.FileReferences != read {
				t.Fatalf("capability: %s %v", result.Result, err)
			}
		})
	}
}
