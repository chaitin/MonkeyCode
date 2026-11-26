// [INPUT]: 依赖资源同步、HTTP 目录替身和真实文件替换失败。
// [OUTPUT]: 验证未变目录的通知合并、同步状态恢复与缓存写盘重试，以及含总数的旧规则缓存经保存和删除后仍能离线读取。
// [POS]: 规则离线目录与专家依赖缓存的持久化回归；不改变目录就绪语义。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestRuleReceiptsPreserveLegacyCacheCount(t *testing.T) {
	root := t.TempDir()
	original := map[string]any{"id": "original", "name": "已有规则", "content": "旧正文"}
	if err := store.WriteJSON(rulesCacheFile(root), map[string]any{"version": "v1", "total_count": 1, "rules": []any{original}}); err != nil {
		t.Fatal(err)
	}
	r := managedResources(t, root, nil)
	check := func(want int) {
		t.Helper()
		doc := readRulesCache(root)
		if doc == nil || doc["total_count"] != float64(want) {
			t.Fatalf("旧格式缓存无法重读，期望 %d 行，得到 %v", want, doc)
		}
	}
	const id = "b58af937-1fb8-4347-9ca0-e15519ea51c0"
	for _, revision := range []float64{1, 2} {
		r.PublishSavedRule(&controlplane.ResourceDetail{Resource: map[string]any{
			"id": id, "name": "新规则", "content": "正文", "revision": revision,
		}})
		check(2)
	}
	r.ForgetDeleted("rules", id)
	check(1)
}

func TestResourceRefreshNotifiesOnlyVisibleChanges(t *testing.T) {
	started := make(chan struct{}, 1)
	response := make(chan int, 1)
	api := packageAPI(t, func(w http.ResponseWriter, req *http.Request) {
		started <- struct{}{}
		select {
		case code := <-response:
			if code == http.StatusOK {
				w.Header().Set("ETag", `"rules-v1"`)
				catalogReply(w, "rules", []any{})
			} else {
				w.WriteHeader(code)
			}
		case <-req.Context().Done():
		}
	})
	r := managedResources(t, t.TempDir(), api)
	notified := make(chan struct{}, 1)
	r.OnStatus = func() { notified <- struct{}{} }
	refresh := func(code int, observe, wantNotice bool) {
		t.Helper()
		done := make(chan struct{})
		go func() { r.Refresh(t.Context(), "rules"); close(done) }()
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("directory request did not start")
		}
		if observe && r.Status()["rules"]["state"] != "syncing" {
			t.Fatal("in-flight directory must report syncing")
		}
		response <- code
		<-done
		if wantNotice {
			select {
			case <-notified:
			case <-time.After(3 * time.Second):
				t.Fatalf("missing completion notification for HTTP %d", code)
			}
		} else {
			select {
			case <-notified:
				t.Fatalf("redundant config notification for HTTP %d", code)
			case <-time.After(30 * time.Millisecond):
			}
		}
	}
	refresh(http.StatusOK, false, true)
	refresh(http.StatusNotModified, false, false)
	refresh(http.StatusNotModified, true, true)
	refresh(http.StatusForbidden, false, true)
	refresh(http.StatusForbidden, false, false)
	refresh(http.StatusNotModified, false, true)
}

func TestRuleCacheRetriesFailedWriteAfter304(t *testing.T) {
	var requests atomic.Int32
	rule := map[string]any{"id": "required", "name": "Team policy", "content": "Keep this rule", "sha256": "version-1", "required": true, "ownership_type": "system"}
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) > 1 {
			if r.Header.Get("If-None-Match") != `"rules-v1"` {
				t.Error("retry did not reuse the catalog ETag")
			}
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"rules-v1"`)
		catalogReply(w, "rules", []any{rule})
	})
	root := t.TempDir()
	r := managedResources(t, root, api)
	var logs []string
	r.o.Log = func(line string) { logs = append(logs, line) }
	path := rulesCacheFile(root)
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	refreshResources(t, r, "rules")
	if !r.RulesReady() || len(r.ServerRules()) != 1 {
		t.Fatal("cache write failure invalidated the successfully fetched directory")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	refreshResources(t, r, "rules")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("unchanged directory did not retry its failed cache write: %v", err)
	}
	var saved struct {
		Rules []map[string]any `json:"rules"`
	}
	if err := json.Unmarshal(data, &saved); err != nil || len(saved.Rules) != 1 || saved.Rules[0]["content"] != rule["content"] {
		t.Fatalf("wrong directory persisted: %s, %v", data, err)
	}
	if !strings.Contains(strings.Join(logs, "\n"), "rule directory cache write failed") {
		t.Fatalf("write failure was not logged: %v", logs)
	}
	old := time.Unix(1000, 0)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	refreshResources(t, r, "rules")
	info, err := os.Stat(path)
	if err != nil || !info.ModTime().Equal(old) {
		t.Fatalf("successful unchanged cache was rewritten: %v, %v", info, err)
	}
	if requests.Load() != 3 {
		t.Fatalf("unexpected refresh requests: %d", requests.Load())
	}
}

func TestExpertPackageCacheRetriesFailedWriteWithoutContentChange(t *testing.T) {
	root := t.TempDir()
	r := managedResources(t, root, nil)
	var logs []string
	r.o.Log = func(line string) { logs = append(logs, line) }
	wanted := []ExpertPackage{{ExpertID: "expert", AgentSkill: AgentSkill{ID: "skill", PackageSHA256: "version-1"}, PackageDir: "prepared-package"}}
	r.expertSkills = wanted
	path := expertPackagesFile(root)
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	save := func() { r.mu.Lock(); defer r.mu.Unlock(); r.saveExpertPackagesLocked() }
	save()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	save()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("same expert packages did not retry their failed cache write: %v", err)
	}
	var saved []ExpertPackage
	if err := json.Unmarshal(data, &saved); err != nil || !reflect.DeepEqual(saved, wanted) {
		t.Fatalf("wrong packages persisted: %s, %v", data, err)
	}
	if !strings.Contains(strings.Join(logs, "\n"), "expert package cache write failed") {
		t.Fatalf("write failure was not logged: %v", logs)
	}
	old := time.Unix(1000, 0)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		save()
	}
	info, err := os.Stat(path)
	if err != nil || !info.ModTime().Equal(old) {
		t.Fatalf("successful unchanged cache was rewritten: %v, %v", info, err)
	}
}
