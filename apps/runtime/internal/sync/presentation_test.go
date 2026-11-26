/**
 * [INPUT]: 依赖 ResourceSync、控制面 HTTP 测试夹具与本机图片缓存目录。
 * [OUTPUT]: 验证目录的多语言、标签与头像字段，专家/连接器标签目录，以及取图并发、排队取消、图片缓存与跨设备版本核对。
 * [POS]: sync 展示字段与资源图片的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

// 1×1 PNG
var tinyPNG, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

func TestCatalogRowsCarryLocalizedTextTagsAndImagePaths(t *testing.T) {
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/rules":
			catalogReply(w, "rules", []any{map[string]any{"id": "rule", "name": "Policy", "content": "x", "sha256": "v1", "required": false, "ownership_type": "system",
				"name_i18n": map[string]any{"zh-CN": "规范"}, "description_i18n": map[string]any{"en": "Team policy", "zh-CN": 3}}})
		case "/api/v1/experts":
			catalogReply(w, "experts", []any{
				map[string]any{"id": "writer", "name": "Writer", "description": "Writes", "version": "v1", "available": true, "issues": []any{}, "ownership_type": "system",
					"name_i18n": map[string]any{"zh-CN": "写作助手"}, "avatar_path": "/api/v1/experts/writer/avatar?v=1",
					"tags": []any{map[string]any{"id": "t1", "name": "Docs"}, map[string]any{"id": "t1", "name": "Dup"}, map[string]any{"name": "No id"}}},
				// 展示字段坏了不能连累整行
				map[string]any{"id": "broken", "name": "Broken", "version": "v1", "available": true, "issues": []any{}, "name_i18n": []any{"x"}, "avatar_path": "https://elsewhere/a.png", "tags": "nope"},
				// 服务端专家列表里没有头像就是 null：正常情况，不上报
				map[string]any{"id": "plain", "name": "Plain", "version": "v1", "available": true, "issues": []any{}, "avatar_path": nil},
			})
		case "/api/v1/connectors":
			catalogReply(w, "connectors", []any{map[string]any{"id": "docs", "name": "Docs", "authorization_mode": "none", "capabilities": []any{"catalog"},
				"name_i18n": map[string]any{"zh-CN": "文档", "bad key": "x"}, "icon_path": "//evil/icon", "tags": []any{map[string]any{"id": "c1", "name": "Office"}}}})
		default:
			w.WriteHeader(404)
		}
	})
	r := managedResources(t, t.TempDir(), api)
	refreshResources(t, r, "rules", "experts", "connectors")
	rules := r.ServerRules()
	if len(rules) != 1 || !reflect.DeepEqual(rules[0].NameI18n, controlplane.Localized{"zh-CN": "规范"}) || !reflect.DeepEqual(rules[0].DescriptionI18n, controlplane.Localized{"en": "Team policy"}) {
		t.Fatalf("rules=%+v", rules)
	}
	experts := r.ServerExperts()
	if len(experts) != 3 {
		t.Fatalf("a malformed display field dropped an expert: %+v", experts)
	}
	writer, broken, plain := experts[0], experts[1], experts[2]
	r.mu.Lock()
	reported := []string{}
	for key := range r.reported {
		reported = append(reported, key)
	}
	r.mu.Unlock()
	for _, key := range reported {
		if strings.Contains(key, "experts avatar_path plain") {
			t.Fatalf("a null avatar is not a catalog problem: %q", key)
		}
	}
	if plain.AvatarPath != "" || !slices.ContainsFunc(reported, func(key string) bool { return strings.Contains(key, "experts avatar_path broken") }) {
		t.Fatalf("plain=%+v reported=%v", plain, reported)
	}
	if writer.AvatarPath != "/api/v1/experts/writer/avatar?v=1" || !reflect.DeepEqual(writer.Tags, []Tag{{ID: "t1", Name: "Docs"}}) || writer.NameI18n["zh-CN"] != "写作助手" {
		t.Fatalf("writer=%+v", writer)
	}
	if broken.AvatarPath != "" || broken.NameI18n != nil || len(broken.Tags) != 0 {
		t.Fatalf("broken display fields leaked: %+v", broken)
	}
	display := ExpertDisplay(writer)
	if display["avatar_path"] != writer.AvatarPath || display["name_i18n"] == nil || display["description_i18n"] != nil {
		t.Fatalf("display=%v", display)
	}
	if len(ExpertDisplay(broken)) != 0 {
		t.Fatal("empty display fields must be omitted")
	}
	connectors := r.Connectors()
	if len(connectors) != 1 || !reflect.DeepEqual(connectors[0]["name_i18n"], map[string]any{"zh-CN": "文档"}) || connectors[0]["icon_path"] != nil {
		t.Fatalf("connector=%v", connectors)
	}
	if !reflect.DeepEqual(connectors[0]["tags"], []any{map[string]any{"id": "c1", "name": "Office"}}) {
		t.Fatalf("connector tags=%v", connectors[0]["tags"])
	}
}

func TestExpertAndConnectorTagDirectoriesUseTheirOwnEndpointsAndETags(t *testing.T) {
	var calls atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/api/v1/experts/tags":
			if r.Header.Get("If-None-Match") == `"e1"` {
				w.WriteHeader(304)
				return
			}
			w.Header().Set("ETag", `"e1"`)
			_, _ = w.Write([]byte(`{"version":"e1","tags":[{"id":"a","name":"Writing"},{"id":"a","name":"Dup"},{"id":"","name":"x"}]}`))
		case "/api/v1/connectors/tags":
			_, _ = w.Write([]byte(`{"version":"c1","tags":[{"id":"b","name":"Office"}]}`))
		default:
			w.WriteHeader(404)
		}
	})
	r := managedResources(t, t.TempDir(), api)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	experts, err := r.Tags(ctx, "experts")
	if err != nil || !reflect.DeepEqual(experts["tags"], []any{map[string]any{"id": "a", "name": "Writing"}}) {
		t.Fatalf("experts=%v err=%v", experts, err)
	}
	again, err := r.Tags(ctx, "experts")
	if err != nil || !reflect.DeepEqual(again, experts) {
		t.Fatalf("304 lost the cached tags: %v %v", again, err)
	}
	connectors, err := r.Tags(ctx, "connectors")
	if err != nil || connectors["version"] != "c1" {
		t.Fatalf("connectors=%v err=%v", connectors, err)
	}
	if _, err := r.Tags(ctx, "skills"); err == nil {
		t.Fatal("a 404 skill tag directory must fail instead of returning another kind's tags")
	}
	if _, err := r.Tags(ctx, "rules"); err == nil {
		t.Fatal("rules have no tag directory")
	}
}

func TestResourceImageReadsOnlyCatalogPathsAndCaches(t *testing.T) {
	var hits atomic.Int32
	var body atomic.Value
	body.Store(tinyPNG)
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/experts":
			catalogReply(w, "experts", []any{
				map[string]any{"id": "writer", "name": "Writer", "version": "v1", "available": true, "issues": []any{}, "avatar_path": "/api/v1/experts/writer/avatar?v=1"},
				map[string]any{"id": "plain", "name": "Plain", "version": "v1", "available": true, "issues": []any{}},
			})
		case r.URL.Path == "/api/v1/connectors":
			catalogReply(w, "connectors", []any{map[string]any{"id": "docs", "name": "Docs", "authorization_mode": "none", "capabilities": []any{"catalog"}, "icon_path": "/api/v1/connectors/docs/icon?v=2"}})
		case strings.HasSuffix(r.URL.Path, "/avatar") || strings.HasSuffix(r.URL.Path, "/icon"):
			hits.Add(1)
			if !strings.HasPrefix(r.Header.Get("Accept"), "image/") {
				t.Errorf("image request Accept=%q", r.Header.Get("Accept"))
			}
			_, _ = w.Write(body.Load().([]byte))
		default:
			w.WriteHeader(404)
		}
	})
	root := t.TempDir()
	r := managedResources(t, root, api)
	refreshResources(t, r, "experts", "connectors")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	want := "data:image/png;base64," + base64.StdEncoding.EncodeToString(tinyPNG)
	for _, item := range [][2]string{{"expert", "writer"}, {"connector", "docs"}, {"expert", "writer"}} {
		image, err := r.ResourceImage(ctx, item[0], item[1], "")
		if err != nil || image["dataUrl"] != want || image["path"] == "" {
			t.Fatalf("%v: %v %v", item, image, err)
		}
	}
	if hits.Load() != 2 {
		t.Fatalf("memory cache missed: %d fetches", hits.Load())
	}
	for _, item := range [][2]string{{"expert", "plain"}, {"expert", "ghost"}, {"connector", "writer"}, {"skill", "docs"}} {
		if _, err := r.ResourceImage(ctx, item[0], item[1], ""); err == nil || err.Error() != "resource_image_unavailable" {
			t.Fatalf("%v: %v", item, err)
		}
	}
	// 重启后先读磁盘缓存，不再请求服务端
	restarted := managedResources(t, root, api)
	refreshResources(t, restarted, "experts", "connectors")
	before := hits.Load()
	if image, err := restarted.ResourceImage(ctx, "expert", "writer", ""); err != nil || image["dataUrl"] != want || image["path"] != "/api/v1/experts/writer/avatar?v=1" || hits.Load() != before {
		t.Fatalf("disk cache: %v %v fetches=%d", image, err, hits.Load()-before)
	}
	// 新的路径（换了头像）不读旧缓存；非图片与超限内容都拒绝
	fresh := managedResources(t, t.TempDir(), api)
	refreshResources(t, fresh, "experts", "connectors")
	body.Store([]byte("<html>login</html>"))
	if _, err := fresh.ResourceImage(ctx, "expert", "writer", ""); err == nil || err.Error() != "resource_image_invalid" {
		t.Fatalf("non-image accepted: %v", err)
	}
	body.Store(append(append([]byte{}, tinyPNG...), bytes.Repeat([]byte{0}, maxImageBytes)...))
	if _, err := fresh.ResourceImage(ctx, "connector", "docs", ""); err == nil || err.Error() != "resource_image_invalid" {
		t.Fatalf("oversized image accepted: %v", err)
	}
}

func TestResourceImageChecksWorkbenchVersionAgainstAccountCatalog(t *testing.T) {
	const path = "/api/v1/experts/writer/avatar"
	var version, catalogs, images atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/api/v1/experts":
			catalogs.Add(1)
			v := fmt.Sprint(version.Load())
			catalogReply(w, "experts", []any{map[string]any{"id": "writer", "name": "Writer", "version": v, "available": true, "issues": []any{}, "avatar_path": path + "?v=" + v}})
		case path:
			images.Add(1)
			_, _ = w.Write(tinyPNG)
		default:
			t.Errorf("unexpected account request %s", req.URL)
			http.NotFound(w, req)
		}
	})
	r := managedResources(t, t.TempDir(), api)
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := r.ResourceImage(cancelled, "expert", "writer", path+"?v=1"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled catalog lookup: %v", err)
	}
	r.mu.Lock()
	refreshing := len(r.refreshing)
	r.mu.Unlock()
	if refreshing != 0 || catalogs.Load() != 0 {
		t.Fatal("cancelled image lookup started a catalog refresh")
	}
	for _, v := range []int32{1, 1, 2} {
		version.Store(v)
		want := fmt.Sprintf("%s?v=%d", path, v)
		image, err := r.ResourceImage(t.Context(), "expert", "writer", want)
		if err != nil || image["path"] != want || catalogs.Load() != v || images.Load() != v {
			t.Fatalf("version %d: image=%v err=%v catalogs=%d images=%d", v, image, err, catalogs.Load(), images.Load())
		}
	}
	if _, err := r.ResourceImage(t.Context(), "expert", "writer", "/other"); err != errImageUnavailable || images.Load() != 2 {
		t.Fatalf("unconfirmed path: err=%v images=%d", err, images.Load())
	}
}

func TestResourceImageLimitsColdDownloads(t *testing.T) {
	const count = 28
	started := make(chan string, count+2)
	release := make(chan struct{})
	var hits, active atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, req *http.Request) {
		hits.Add(1)
		n := active.Add(1)
		defer active.Add(-1)
		if n > maxImageDownloads {
			t.Errorf("active downloads=%d exceed limit=%d", n, maxImageDownloads)
		}
		started <- req.URL.Path
		select {
		case <-release:
			_, _ = w.Write(tinyPNG)
		case <-req.Context().Done():
		}
	})
	r := managedResources(t, t.TempDir(), api)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	results := make(chan error, count+1)
	read := func(i int) {
		_, err := r.resourceImage(ctx, fmt.Sprintf("/image/%d?v=1", i))
		results <- err
	}
	for i := range maxImageDownloads {
		go read(i)
	}
	for range maxImageDownloads {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal("image slots did not fill")
		}
	}
	for i := maxImageDownloads; i < count; i++ {
		go read(i)
	}
	go read(0)
	// 队列已满，取消最后一个等候者应当移除该路径；放行后不会再发出它的 GET。
	queued, stop := context.WithTimeout(ctx, 50*time.Millisecond)
	_, err := r.resourceImage(queued, "/cancelled")
	stop()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued image returned %v", err)
	}
	unblock()
	for range count + 1 {
		select {
		case err := <-results:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("image queue did not drain")
		}
	}
	if hits.Load() != count {
		t.Fatalf("GETs=%d, want %d distinct images", hits.Load(), count)
	}
}

func TestResourceImageCachesOnlyVersionedPathsOnDiskWithinAByteBudget(t *testing.T) {
	var hits atomic.Int32
	// 接近上限的"头像"：PNG 头加填充，几张就能超过内存字节上限
	large := append(append([]byte{}, tinyPNG...), bytes.Repeat([]byte{0}, maxImageBytes-len(tinyPNG)-1024)...)
	connectors := []any{map[string]any{"id": "plain", "name": "Plain", "authorization_mode": "none", "capabilities": []any{"catalog"}, "icon_path": "/api/v1/connectors/plain/icon"}}
	for i := range 8 {
		connectors = append(connectors, map[string]any{"id": fmt.Sprintf("big%d", i), "name": "Big", "authorization_mode": "none", "capabilities": []any{"catalog"}, "icon_path": fmt.Sprintf("/api/v1/connectors/big%d/icon?v=1", i)})
	}
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/connectors":
			catalogReply(w, "connectors", connectors)
		case r.URL.Path == "/api/v1/connectors/plain/icon":
			hits.Add(1)
			_, _ = w.Write(tinyPNG)
		case strings.HasSuffix(r.URL.Path, "/icon"):
			hits.Add(1)
			_, _ = w.Write(large)
		default:
			w.WriteHeader(404)
		}
	})
	root := t.TempDir()
	r := managedResources(t, root, api)
	refreshResources(t, r, "connectors")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for i := range 8 {
		if _, err := r.ResourceImage(ctx, "connector", fmt.Sprintf("big%d", i), ""); err != nil {
			t.Fatal(err)
		}
	}
	r.mu.Lock()
	cached, budget := len(r.images.entries), r.images.bytes
	r.mu.Unlock()
	if budget > maxImageMemoryBytes || cached >= 8 {
		t.Fatalf("memory cache holds %d images, %d bytes", cached, budget)
	}
	entries, err := os.ReadDir(imagesDir(root))
	if err != nil || len(entries) != 8 {
		t.Fatalf("versioned images on disk: %v %v", entries, err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".image-") {
			t.Fatalf("temporary file left behind: %s", entry.Name())
		}
	}
	// 没有 ?v= 摘要的路径不落盘：重启后重新读取，图换了才能看到
	if _, err := r.ResourceImage(ctx, "connector", "plain", ""); err != nil {
		t.Fatal(err)
	}
	restarted := managedResources(t, root, api)
	refreshResources(t, restarted, "connectors")
	before := hits.Load()
	if _, err := restarted.ResourceImage(ctx, "connector", "plain", ""); err != nil || hits.Load() != before+1 {
		t.Fatalf("unversioned image came from disk: err=%v fetches=%d", err, hits.Load()-before)
	}
	if _, err := restarted.ResourceImage(ctx, "connector", "big0", ""); err != nil || hits.Load() != before+1 {
		t.Fatalf("versioned image was not read from disk: err=%v fetches=%d", err, hits.Load()-before)
	}
}

func TestResourceImageReturnsCapturedVersionDuringCatalogRefresh(t *testing.T) {
	var version atomic.Int32
	version.Store(1)
	started, release := make(chan struct{}), make(chan struct{}, 1)
	defer close(release)
	api := packageAPI(t, func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/api/v1/experts" {
			catalogReply(w, "experts", []any{map[string]any{"id": "writer", "name": "Writer", "available": true, "issues": []any{}, "version": fmt.Sprint(version.Load()), "avatar_path": fmt.Sprintf("/api/v1/experts/writer/avatar?v=%d", version.Load())}})
			return
		}
		if req.URL.Query().Get("v") == "1" {
			close(started)
			select {
			case <-release:
			case <-req.Context().Done():
				return
			}
		}
		_, _ = w.Write(tinyPNG)
	})
	r := managedResources(t, t.TempDir(), api)
	refreshResources(t, r, "experts")
	old := make(chan map[string]any, 1)
	go func() { image, _ := r.ResourceImage(t.Context(), "expert", "writer", ""); old <- image }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("image request did not start")
	}
	version.Store(2)
	refreshResources(t, r, "experts")
	image, err := r.ResourceImage(t.Context(), "expert", "writer", "")
	if err != nil || image["path"] != "/api/v1/experts/writer/avatar?v=2" {
		t.Fatalf("new image: %v %v", image, err)
	}
	// 释放旧读取后核对旧路径；不能用刷新后的目录给在途结果标记版本。
	release <- struct{}{}
	select {
	case image = <-old:
		if image["path"] != "/api/v1/experts/writer/avatar?v=1" {
			t.Fatalf("old image: %v", image)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("old image request did not finish")
	}
}

func TestExpertSkillDisplayKeepsCommandNamesAndCarriesTitlesAndTranslations(t *testing.T) {
	command := "review"
	expert := ServerExpert{Manifest: &ExpertManifest{Skills: []AgentSkill{
		{ID: "a", Name: "Code review", CommandName: &command, NameI18n: controlplane.Localized{"zh-CN": "代码审查"}, DescriptionI18n: controlplane.Localized{"zh-CN": "审查改动"}},
		{ID: "b", Name: "notes"},
	}}}
	display := ExpertSkillDisplay(expert)
	want := map[string]any{"title": "Code review", "name_i18n": controlplane.Localized{"zh-CN": "代码审查"}, "description_i18n": controlplane.Localized{"zh-CN": "审查改动"}}
	if !reflect.DeepEqual(display["skill/server/a"], want) {
		t.Fatalf("display=%v", display["skill/server/a"])
	}
	if _, present := display["skill/server/b"]; present {
		t.Fatal("a skill whose name is its command and has no translations needs no display fields")
	}
	if len(ExpertSkillDisplay(ServerExpert{})) != 0 {
		t.Fatal("an expert without a manifest has no skill display fields")
	}
}
