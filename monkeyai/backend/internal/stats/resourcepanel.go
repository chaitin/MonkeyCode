package stats

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/jackc/pgx/v5"
	"net/http"
	"strings"
	"time"
)

func (s *Service) resourcePanel(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	block, ok := readBlock(w, r, "activity", "items")
	if !ok {
		return
	}
	start := time.Now()
	mark := func(name string, since time.Time) {
		w.Header().Add("Server-Timing", fmt.Sprintf("%s;dur=%.2f", name, float64(time.Since(since))/float64(time.Millisecond)))
	}
	w.Header().Set("Cache-Control", "private, no-store")
	q := r.URL.Query()
	kind := q.Get("kind")
	if kind == "" {
		kind = "skill"
	}
	days := 30
	switch q.Get("days") {
	case "1":
		days = 1
	case "7":
		days = 7
	case "90":
		days = 90
	case "", "30":
	default:
		mark("handler", start)
		resource.Fail(r.Context(), w, resource.Invalid("时间范围只支持近 24 小时、7 天、30 天或 90 天"))
		return
	}
	if !oneOf(kind, "skill", "expert", "connector", "knowledge_base", "rule") || len(q.Get("resource")) > 128 || len(q.Get("user")) > 256 {
		mark("handler", start)
		resource.Fail(r.Context(), w, resource.Invalid("无效的资源筛选条件"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	begin := time.Now()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	mark("db_begin", begin)
	if err != nil {
		mark("handler", start)
		resource.Fail(ctx, w, err)
		return
	}
	defer rollbackStats(ctx, tx, "resourcePanel")
	queries := sqlc.New(tx)
	enabled, err := queries.ReadNewReporting(ctx)
	if err != nil {
		mark("handler", start)
		resource.Fail(ctx, w, err)
		return
	}
	if !enabled {
		mark("handler", start)
		resource.JSON(ctx, w, 200, resource.Object{"enabled": false})
		return
	}
	if days >= 30 && (kind == "expert" || kind == "connector") {
		// Generic plans cannot prune the other resource branches using the bound kind.
		if _, err := tx.Exec(ctx, "SELECT set_config('plan_cache_mode','force_custom_plan',true), set_config('jit','off',true)"); err != nil {
			mark("handler", start)
			resource.Fail(ctx, w, err)
			return
		}
	}
	now := s.now().In(time.FixedZone("Asia/Shanghai", 8*3600))
	from := time.Date(now.Year(), now.Month(), now.Day()-days+1, 0, 0, 0, 0, now.Location())
	if days == 1 {
		from = now.Add(-24 * time.Hour)
	}
	queryStart := time.Now()
	data, err := queries.ResourcePanel(ctx, sqlc.ResourcePanelParams{Block: block, Hourly: days == 1, VisibleUsers: scope.IDs(), FromTime: from, UntilTime: now, PreviousFrom: from.AddDate(0, 0, -days), PreviousUntil: now.AddDate(0, 0, -days), Kind: kind, Member: strings.TrimSpace(q.Get("user")), Selected: q.Get("resource")})
	mark("panel_query", queryStart)
	mark("handler", start)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, 200, json.RawMessage(data))
}
