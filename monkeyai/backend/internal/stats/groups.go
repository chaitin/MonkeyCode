package stats

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Both the picker and the selected subtree start from current supervisor assignments, not from overlapping members.
const visibleGroups = `WITH RECURSIVE visible(id) AS (
 SELECT g.id FROM groups g WHERE g.deleted_at IS NULL AND ($1::boolean OR EXISTS (
 SELECT 1 FROM group_users gu WHERE gu.group_id=g.id AND gu.user_id=nullif($2,'')::uuid AND gu.is_supervisor AND gu.removed_at IS NULL))
 UNION SELECT g.id FROM groups g JOIN visible p ON g.parent_id=p.id WHERE g.deleted_at IS NULL
)`

func (s *Service) groupOptions(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rows, err := s.pool.Query(ctx, visibleGroups+` SELECT g.id::text,g.name FROM visible JOIN groups g USING(id) ORDER BY g.name,g.id`, scope.IDs() == nil, scope.Viewer())
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rows.Close()
	type option struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	items := []option{}
	for rows.Next() {
		var o option
		if err := rows.Scan(&o.ID, &o.Name); err != nil {
			resource.Fail(ctx, w, err)
			return
		}
		items = append(items, o)
	}
	if err := rows.Err(); err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(ctx, w, 200, resource.Object{"items": items})
}

func (s *Service) GroupReads(get memberscope.Get) memberscope.Get {
	return func(path string, h memberscope.Handler) {
		get(path, func(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
			q, parseErr := url.ParseQuery(r.URL.RawQuery)
			if parseErr != nil {
				resource.Fail(r.Context(), w, resource.Invalid("筛选参数无效"))
				return
			}
			values, ok := q["scope_group_id"]
			if !ok {
				h(w, r, scope)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			var id pgtype.UUID
			if len(values) != 1 || id.Scan(values[0]) != nil || !id.Valid {
				resource.Fail(r.Context(), w, resource.Invalid("分组无效"))
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			defer cancel()
			var ids []string
			err := s.pool.QueryRow(ctx, visibleGroups+`, selected(id) AS (SELECT id FROM visible WHERE id=$3::uuid UNION SELECT g.id FROM groups g JOIN selected p ON g.parent_id=p.id WHERE g.deleted_at IS NULL)
 SELECT ARRAY(SELECT DISTINCT u.id::text FROM selected g JOIN group_users gu ON gu.group_id=g.id AND gu.removed_at IS NULL JOIN users u ON u.id=gu.user_id AND u.deleted_at IS NULL WHERE $4::uuid[] IS NULL OR u.id=ANY($4::uuid[])) WHERE EXISTS(SELECT 1 FROM selected)`, scope.IDs() == nil, scope.Viewer(), id.String(), scope.IDs()).Scan(&ids)
			if errors.Is(err, pgx.ErrNoRows) {
				err = resource.NotFound
			}
			if err != nil {
				resource.Fail(ctx, w, err)
				return
			}
			r = r.Clone(r.Context())
			q.Del("scope_group_id")
			r.URL.RawQuery = q.Encode()
			h(w, r, scope.ForGroup(id.String(), ids))
		})
	}
}
