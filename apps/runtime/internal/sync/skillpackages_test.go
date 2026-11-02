/**
 * [INPUT]: 依赖 SkillPackages、ZIP 夹具和 HTTP 替身。
 * [OUTPUT]: 验证下载合并、授权隔离、包校验和缓存迁移；坏缓存不保留部分解码结果或 nil map。
 * [POS]: sync 技能包生命周期测试，并提供资源目录测试夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	gosync "sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const reviewManifest = "---\nname: review\ndescription: Review code\n---\nReview carefully.\n"

func TestPackageCacheRejectsNullAndPartiallyDecodedEntries(t *testing.T) {
	for _, data := range []string{"", "null", `{"good":{"version":"old"},"bad":7}`} {
		t.Run(data, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "index.json")
			if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
				t.Fatal(err)
			}
			cache := readCache(path)
			if cache == nil || len(cache) != 0 {
				t.Fatalf("invalid cache was not replaced with a usable empty map: %#v", cache)
			}
			cache["new"] = &cacheEntry{Version: "new"}
		})
	}
}

func packageZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	w := zip.NewWriter(&buffer)
	for name, content := range files {
		file, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}
func packageSource(id string, body []byte) PackageSource {
	hash := sha256.Sum256(body)
	return PackageSource{ID: id, Name: id, Category: "team", StorageID: id, ResourceID: "skill/server/" + id, PackageSHA256: hex.EncodeToString(hash[:]), DownloadPath: "/packages/" + id}
}
func privateSource(expert string, body []byte) PackageSource {
	source := packageSource("review", body)
	hash := sha256.Sum256([]byte(expert + "/review"))
	source.ExpertID, source.StorageID, source.ResourceID = expert, "expert-"+hex.EncodeToString(hash[:]), "expert/"+expert+"/review"
	return source
}
func waitPackages(t *testing.T, p *SkillPackages, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		p.mu.Lock()
		ok := condition()
		p.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("package workers did not reach the expected state")
}
func managedPackages(t *testing.T, root string, api *controlplane.API, valid func(PackageSource) bool) *SkillPackages {
	t.Helper()
	p := NewSkillPackages(root, api, valid)
	t.Cleanup(func() { p.Stop(); waitPackages(t, p, func() bool { return p.running == 0 }) })
	return p
}
func packageAPI(t *testing.T, handler http.HandlerFunc) *controlplane.API {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer package-token" {
			t.Error("package download missing OAuth")
		}
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "package-token", nil })
	t.Cleanup(api.Stop)
	return api
}
func ensurePackage(t *testing.T, p *SkillPackages, source PackageSource) PreparedPackage {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	got, err := p.Ensure(ctx, source, 1)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

type packageResult struct {
	value PreparedPackage
	err   error
}

func startPackage(p *SkillPackages, ctx context.Context, source PackageSource) <-chan packageResult {
	result := make(chan packageResult, 1)
	go func() { value, err := p.Ensure(ctx, source, 1); result <- packageResult{value, err} }()
	return result
}
func awaitPackage(t *testing.T, result <-chan packageResult) packageResult {
	t.Helper()
	select {
	case got := <-result:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal("package request did not finish")
		return packageResult{}
	}
}
func packageGate(t *testing.T) (<-chan struct{}, func()) {
	t.Helper()
	gate := make(chan struct{})
	var once gosync.Once
	release := func() { once.Do(func() { close(gate) }) }
	t.Cleanup(release)
	return gate, release
}

func TestSkillPackagesReusePublicAndIsolatedExpertCachesAfterRestart(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	var downloads atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { downloads.Add(1); _, _ = w.Write(body) })
	root := t.TempDir()
	p := managedPackages(t, root, api, func(PackageSource) bool { return true })
	sources := []PackageSource{packageSource("review", body), privateSource("first", body), privateSource("second", body)}
	var prepared []PreparedPackage
	for _, source := range sources {
		prepared = append(prepared, ensurePackage(t, p, source))
	}
	if prepared[0].Path == prepared[1].Path || prepared[1].Path == prepared[2].Path {
		t.Fatal("private skills shared a public or another expert's directory")
	}
	p.Stop()
	again := managedPackages(t, root, api, func(PackageSource) bool { return true })
	for i, source := range sources {
		if got := ensurePackage(t, again, source); got != prepared[i] {
			t.Fatalf("cached=%+v want=%+v", got, prepared[i])
		}
	}
	if downloads.Load() != 3 {
		t.Fatalf("restart redownloaded a cached package: %d downloads", downloads.Load())
	}
	if len(readCache(p.indexFile)) != 1 || len(readCache(p.expertIndexFile)) != 2 {
		t.Fatal("public and private cache indexes were mixed")
	}
}

func TestSkillPackagesShareDownloadAndCancelOnlyTheDepartingWaiter(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	gate, release := packageGate(t)
	var downloads atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		select {
		case <-gate:
			_, _ = w.Write(body)
		case <-r.Context().Done():
		}
	})
	p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
	source := packageSource("review", body)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	first := startPackage(p, ctx, source)
	second := startPackage(p, context.Background(), source)
	waitPackages(t, p, func() bool { e := p.entries[p.key(source)]; return e != nil && e.consumers == 2 })
	cancel()
	if got := awaitPackage(t, first); !errors.Is(got.err, context.Canceled) {
		t.Fatalf("cancelled waiter: %v", got.err)
	}
	release()
	if got := awaitPackage(t, second); got.err != nil || got.value.CommandName != "review" {
		t.Fatalf("remaining waiter: %+v", got)
	}
	ensurePackage(t, p, source)
	if downloads.Load() != 1 {
		t.Fatalf("coalesced request made %d downloads", downloads.Load())
	}
}

func TestSkillPackagesCancelLastWaiterAndAllowRetry(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	started, cancelled := make(chan struct{}), make(chan struct{})
	var downloads atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if downloads.Add(1) == 1 {
			close(started)
			<-r.Context().Done()
			close(cancelled)
			return
		}
		_, _ = w.Write(body)
	})
	p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
	source := packageSource("review", body)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := startPackage(p, ctx, source)
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("download never started")
	}
	cancel()
	awaitPackage(t, result)
	select {
	case <-cancelled:
	case <-time.After(5 * time.Second):
		t.Fatal("last waiter did not cancel HTTP request")
	}
	waitPackages(t, p, func() bool { return p.running == 0 })
	if p.Ready(source) {
		t.Fatal("cancelled download published ready")
	}
	ensurePackage(t, p, source)
	if downloads.Load() != 2 {
		t.Fatal("cancelled request was not retried once")
	}
}

func TestSkillPackagesRevokedDuringDownloadNeverPublish(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	gate, release := packageGate(t)
	started := make(chan struct{})
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		close(started)
		select {
		case <-gate:
			_, _ = w.Write(body)
		case <-r.Context().Done():
		}
	})
	var authorized atomic.Bool
	authorized.Store(true)
	p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return authorized.Load() })
	source := packageSource("review", body)
	result := startPackage(p, context.Background(), source)
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("download never started")
	}
	authorized.Store(false)
	release()
	if got := awaitPackage(t, result); got.err == nil || !strings.Contains(got.err.Error(), "skill_unavailable") {
		t.Fatalf("revocation result=%+v", got)
	}
	if p.Ready(source) || p.Cached(source) != nil {
		t.Fatal("revoked package became ready")
	}
	if _, err := os.Stat(p.path(source)); !os.IsNotExist(err) {
		t.Fatalf("revoked package was published: %v", err)
	}
}

func TestSkillPackageDownloadsAreBoundedAndStopReleasesQueuedWaiters(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	var active, maximum atomic.Int32
	api := packageAPI(t, func(_ http.ResponseWriter, r *http.Request) {
		n := active.Add(1)
		defer active.Add(-1)
		for old := maximum.Load(); n > old && !maximum.CompareAndSwap(old, n); old = maximum.Load() {
		}
		<-r.Context().Done()
	})
	p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
	var results []<-chan packageResult
	for i := 0; i < 8; i++ {
		results = append(results, startPackage(p, context.Background(), packageSource(fmt.Sprintf("skill-%d", i), body)))
	}
	waitPackages(t, p, func() bool { return p.running == 4 && len(p.queue) == 4 && active.Load() == 4 })
	p.Stop()
	for _, result := range results {
		if got := awaitPackage(t, result); got.err == nil {
			t.Fatal("stopped download succeeded")
		}
	}
	if maximum.Load() != 4 {
		t.Fatalf("max concurrent downloads=%d", maximum.Load())
	}
	if _, err := p.Ensure(context.Background(), packageSource("new", body), 1); err == nil {
		t.Fatal("stopped manager accepted new work")
	}
}

func TestSkillPackageCollectionForgetsOnlyTheCollectedVersion(t *testing.T) {
	first := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	second := packageZip(t, map[string]string{"SKILL.md": reviewManifest + "New version.\n"})
	var newer atomic.Bool
	var downloads atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) {
		downloads.Add(1)
		if newer.Load() {
			_, _ = w.Write(second)
		} else {
			_, _ = w.Write(first)
		}
	})
	root := t.TempDir()
	p := managedPackages(t, root, api, func(PackageSource) bool { return true })
	oldSource, newSource := packageSource("review", first), packageSource("review", second)
	old := ensurePackage(t, p, oldSource)
	newer.Store(true)
	current := ensurePackage(t, p, newSource)
	if err := p.ForgetPaths([]string{old.Path}); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(old.Path); err != nil {
		t.Fatal(err)
	}
	if p.Cached(oldSource) != nil || p.Ready(oldSource) || !p.Ready(newSource) {
		t.Fatal("collection retained old readiness or invalidated the new version")
	}
	p.Stop()
	again := managedPackages(t, root, api, func(PackageSource) bool { return true })
	if again.Cached(oldSource) != nil || ensurePackage(t, again, newSource) != current {
		t.Fatal("collection was not persisted")
	}
	newer.Store(false)
	ensurePackage(t, again, oldSource)
	if downloads.Load() != 3 {
		t.Fatalf("collected version did not prepare again: %d downloads", downloads.Load())
	}
}

func TestSkillPackageCollectionReportsIndexFailureBeforeFilesAreRemoved(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest})
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) })
	root := t.TempDir()
	p := managedPackages(t, root, api, func(PackageSource) bool { return true })
	source := packageSource("review", body)
	prepared := ensurePackage(t, p, source)
	p.Stop()
	p = managedPackages(t, root, api, func(PackageSource) bool { return true })
	// A directory at the destination makes atomic rename fail on Windows too.
	if err := os.Rename(p.indexFile, p.indexFile+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(p.indexFile, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := p.ForgetPaths([]string{prepared.Path}); err == nil {
		t.Fatal("collection ignored a failed index write")
	}
	if data, err := os.ReadFile(filepath.Join(prepared.Path, "SKILL.md")); err != nil || string(data) != reviewManifest {
		t.Fatalf("failed collection lost package: %s %v", data, err)
	}
	if err := os.Remove(p.indexFile); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(p.indexFile+".saved", p.indexFile); err != nil {
		t.Fatal(err)
	}
	if err := p.ForgetPaths([]string{prepared.Path}); err != nil {
		t.Fatal(err)
	}
}

func TestSkillPackagesMigrateLegacyPrivateCachesWithoutMovingLiveFiles(t *testing.T) {
	for _, unsafe := range []bool{false, true} {
		t.Run(fmt.Sprintf("symlink=%t", unsafe), func(t *testing.T) {
			if unsafe && runtime.GOOS == "windows" {
				t.Skip("symlinks require privileges on Windows")
			}
			body := packageZip(t, map[string]string{"SKILL.md": reviewManifest, "references/notes.md": "Bundled reference"})
			var downloads atomic.Int32
			api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { downloads.Add(1); _, _ = w.Write(body) })
			root := t.TempDir()
			p := managedPackages(t, root, api, func(PackageSource) bool { return true })
			source := privateSource("expert", body)
			legacy := p.legacyPath(source)
			if err := os.MkdirAll(filepath.Join(legacy, "references"), 0o700); err != nil {
				t.Fatal(err)
			}
			for name, content := range map[string]string{"SKILL.md": reviewManifest, "references/notes.md": "Bundled reference"} {
				if err := os.WriteFile(filepath.Join(legacy, name), []byte(content), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			external := filepath.Join(root, "private.txt")
			if unsafe {
				if err := os.WriteFile(external, []byte("do not copy"), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(external, filepath.Join(legacy, "linked.txt")); err != nil {
					t.Fatal(err)
				}
			}
			if err := store.WriteJSON(p.indexFile, map[string]*cacheEntry{p.key(source): {Version: source.PackageSHA256, CommandName: "review", Invokable: true, RelativePath: p.relative(legacy)}}); err != nil {
				t.Fatal(err)
			}
			p.Stop()
			p = managedPackages(t, root, api, func(PackageSource) bool { return true })
			prepared := ensurePackage(t, p, source)
			wantDownloads := int32(0)
			if unsafe {
				wantDownloads = 1
			}
			if downloads.Load() != wantDownloads {
				t.Fatalf("downloads=%d want=%d", downloads.Load(), wantDownloads)
			}
			if prepared.Path == legacy {
				t.Fatal("expert package was not migrated")
			}
			if data, err := os.ReadFile(filepath.Join(prepared.Path, "references", "notes.md")); err != nil || string(data) != "Bundled reference" {
				t.Fatalf("reference=%s err=%v", data, err)
			}
			if _, err := os.Stat(filepath.Join(legacy, "SKILL.md")); err != nil {
				t.Fatal("migration moved files still referenced by sessions")
			}
			if !reflect.DeepEqual(p.RetiredPaths(), []string{legacy}) {
				t.Fatalf("retired=%v", p.RetiredPaths())
			}
			if unsafe {
				if _, err := os.Lstat(filepath.Join(prepared.Path, "linked.txt")); !os.IsNotExist(err) {
					t.Fatal("unsafe legacy link copied")
				}
				if data, err := os.ReadFile(external); err != nil || string(data) != "do not copy" {
					t.Fatal("external file changed")
				}
			}
			if err := p.ForgetPaths([]string{legacy}); err != nil {
				t.Fatal(err)
			}
			if !p.Ready(source) || len(p.RetiredPaths()) != 0 {
				t.Fatal("collecting the legacy path invalidated its migrated version")
			}
		})
	}
}

func TestSkillPackagesRejectBadChecksumsAndUnsafeArchivesWithoutPublishing(t *testing.T) {
	for _, kind := range []string{"checksum", "traversal", "two-manifests", "outside-root"} {
		t.Run(kind, func(t *testing.T) {
			files := map[string]string{"SKILL.md": reviewManifest}
			switch kind {
			case "traversal":
				files["../escaped.txt"] = "escape"
			case "two-manifests":
				files = map[string]string{"first/SKILL.md": reviewManifest, "second/SKILL.md": reviewManifest}
			case "outside-root":
				files = map[string]string{"nested/SKILL.md": reviewManifest, "outside.txt": "outside"}
			}
			body := packageZip(t, files)
			api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) })
			p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
			source := packageSource("review", body)
			if kind == "checksum" {
				source.PackageSHA256 = strings.Repeat("0", 64)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := p.Ensure(ctx, source, 1); err == nil {
				t.Fatal("unsafe package accepted")
			}
			if p.Ready(source) || p.Cached(source) != nil {
				t.Fatal("failed package was cached")
			}
			if _, err := os.Stat(p.path(source)); !os.IsNotExist(err) {
				t.Fatal("failed package published files")
			}
			if leftovers, err := filepath.Glob(p.path(source) + ".tmp-*"); err != nil || len(leftovers) != 0 {
				t.Fatalf("partial downloads left behind: %v %v", leftovers, err)
			}
		})
	}
}
