package resourceimport

import (
	"context"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resourceimport/sqlc"
	"github.com/jackc/pgx/v5"
	"io"
	"net/http"
	"strings"
)

func (s *Service) createClientUpload(w http.ResponseWriter, r *http.Request, files []UploadFile) {
	ctx := r.Context()
	if len(files) != 1 || !safePath(files[0].Name) || strings.Contains(files[0].Name, "/") || len(files[0].Name) > 255 || !strings.HasSuffix(strings.ToLower(files[0].Name), ".zip") || files[0].Size <= 0 || files[0].Size > 6<<30 {
		resource.Fail(ctx, w, resource.Invalid("请选择不超过 6 GiB 的客户端 ZIP"))
		return
	}
	actor, _ := identity.UserFromContext(ctx)
	data, err := sqlc.New(s.Pool).CreateClientUpload(ctx, sqlc.CreateClientUploadParams{ActorID: actor.ID, Files: payload(files), Size: files[0].Size})
	if err == pgx.ErrNoRows {
		err = conflict("最多保留 5 个未完成上传任务")
	}
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	u, err := decodeUpload(data)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, 201, u)
}

// 在同一事务内校验会话归属、锁定分片并提交发布指针；取消和过期回收不会与读取并行。
func (s *Service) WithClientUpload(ctx context.Context, id, actor string, finish bool, fn func(pgx.Tx, io.ReaderAt, int64, string) error) error {
	select {
	case s.importSlots <- struct{}{}:
		defer func() { <-s.importSlots }()
	case <-ctx.Done():
		return ctx.Err()
	}
	u, tx, err := s.lockUpload(ctx, id, actor)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	if u.Purpose != "client" || u.Status != "uploading" {
		return resource.NotFound
	}
	r, sha, clean, err := s.openUpload(ctx, u)
	if err != nil {
		return err
	}
	defer clean()
	if err = fn(tx, r, u.TotalSize, sha); err != nil {
		return err
	}
	if finish {
		err = sqlc.New(tx).FinishClientUpload(ctx, sqlc.FinishClientUploadParams{ID: id, PackageSha256: sha})
		if err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
