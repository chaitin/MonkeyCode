// [INPUT]: 依赖真实 ACP、会话存储、操作日志与隔离引擎。
// [OUTPUT]: 验证删除断线恢复、去重、损坏子会话的独立删除与非空工作区边界。
// [POS]: 删除操作的副作用回归；同时核对文件系统和引擎请求。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestDeleteUnreadableChildKeepsParent(t *testing.T) {
	a, _, gate, parent, wire, _ := queueOperationFixture(t)
	info, err := a.store.Get(parent)
	if err != nil || info == nil {
		t.Fatal("父会话未创建", err)
	}
	child := uuid.NewString()
	_, err = a.store.Create(&store.SessionInfo{ID: child, Parent: &store.Parent{SessionID: parent}, Cwd: info.Cwd, Status: "idle", CreatedAt: info.CreatedAt, UpdatedAt: info.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	a.store.Release(child)
	log := filepath.Join(a.opts.ProfileDir, "runtime", "sessions", child, "events.jsonl")
	if err := os.WriteFile(log, []byte{0, '\n'}, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := a.store.Prepare(child); err == nil {
		t.Fatal("损坏的子会话意外加载成功")
	}
	fileProjectionRPC(t, wire, "session/delete", map[string]any{"sessionId": child, "_meta": map[string]any{"operationId": uuid.NewString()}})
	if _, err := os.Stat(log); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("子会话目录仍存在", err)
	}
	if info, err := a.store.Get(parent); err != nil || info == nil {
		t.Fatal("删除子会话影响了父会话", err)
	}
	if _, err := os.Stat(gate + ".deletes"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("删除子会话向引擎发送了根会话删除请求", err)
	}
}

func TestIsNotEmptyUsesSystemError(t *testing.T) {
	directory := t.TempDir()
	if err := os.WriteFile(filepath.Join(directory, "keep.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	err := os.Remove(directory)
	if err == nil || !isNotEmpty(fmt.Errorf("remove workspace: %w", err)) {
		t.Fatalf("nonempty directory error not recognized: %v", err)
	}
	for _, other := range []error{nil, os.ErrPermission, os.ErrNotExist, errors.New("directory not empty"), errors.New("file exists")} {
		if isNotEmpty(other) {
			t.Errorf("unrelated error treated as nonempty directory: %v", other)
		}
	}
}

func TestDeleteReceiptSurvivesLostResponseAndSessionRemoval(t *testing.T) {
	a, authorization, gate, id, wire, controller := queueOperationFixture(t)
	stored, err := a.store.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	artifact := filepath.Join(stored.Cwd, "kept.txt")
	if err := os.WriteFile(artifact, []byte("keep workspace files"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(gate+".pause-delete", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	opID := uuid.NewString()
	input := map[string]any{"sessionId": id, "_meta": map[string]any{"operationId": opID}}
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 41, "method": "session/delete", "params": input})
	wire.in <- request
	waitQueueCondition(t, func() bool { _, err := os.Stat(gate + ".deletes"); return err == nil })
	controller.Close()
	if err := os.WriteFile(gate+".release-delete", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	waitQueueCondition(t, func() bool {
		record, err := a.operations.Get(authorization.Authority().Identity(), opID)
		return err == nil && record.State == operation.Completed
	})
	if record, err := a.store.Get(id); err != nil || record != nil {
		t.Fatalf("session still exists: %+v %v", record, err)
	}
	if _, err := os.Stat(artifact); err != nil {
		t.Fatal("ordinary deletion removed workspace content", err)
	}
	second := newRemoteTestTransport()
	reconnected, err := a.ConnectRemote(context.Background(), second, authorization)
	if err != nil {
		t.Fatal(err)
	}
	defer reconnected.Close()
	second.in <- request
	if reply := operationReply(t, second); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	data, err := os.ReadFile(gate + ".deletes")
	if err != nil || string(data) != id+"\n" {
		t.Fatalf("delete replayed: %s %v", data, err)
	}
	query, err := a.operations.Get(authorization.Authority().Identity(), opID)
	if err != nil || query.SessionID != id || query.State != operation.Completed {
		t.Fatalf("deleted result lost: %+v %v", query, err)
	}
}

func TestTrackedDeletionPreservesMetadataWhenEngineRejectsIt(t *testing.T) {
	a, authorization, gate, id, wire, _ := queueOperationFixture(t)
	if err := os.WriteFile(gate+".reject-delete", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	opID := uuid.NewString()
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 42, "method": "session/delete", "params": map[string]any{"sessionId": id, "_meta": map[string]any{"operationId": opID, "deleteWorkspace": true}}})
	for range 2 {
		wire.in <- request
		if reply := operationReply(t, wire); reply.Error == nil {
			t.Fatal("failed deletion acknowledged")
		}
	}
	if saved, err := a.store.Get(id); err != nil || saved == nil {
		t.Fatalf("metadata lost after rejected delete: %+v %v", saved, err)
	}
	record, err := a.operations.Get(authorization.Authority().Identity(), opID)
	if err != nil || record.State != operation.Failed {
		t.Fatalf("failure not retained: %+v %v", record, err)
	}
	data, err := os.ReadFile(gate + ".deletes")
	if err != nil || string(data) != id+"\n" {
		t.Fatalf("failed operation reran: %s %v", data, err)
	}
}

func TestTrackedBatchDeletionRetainsItsResultAndRequestedWorkspaceRemoval(t *testing.T) {
	a, authorization, _, id, wire, _ := queueOperationFixture(t)
	stored, err := a.store.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stored.Cwd, "remove.txt"), []byte("remove"), 0o600); err != nil {
		t.Fatal(err)
	}
	opID := uuid.NewString()
	params := map[string]any{"sessionIds": []string{id}, "deleteWorkspace": true, "_meta": map[string]any{"operationId": opID}}
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 43, "method": "_monkeyai/sessions/delete", "params": params})
	for range 2 {
		wire.in <- request
		reply := operationReply(t, wire)
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		var result struct {
			Deleted []string `json:"deleted"`
			Failed  []any    `json:"failed"`
		}
		if json.Unmarshal(reply.Result, &result) != nil || len(result.Deleted) != 1 || result.Deleted[0] != id || len(result.Failed) != 0 {
			t.Fatalf("wrong batch result: %s", reply.Result)
		}
	}
	if _, err := os.Stat(stored.Cwd); !os.IsNotExist(err) {
		t.Fatalf("workspace remains: %v", err)
	}
	if record, err := a.operations.Get(authorization.Authority().Identity(), opID); err != nil || record.State != operation.Completed {
		t.Fatalf("batch receipt: %+v %v", record, err)
	}
	if err := a.deleteSessionWithResult(context.Background(), id, true, true); err != nil {
		t.Fatal("already removed session was not idempotent", err)
	}
}

func TestUnconfirmedEngineDeletionDoesNotReplay(t *testing.T) {
	a, authorization, gate, id, wire, _ := queueOperationFixture(t)
	if err := os.WriteFile(gate+".crash-delete", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	opID := uuid.NewString()
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 44, "method": "session/delete", "params": map[string]any{"sessionId": id, "_meta": map[string]any{"operationId": opID}}})
	for range 2 {
		wire.in <- request
		if reply := operationReply(t, wire); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "outcome_unknown" {
			t.Fatalf("uncertain deletion: %+v", reply.Error)
		}
	}
	if result, err := a.operations.Get(authorization.Authority().Identity(), opID); err != nil || result.State != operation.Unknown {
		t.Fatalf("lost unknown result: %+v %v", result, err)
	}
	data, err := os.ReadFile(gate + ".deletes")
	if err != nil || string(data) != id+"\n" {
		t.Fatalf("deletion repeated: %s %v", data, err)
	}
}
