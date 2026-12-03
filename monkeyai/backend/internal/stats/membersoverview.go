package stats

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/jackc/pgx/v5"
)

func (s *Service) membersOverview(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	block, ok := readBlock(w, r, "activity", "depth")
	if !ok {
		return
	}
	days := 0
	if q := r.URL.Query(); len(q) != 0 {
		if len(q) != 1 || len(q["days"]) != 1 || !oneOf(q.Get("days"), "1", "7", "30", "90") {
			resource.Fail(r.Context(), w, resource.Invalid("时间范围只支持近 24 小时、7 天、30 天或 90 天"))
			return
		}
		days, _ = strconv.Atoi(q.Get("days"))
	}
	now := s.now().UTC()
	local := now.In(time.FixedZone("Asia/Shanghai", 8*3600))
	start := time.Date(local.Year(), local.Month(), local.Day()-days+1, 0, 0, 0, 0, local.Location())
	depthFrom := start
	if days == 1 {
		start = now.Add(-24 * time.Hour)
		depthFrom = start
	} else if days == 0 {
		start = time.Date(local.Year(), local.Month(), local.Day()-89, 0, 0, 0, 0, local.Location())
		depthFrom = now.Add(-168 * time.Hour)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer rollbackStats(ctx, tx, "members_overview")
	queries := sqlc.New(tx)
	out, err := resource.DecodeObject(queries.ReportingMembersOverview(ctx, sqlc.ReportingMembersOverviewParams{Block: block, At: now, VisibleUsers: scope.IDs(), FromTime: start, DepthFrom: depthFrom, Hourly: days == 1}))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if days > 0 && block != "depth" {
		prior, err := resource.DecodeObject(queries.OverviewPreviousActivity(ctx, sqlc.OverviewPreviousActivityParams{FromTime: start.AddDate(0, 0, -days), UntilTime: now.AddDate(0, 0, -days), VisibleUsers: scope.IDs()}))
		if err != nil {
			resource.Fail(ctx, w, err)
			return
		}
		out["previous_activity"] = prior
	}
	resource.JSON(r.Context(), w, http.StatusOK, out)
}
