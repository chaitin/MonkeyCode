package mcp

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (s *Service) WithStorage(storage resource.Storage) *Service { s.storage = storage; return s }
func (s *Service) iconRoutes(r chi.Router, admin bool) {
	if s.storage == nil {
		return
	}
	r.Put("/connectors/{id}/icon", func(w http.ResponseWriter, r *http.Request) { s.uploadIcon(w, r, admin) })
	r.Get("/connectors/{id}/icon", func(w http.ResponseWriter, r *http.Request) {
		u, _ := identity.UserFromContext(r.Context())
		id := chi.URLParam(r, "id")
		if !admin {
			if _, err := s.Connector(r.Context(), s.Store.Pool, id, u.ID, false); err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
		}
		s.icon(w, r, id)
	})
}
func (s *Service) uploadIcon(w http.ResponseWriter, r *http.Request, admin bool) {
	r.Body = http.MaxBytesReader(w, r.Body, (1<<20)+4096)
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "mcp", "operation", "uploadIcon", "error", err)
		resource.Fail(r.Context(), w, resource.Invalid("图标必须小于 1 MiB"))
		return
	}
	defer func() {
		if err := r.MultipartForm.RemoveAll(); err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelWarn, "mcp.operation.warn", "清理图标上传临时文件失败", "module", "mcp", "operation", "uploadIcon", "connector_id", chi.URLParam(r, "id"), "error", err)
		}
	}()
	f, _, err := r.FormFile("icon")
	if err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "mcp", "operation", "uploadIcon", "error", err)
		resource.Fail(r.Context(), w, resource.Invalid("缺少 icon 文件"))
		return
	}
	defer func() {
		if err := f.Close(); err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelWarn, "mcp.operation.warn", "关闭 Connector 图标上传文件失败", "module", "mcp", "operation", "uploadIcon", "connector_id", chi.URLParam(r, "id"), "operation", "close_upload", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(f, (1<<20)+1))
	if err != nil || len(data) > 1<<20 {
		if err != nil {
			slog.WarnContext(r.Context(), "操作失败", "module", "mcp", "operation", "uploadIcon", "error", err)
		}
		resource.Fail(r.Context(), w, resource.Invalid("图标超限"))
		return
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg") || config.Width > 4096 || config.Height > 4096 {
		if err != nil {
			slog.WarnContext(r.Context(), "操作失败", "module", "mcp", "operation", "uploadIcon", "error", err)
		}
		resource.Fail(r.Context(), w, resource.Invalid("图标仅支持不超过 4096 × 4096 的 PNG/JPEG"))
		return
	}
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	user, _ := identity.UserFromContext(ctx)
	key := "connector-icons/" + id + "/" + resource.ID() + "/icon." + format
	if !admin {
		out, e := s.Connectors.SaveMemberFile(ctx, user.ID, id, r.Header.Get("If-Match"), func(in resource.Object) error {
			if err := s.storage.Put(ctx, key, data, "image/"+format); err != nil {
				return err
			}
			in["_icon_key"] = key
			return nil
		})
		if e != nil {
			resource.Fail(ctx, w, e)
			return
		}
		if resource.Pending(out) {
			resource.JSON(ctx, w, 202, out)
			return
		}
		resource.ETag(w, out)
		resource.JSON(ctx, w, 200, out)
		return
	}
	tx, err := s.Store.Pool.Begin(ctx)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer rollbackMCP(ctx, tx, chi.URLParam(r, "id"), "", "upload_icon")
	p, err := resource.DecodeObject(sqlc.New(tx).LockIconConnector(ctx, sqlc.LockIconConnectorParams{ID: id, UserID: ""}))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err = resource.RequireEditable(ctx, tx, "connector", id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if r.Header.Get("If-Match") == "" {
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusPreconditionRequired, Code: "precondition_required", Message: "更新需要 If-Match"})
		return
	}
	if r.Header.Get("If-Match") != fmt.Sprintf(`"%v"`, p["revision"]) {
		resource.Fail(r.Context(), w, resource.Conflict)
		return
	}
	if err = s.storage.Put(ctx, key, data, "image/"+format); err == nil {
		err = sqlc.New(tx).SetConnectorIcon(ctx, sqlc.SetConnectorIconParams{ID: id, IconS3Key: key})
	}
	if err == nil {
		err = resource.Audit(ctx, tx, user.ID, "connector", id, "icon")
	}

	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}

	p, err = s.Connectors.Get(ctx, s.Store.Pool, id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.ETag(w, p)
	resource.JSON(r.Context(), w, 200, p)
}
func (s *Service) icon(w http.ResponseWriter, r *http.Request, connector string) {
	key, err := sqlc.New(s.Store.Pool).GetConnectorIcon(r.Context(), connector)
	if err != nil || key == "" {
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "mcp.operation.error", "读取 Connector 图标失败", "module", "mcp", "operation", "icon", "connector_id", connector, "error", err)
		}
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}

	body, err := s.storage.Get(r.Context(), key)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer func() {
		if err := body.Close(); err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelWarn, "mcp.operation.warn", "关闭 Connector 图标读取流失败", "module", "mcp", "operation", "icon", "connector_id", connector, "operation", "close_icon", "failure", err)
		}
	}()
	mime := "application/octet-stream"
	switch {
	case strings.HasSuffix(key, ".jpeg"), strings.HasSuffix(key, ".jpg"):
		mime = "image/jpeg"
	case strings.HasSuffix(key, ".png"):
		mime = "image/png"
	case strings.HasSuffix(key, ".webp"):
		mime = "image/webp"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", `"`+resource.Hash(key)+`"`)
	if _, err := io.Copy(w, body); err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelWarn, "mcp.operation.warn", "传输 Connector 图标失败", "module", "mcp", "operation", "icon", "connector_id", connector, "error", err)
	}
}
