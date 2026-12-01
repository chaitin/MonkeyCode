/**
 * [INPUT]: 依赖 ResourceSync 和技能包 HTTP 测试夹具。
 * [OUTPUT]: 验证目录缓存、按需准备、撤权和失效描述符重试。专家版本变化时丢弃在途旧清单，重试准备新版本。
 * [POS]: sync 资源目录与技能下载协作的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func managedResources(t *testing.T, root string, api *controlplane.API) *ResourceSync {
	t.Helper()
	r := NewResourceSync(ResourceOptions{ProfileDir: root, UserID: "owner", API: api})
	t.Cleanup(func() { r.Stop(); waitPackages(t, r.Packages(), func() bool { return r.Packages().running == 0 }) })
	return r
}
func refreshResources(t *testing.T, r *ResourceSync, kinds ...string) bool {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	changed := r.Refresh(ctx, kinds...)
	if ctx.Err() != nil {
		t.Fatal("catalog refresh did not finish")
	}
	return changed
}
func catalogReply(w http.ResponseWriter, kind string, rows []any) {
	_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", kind: rows})
}
func catalogSkill(body []byte) map[string]any {
	source := packageSource("review", body)
	return map[string]any{"id": "review", "name": "Review code", "description": "Review", "package_sha256": source.PackageSHA256, "download_path": source.DownloadPath, "ownership_type": "system"}
}

func TestExpertVersionChangesDuringPreparation(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started, release := make(chan struct{}), make(chan struct{})
	var updated atomic.Bool
	api := packageAPI(t, func(w http.ResponseWriter, req *http.Request) {
		version := "v1"
		if updated.Load() {
			version = "v2"
		}
		if req.URL.Path == "/api/v1/experts" {
			row := map[string]any{"id": "reviewer", "name": "Reviewer", "version": version, "available": true, "manifest_path": "/manifest/" + version}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": version, "experts": []any{row}})
			return
		}
		if req.URL.Path == "/manifest/v1" {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"expert_id": "reviewer", "version": version, "prompt": "Review", "skills": []any{}})
	})
	r := managedResources(t, t.TempDir(), api)
	done := make(chan error, 1)
	go func() { done <- r.EnsureExpert(ctx, "reviewer") }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("清单读取提前结束: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	updated.Store(true)
	refreshResources(t, r, "experts")
	close(release)
	if err := <-done; err == nil || err.Error() != "expert_version_changed" || r.ExpertPrepared("reviewer") {
		t.Fatalf("目录更新后沿用了旧清单或误报专家失效: %v", err)
	}
	if err := r.EnsureExpert(ctx, "reviewer"); err != nil || !r.ExpertPrepared("reviewer") {
		t.Fatalf("新版本未能重试: %v", err)
	}
}

func TestResourceRulesUseCompleteCachedDirectoryWhenOffline(t *testing.T) {
	var offline atomic.Bool
	rule := map[string]any{"id": "required", "name": "Team policy", "content": "Keep this rule", "sha256": "version-1", "required": true, "ownership_type": "system"}
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) {
		if offline.Load() {
			w.WriteHeader(503)
			return
		}
		catalogReply(w, "rules", []any{rule})
	})
	root := t.TempDir()
	first := managedResources(t, root, api)
	refreshResources(t, first, "rules")
	want := first.ServerRules()
	if len(want) != 1 || !first.RulesReady() || !want[0].Required {
		t.Fatalf("rules=%v", want)
	}
	first.Stop()
	offline.Store(true)
	restarted := managedResources(t, root, api)
	refreshResources(t, restarted, "rules")
	if !restarted.RulesReady() || !reflect.DeepEqual(restarted.ServerRules(), want) {
		t.Fatal("offline restart forgot required account rules")
	}
	if restarted.LastError() == "" {
		t.Fatal("offline refresh hid the network failure")
	}
	cold := managedResources(t, t.TempDir(), api)
	refreshResources(t, cold, "rules")
	if cold.RulesReady() {
		t.Fatal("a runtime with no rules cache must not claim that an unavailable directory is empty")
	}
}

func TestResourceRulesRejectLegacyPartialPageCache(t *testing.T) {
	root := t.TempDir()
	if err := store.WriteJSON(rulesCacheFile(root), map[string]any{"version": "old", "total_count": 101, "rules": []any{map[string]any{"id": "first", "name": "Incomplete"}}}); err != nil {
		t.Fatal(err)
	}
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) })
	r := managedResources(t, root, api)
	refreshResources(t, r, "rules")
	if r.RulesReady() || len(r.ServerRules()) != 0 {
		t.Fatal("a cache containing only the first page was treated as complete")
	}
}

func TestResourceCatalog304PreservesSelectionsAndNeverDownloadsUnselectedPackages(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	var catalogs, downloads atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/packages/review" {
			downloads.Add(1)
			_, _ = w.Write(body)
			return
		}
		if r.URL.Path != "/api/v1/skills" {
			t.Errorf("unexpected path %s", r.URL)
			w.WriteHeader(404)
			return
		}
		if catalogs.Add(1) > 1 {
			if r.Header.Get("If-None-Match") != `"skills-v1"` {
				t.Error("missing catalog ETag")
			}
			w.WriteHeader(304)
			return
		}
		w.Header().Set("ETag", `"skills-v1"`)
		catalogReply(w, "skills", []any{catalogSkill(body)})
	})
	r := managedResources(t, t.TempDir(), api)
	if !refreshResources(t, r, "skills") {
		t.Fatal("initial catalog did not publish")
	}
	if refreshResources(t, r, "skills") {
		t.Fatal("unchanged catalog caused an execution revision change")
	}
	if downloads.Load() != 0 {
		t.Fatal("catalog refresh eagerly downloaded a skill")
	}
	if err := r.EnsureSkill(context.Background(), "review", 1); err != nil {
		t.Fatal(err)
	}
	if !r.SkillPrepared("review", nil) {
		t.Fatal("selected skill was not prepared")
	}
	before := r.ServerSkills()
	if refreshResources(t, r, "skills") {
		t.Fatal("304 invalidated a prepared skill")
	}
	if !reflect.DeepEqual(r.ServerSkills(), before) || !r.SkillPrepared("review", nil) || downloads.Load() != 1 {
		t.Fatal("304 changed the package or caused another download")
	}
}

func TestResourceCatalogFailureDoesNotConfirmRemovalOrAllowColdCacheCollection(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	var state atomic.Int32 // 0 present, 1 unavailable, 2 authoritatively empty
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/experts" {
			catalogReply(w, "experts", []any{})
			return
		}
		if state.Load() == 1 {
			w.WriteHeader(503)
			return
		}
		if r.URL.Path == "/packages/review" {
			_, _ = w.Write(body)
			return
		}
		rows := []any{}
		if state.Load() == 0 {
			rows = append(rows, catalogSkill(body))
		}
		catalogReply(w, "skills", rows)
	})
	root := t.TempDir()
	r := managedResources(t, root, api)
	refreshResources(t, r, "skills", "experts")
	if err := r.EnsureSkill(context.Background(), "review", 1); err != nil {
		t.Fatal(err)
	}
	path := *r.ServerSkills()[0].PackageDir
	state.Store(1)
	refreshResources(t, r, "skills")
	if r.SkillsConfirmed() || !r.SkillListed("review") || !r.SkillPrepared("review", nil) {
		t.Fatal("network failure was mistaken for removal")
	}
	r.Stop()
	cold := managedResources(t, root, api)
	refreshResources(t, cold, "skills", "experts")
	if cold.CanPrunePackages() {
		t.Fatal("failed initial skill catalog allowed cache collection")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("offline startup removed a cached package")
	}
	state.Store(2)
	refreshResources(t, cold, "skills")
	if !cold.SkillsConfirmed() || cold.SkillListed("review") || !cold.CanPrunePackages() {
		t.Fatal("authoritative empty catalog did not recover after failure")
	}
}

func TestResourcePreparationRefreshesAStaleDescriptorAndRetriesOnlySelectedSkill(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	var catalogs, failed, downloaded, unselected atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/skills":
			row := catalogSkill(body)
			if catalogs.Add(1) == 1 {
				row["download_path"] = "/expired"
			}
			other := catalogSkill(body)
			other["id"] = "other"
			other["download_path"] = "/unselected"
			catalogReply(w, "skills", []any{row, other})
		case "/expired":
			failed.Add(1)
			w.WriteHeader(404)
		case "/packages/review":
			downloaded.Add(1)
			_, _ = w.Write(body)
		case "/unselected":
			unselected.Add(1)
			_, _ = w.Write(body)
		default:
			t.Errorf("unexpected request %s", r.URL)
			w.WriteHeader(404)
		}
	})
	r := managedResources(t, t.TempDir(), api)
	refreshResources(t, r, "skills")
	if err := r.EnsureSkill(context.Background(), "review", 1); err != nil {
		t.Fatal(err)
	}
	if !r.SkillPrepared("review", nil) || r.SkillPrepared("other", nil) || catalogs.Load() != 2 || failed.Load() != 1 || downloaded.Load() != 1 || unselected.Load() != 0 {
		t.Fatalf("refresh=%d failed=%d downloaded=%d unselected=%d", catalogs.Load(), failed.Load(), downloaded.Load(), unselected.Load())
	}
}

func TestResourceRevocationDuringDownloadCannotBecomeReady(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	gate, release := packageGate(t)
	started := make(chan struct{})
	var revoked atomic.Bool
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/packages/review" {
			close(started)
			select {
			case <-gate:
				_, _ = w.Write(body)
			case <-r.Context().Done():
			}
			return
		}
		rows := []any{}
		if !revoked.Load() {
			rows = append(rows, catalogSkill(body))
		}
		catalogReply(w, "skills", rows)
	})
	r := managedResources(t, t.TempDir(), api)
	refreshResources(t, r, "skills")
	result := make(chan error, 1)
	go func() { result <- r.EnsureSkill(context.Background(), "review", 1) }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("download never started")
	}
	revoked.Store(true)
	refreshResources(t, r, "skills")
	release()
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("revoked skill prepared successfully")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("revoked request never finished")
	}
	if r.SkillPrepared("review", nil) || r.SkillListed("review") {
		t.Fatal("late download restored a revoked skill")
	}
	if got := r.SkillName("review"); got != "Review code" {
		t.Fatalf("removed skill lost its display name: %s", got)
	}
}

func TestResourceCatalogSkipsMalformedSkillsWithoutRelaxingChecksumValidation(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) {
		bad := catalogSkill(body)
		bad["id"] = "broken"
		bad["package_sha256"] = "bad checksum"
		catalogReply(w, "skills", []any{catalogSkill(body), bad})
	})
	r := managedResources(t, t.TempDir(), api)
	var warnings atomic.Int32
	r.o.Log = func(string) { warnings.Add(1) }
	refreshResources(t, r, "skills")
	refreshResources(t, r, "skills")
	if got := r.ServerSkills(); len(got) != 1 || got[0].Name != "Review code" {
		t.Fatalf("skills=%v", got)
	}
	if warnings.Load() != 1 {
		t.Fatalf("malformed row logged %d times", warnings.Load())
	}
}
