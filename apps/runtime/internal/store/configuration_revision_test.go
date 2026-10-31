// [INPUT]: 依赖真实会话状态补丁与磁盘重载。
// [OUTPUT]: 验证配置版本与业务状态版本独立，组合补丁只增加一次，列表在重启前后保留专家与配置版本。
// [POS]: 配置乐观锁的持久版本回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConfigurationRevisionChangesOnlyWithConfiguration(t *testing.T) {
	root := t.TempDir()
	disk, err := NewStore(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&SessionInfo{ID: "session", Cwd: t.TempDir(), CreatedAt: "2026-10-15T00:00:00Z", UpdatedAt: "2026-10-15T00:00:00Z", Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	info, err = disk.Live(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, patch := range []StatePatch{{"status": "running"}, {"title": "title"}} {
		if _, err := disk.SetState(info.ID, patch, false); err != nil {
			t.Fatal(err)
		}
	}
	if info.ConfigurationRevision != 0 {
		t.Fatal("ordinary state invalidated a configuration view")
	}
	patch := StatePatch{"mode": "plan", "model": "model", "mediaImageModelId": "image", "expertId": "writer"}
	if _, err := disk.SetState(info.ID, patch, false); err != nil {
		t.Fatal(err)
	}
	if _, present := patch["configurationRevision"]; present {
		t.Fatal("caller patch was mutated")
	}
	if info.ConfigurationRevision != 1 {
		t.Fatal("combined change incremented more than once")
	}
	checkList := func(current *Store) {
		t.Helper()
		list := current.List()
		if len(list) != 1 || list[0].ExpertID != "writer" || list[0].ConfigurationRevision != 1 {
			t.Fatalf("list lost current expert: %+v", list)
		}
	}
	checkList(disk)
	disk.Flush(info.ID)
	reopened, err := NewStore(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	checkList(reopened)
	loaded, err := reopened.Get(info.ID)
	if err != nil || loaded.ConfigurationRevision != 1 {
		t.Fatalf("reloaded: %+v %v", loaded, err)
	}
}

func TestConfigurationWriteReportsPersistenceFailure(t *testing.T) {
	reported := false
	disk, err := NewStore(t.TempDir(), func(_ string, _ error) { reported = true })
	if err != nil {
		t.Fatal(err)
	}
	_, err = disk.Create(&SessionInfo{ID: "session", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	path, _ := disk.path("session")
	meta := filepath.Join(path, "meta.json")
	if err := os.Remove(meta); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(meta, 0700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(meta); disk.FlushAll() })
	if _, err := disk.SetState("session", StatePatch{"mode": "plan"}, false); err == nil {
		t.Fatal("failed persistence reported a successful change")
	}
	if !reported {
		t.Fatal("missing persistence diagnostic")
	}
}
