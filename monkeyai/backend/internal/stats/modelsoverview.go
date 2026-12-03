package stats

import (
	"context"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/jackc/pgx/v5"
)

func (s *Service) modelsOverview(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	block, ok := readBlock(w, r, "usage", "quality", "distribution")
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if r.URL.RawQuery != "" {
		resource.Fail(r.Context(), w, resource.Invalid("模型总览不支持查询参数"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer rollbackStats(ctx, tx, "models_overview")
	out, err := resource.DecodeObject(sqlc.New(tx).ReportingModelsOverview(ctx, sqlc.ReportingModelsOverviewParams{Block: block, At: s.now().UTC(), VisibleUsers: scope.IDs()}))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, out)
}
