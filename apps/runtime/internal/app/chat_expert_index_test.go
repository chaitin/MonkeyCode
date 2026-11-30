package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func TestExpertSearchRankingAndPages(t *testing.T) {
	rows := []expertTextRow{{ID: "z", Names: controlplane.Localized{"zh-CN": "设计 海报"}}, {ID: "m", Description: "专做设计 海报"}, {ID: "a", Name: "设计", Description: "品牌海报"}, {ID: "b", Name: "只做设计"}}
	for i := 0; i < 30; i++ {
		rows = append(rows, expertTextRow{ID: fmt.Sprintf("v%02d", i), Name: "海报设计"})
	}
	x := newExpertTextIndex(rows)
	ids := []string{}
	cursor := ""
	for {
		p, err := x.page("设计 海报", "zh-CN", cursor)
		if err != nil || p.Total != 33 || len(p.Results) > 20 {
			t.Fatal(p, err)
		}
		for _, r := range p.Results {
			ids = append(ids, r["id"].(string))
		}
		cursor = p.NextCursor
		if cursor == "" {
			break
		}
		if len(ids) > 33 {
			t.Fatal("分页未结束")
		}
	}
	if len(ids) != 33 || !slices.Equal(ids[:3], []string{"z", "m", "a"}) || ids[32] != "v29" {
		t.Fatal(ids)
	}
	for i := 0; i < 30; i++ {
		if ids[3+i] != fmt.Sprintf("v%02d", i) {
			t.Fatal(ids)
		}
	}
	p, _ := x.page("设计 海报", "zh-CN", "")
	if _, err := x.page("其他", "zh-CN", p.NextCursor); err == nil {
		t.Fatal("跨查询翻页")
	}
	if _, err := x.page("设计 海报", "en", p.NextCursor); err == nil {
		t.Fatal("跨语言翻页")
	}
	copied := newExpertTextIndex(slices.Clone(rows))
	if _, err := copied.page("设计 海报", "zh-CN", p.NextCursor); err != nil {
		t.Fatal("未变化的目录不应中断翻页", err)
	}
	encoded, _ := json.Marshal(p)
	if expertDetailReceipt(string(encoded)) || !expertDetailReceipt(`{"id":"z","name":"设计 海报"}`) {
		t.Fatal("搜索页不应被当作详情回执")
	}
}

func TestExpertSearchRevocation(t *testing.T) {
	a, _ := configApp(t, access.SessionRead)
	var rev atomic.Int32
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/experts" {
			t.Errorf("不应访问编辑详情：%s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		v := rev.Load()
		rows := []any{}
		for i := 0; i < 25; i++ {
			if i == 0 && v != 0 {
				continue
			}
			name := "共享专家"
			if i == 1 && v != 0 {
				name = "评审员"
			}
			rows = append(rows, map[string]any{"id": fmt.Sprintf("expert-%02d", i), "name": name, "available": true, "version": "1", "ownership_type": "team"})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"version": fmt.Sprint(v), "experts": rows})
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	refresh := func() { a.resources.RefreshAfterMutation(t.Context(), []string{"experts"}) }
	refresh()
	call := func(args map[string]string) (any, error) {
		raw, _ := json.Marshal(args)
		return a.searchChatExperts(t.Context(), raw, "zh-CN", func() error { return nil })
	}
	v, err := call(map[string]string{"query": "共享专家"})
	if err != nil {
		t.Fatal(err)
	}
	p := v.(expertResultPage)
	if p.Total != 25 || p.NextCursor == "" || p.Results[0]["read_only"] != true {
		t.Fatal(p)
	}
	if _, err = call(map[string]string{"id": "expert-00"}); err != nil {
		t.Fatal(err)
	}
	rev.Add(1)
	refresh()
	if _, err = call(map[string]string{"query": "共享专家", "cursor": p.NextCursor}); err == nil {
		t.Fatal("撤权后旧页仍可用")
	}
	if _, err = call(map[string]string{"id": "expert-00"}); err == nil {
		t.Fatal("撤权后详情仍可读")
	}
	v, err = call(map[string]string{"query": "共享专家"})
	if err != nil || v.(expertResultPage).Total != 23 {
		t.Fatal(v, err)
	}
	v, err = call(map[string]string{"query": "评审员"})
	if err != nil || v.(expertResultPage).Total != 1 {
		t.Fatal("改名未生效", v, err)
	}
}

func BenchmarkExpertSearch(b *testing.B) {
	for _, n := range []int{1000, 10000} {
		rows := make([]expertTextRow, n)
		for i := range rows {
			name, desc := "会议专家", "梳理会议纪要与待办"
			if i%4 == 0 {
				name, desc = "平面设计师", "擅长海报与封面"
			}
			rows[i] = expertTextRow{ID: fmt.Sprintf("expert-%05d", i), Name: name, Description: desc}
		}
		b.Run(fmt.Sprintf("build/%d", n), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				newExpertTextIndex(rows)
			}
		})
		x := newExpertTextIndex(rows)
		b.Run(fmt.Sprintf("query/%d", n), func(b *testing.B) {
			samples := []int64{}
			b.ReportAllocs()
			for b.Loop() {
				start := time.Now()
				p, err := x.page("设计 海报", "zh-CN", "")
				samples = append(samples, time.Since(start).Nanoseconds())
				if err != nil || p.Total != n/4 {
					b.Fatal(p, err)
				}
			}
			slices.Sort(samples)
			b.ReportMetric(float64(samples[(len(samples)-1)*95/100])/1e6, "ms/p95")
		})
	}
}
