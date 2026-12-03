package stats

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

func (s *Service) memberAnalysis(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	w.Header().Set("Cache-Control", "private, no-store")
	var id pgtype.UUID
	if err := id.Scan(chi.URLParam(r, "id")); err != nil || !id.Valid || id.Bytes == [16]byte{} {
		resource.Fail(r.Context(), w, resource.Invalid("用户 ID 无效"))
		return
	}
	days := 30
	if q := r.URL.Query(); len(q) != 0 {
		if len(q) != 1 || len(q["token_days"]) != 1 || !oneOf(q.Get("token_days"), "1", "7", "30", "90") {
			resource.Fail(r.Context(), w, resource.Invalid("Token 趋势仅支持近 24 小时、7 天、30 天或 90 天"))
			return
		}
		days, _ = strconv.Atoi(q.Get("token_days"))
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer rollbackStats(ctx, tx, "member_analysis")
	var groups []string
	if scope.IDs() != nil {
		err = tx.QueryRow(ctx, visibleGroups+`, selected(id) AS (SELECT id FROM visible WHERE $3='' OR id=nullif($3,'')::uuid UNION SELECT g.id FROM groups g JOIN selected p ON g.parent_id=p.id WHERE g.deleted_at IS NULL) SELECT ARRAY(SELECT id::text FROM selected)`, scope.Group() != "" && scope.Viewer() == "", scope.Viewer(), scope.Group()).Scan(&groups)
		if err != nil {
			resource.Fail(ctx, w, err)
			return
		}
	}
	now := s.now().UTC()
	local := now.In(time.FixedZone("Asia/Shanghai", 8*3600))
	from := time.Date(local.Year(), local.Month(), local.Day()-days+1, 0, 0, 0, 0, local.Location())
	if days == 1 {
		from = now.Add(-24 * time.Hour)
	}
	out, err := resource.DecodeObject(sqlc.New(tx).ReportingMemberAnalysis(ctx, sqlc.ReportingMemberAnalysisParams{
		UserID: id.String(), VisibleUsers: scope.IDs(), VisibleGroups: groups, At: now, TokenFrom: from, Hourly: days == 1,
	}))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, out)
}
