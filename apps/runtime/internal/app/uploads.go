// [INPUT]: 依赖设备访问上下文、上传槽位和持久操作服务。
// [OUTPUT]: 提供按用途验权的上传创建、状态、取消、完成与分块；设计完成立即返回持久受理记录。
// [POS]: 上传的权限与协议边界；每次请求绑定执行设备和会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
)

func (a *App) uploadTarget(ctx context.Context) (device.Identity, error) {
	if a.uploads == nil {
		return device.Identity{}, jsonrpc.InvalidRequest("uploads_unavailable")
	}
	if auth := access.FromContext(ctx); auth != nil {
		if !auth.Allows(access.FilesWrite) || auth.Authority().OwnerID != a.opts.UserID || auth.Authority().MachineID != a.opts.MachineID || auth.Issuer() != a.opts.ServerURL {
			return device.Identity{}, denied()
		}
	}
	return a.operationTarget(ctx)
}

func uploadError(err error) error {
	var rpc *jsonrpc.Error
	if errors.As(err, &rpc) {
		return rpc
	}
	if err == nil {
		return nil
	}
	for _, known := range []error{upload.ErrInvalid, upload.ErrNotFound, upload.ErrConflict, upload.ErrOffset, upload.ErrIncomplete, upload.ErrDigest, upload.ErrExpired, upload.ErrQuota, upload.ErrBusy, upload.ErrUnavailable, upload.ErrTooLarge} {
		if errors.Is(err, known) {
			return jsonrpc.InvalidParams(known.Error())
		}
	}
	return jsonrpc.Internal("upload_storage_failed")
}

func (a *App) uploadCapabilities(ctx context.Context) map[string]any {
	if _, err := a.uploadTarget(ctx); err != nil {
		return nil
	}
	auth := access.FromContext(ctx)
	support := map[string]any{"version": 1, "maxFileBytes": upload.MaxFileBytes, "maxChunkBytes": upload.MaxChunkBytes, "slotTtlSeconds": int(upload.SlotTTL / time.Second), "fileReferences": auth == nil || auth.Allows(access.FilesRead)}
	if a.operations != nil && designPermissionsAllowed(ctx) {
		support["design"] = map[string]any{"importMaxBytes": upload.MaxDesignImportBytes, "exportMaxBytes": upload.MaxDesignExportBytes}
	}
	return support
}

func (a *App) registerUploads() {
	a.withParams("_monkeyai/uploads/create", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := a.uploadTarget(ctx)
		if err != nil {
			return nil, err
		}
		purpose, _ := p["purpose"].(string)
		if purpose != "" && !designPermissionsAllowed(ctx) {
			return nil, denied()
		}
		size := p["size"].(float64)
		if size < 0 || size > float64(upload.FileLimit(purpose)) || size != math.Trunc(size) {
			return nil, jsonrpc.InvalidParams("invalid_size")
		}
		request := upload.Request{Purpose: purpose, UploadID: p["uploadId"].(string), SessionID: p["sessionId"].(string), Name: p["name"].(string), Size: int64(size), SHA256: p["sha256"].(string)}
		result, err := a.uploads.Create(target, request)
		return result, uploadError(err)
	})
	a.withParams("_monkeyai/uploads/status", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := a.uploadTarget(ctx)
		if err != nil {
			return nil, err
		}
		result, err := a.uploadStatus(ctx, target, p["sessionId"].(string), p["uploadId"].(string))
		return result, uploadError(err)
	})
	a.withParams("_monkeyai/uploads/cancel", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := a.uploadTarget(ctx)
		if err != nil {
			return nil, err
		}
		if _, err := a.uploadStatus(ctx, target, p["sessionId"].(string), p["uploadId"].(string)); err != nil && !errors.Is(err, upload.ErrNotFound) && !errors.Is(err, upload.ErrExpired) {
			return nil, err
		}
		err = a.uploads.Cancel(target, p["sessionId"].(string), p["uploadId"].(string))
		return map[string]any{}, uploadError(err)
	})
	a.withParams("_monkeyai/uploads/complete", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.uploadTarget(ctx); err != nil {
			return nil, err
		}
		request, _, err := a.operationRequest(ctx, "_monkeyai/uploads/complete", p)
		if err != nil {
			return nil, err
		}
		if request == nil {
			return nil, jsonrpc.InvalidParams("missing_operationId")
		}
		id, sessionID := p["uploadId"].(string), p["sessionId"].(string)
		previous, previousErr := a.operations.Get(request.Target, request.OperationID)
		if previousErr == nil {
			request.Permissions = previous.Permissions
			if auth := access.FromContext(ctx); auth != nil {
				for _, scope := range strings.Split(request.Permissions, ",") {
					if scope != "" && !auth.Allows(scope) {
						return nil, denied()
					}
				}
			}
		} else {
			snapshot, err := a.uploadStatus(ctx, request.Target, sessionID, id)
			if err != nil {
				return nil, uploadError(err)
			}
			if snapshot.Purpose != "" {
				request.Permissions = strings.Join([]string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}, ",")
			}
		}
		run := func(task context.Context, attempt *operation.Attempt) (any, error) {
			if err := attempt.BindSession(sessionID); err != nil {
				return nil, err
			}
			result, err := a.uploads.Complete(task, request.Target, sessionID, id)
			if err != nil {
				mapped := uploadError(err)
				var rpc *jsonrpc.Error
				if errors.As(mapped, &rpc) && rpc.Code == jsonrpc.CodeInternalError {
					return nil, errors.Join(operation.ErrUnknown, mapped)
				}
				return nil, mapped
			}
			return result, nil
		}
		if request.Permissions != "" {
			return a.operations.AcceptReserved(ctx, *request, run, nil)
		}
		return a.operations.Execute(ctx, *request, run)
	})
}

func (a *App) uploadHTTP(w http.ResponseWriter, r *http.Request, authorization *access.Context) {
	w.Header().Set("Cache-Control", "no-store")
	if authorization == nil || access.FromContext(r.Context()) != authorization {
		uploadHTTPError(w, http.StatusForbidden, "permission_denied")
		return
	}
	target, err := a.uploadTarget(r.Context())
	if err != nil {
		uploadHTTPError(w, http.StatusForbidden, "permission_denied")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/uploads/")
	sessionID := r.Header.Get("Upload-Session-ID")
	if id == r.URL.Path || strings.Contains(id, "/") || r.URL.RawQuery != "" || len(r.Header.Values("Upload-Session-ID")) != 1 {
		uploadHTTPError(w, http.StatusBadRequest, upload.ErrInvalid.Error())
		return
	}
	var result upload.Snapshot
	if snapshot, err := a.uploads.Status(target, sessionID, id); err == nil && snapshot.Purpose != "" && !designPermissionsAllowed(r.Context()) {
		uploadHTTPError(w, http.StatusForbidden, "permission_denied")
		return
	}
	switch r.Method {
	case http.MethodHead:
		result, err = a.uploads.Status(target, sessionID, id)
	case http.MethodPut:
		offset, parseErr := strconv.ParseInt(r.Header.Get("Upload-Offset"), 10, 64)
		if parseErr != nil || offset < 0 || len(r.Header.Values("Upload-Offset")) != 1 {
			uploadHTTPError(w, http.StatusBadRequest, upload.ErrInvalid.Error())
			return
		}
		if r.ContentLength > upload.MaxChunkBytes {
			uploadHTTPError(w, http.StatusRequestEntityTooLarge, upload.ErrInvalid.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		// 取消 context 不会中断 net/http 正在阻塞的 Body.Read，必须同时设置连接读期限。
		controller := http.NewResponseController(w)
		_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
		stopped := make(chan struct{})
		stop := context.AfterFunc(ctx, func() { _ = controller.SetReadDeadline(time.Now()); close(stopped) })
		defer func() {
			if !stop() {
				<-stopped
			}
			if err == nil {
				_ = controller.SetReadDeadline(time.Time{})
			}
		}()
		result, err = a.uploads.Write(ctx, target, sessionID, id, offset, r.Body)
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		if err != nil {
			w.Header().Set("Connection", "close")
		}
	default:
		uploadHTTPError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	if result.UploadID != "" {
		w.Header().Set("Upload-Offset", strconv.FormatInt(result.Offset, 10))
		w.Header().Set("Upload-Length", strconv.FormatInt(result.Size, 10))
		w.Header().Set("Upload-State", result.State)
	}
	if err != nil {
		status := http.StatusBadRequest
		switch {
		case errors.Is(err, upload.ErrNotFound):
			status = http.StatusNotFound
		case errors.Is(err, upload.ErrOffset), errors.Is(err, upload.ErrConflict):
			status = http.StatusConflict
		case errors.Is(err, upload.ErrExpired):
			status = http.StatusGone
		case errors.Is(err, upload.ErrBusy), errors.Is(err, upload.ErrQuota):
			status = http.StatusTooManyRequests
		case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
			status = http.StatusRequestTimeout
		case !errors.Is(err, upload.ErrInvalid):
			status = http.StatusInternalServerError
		}
		code := "upload_storage_failed"
		if status < 500 {
			code = err.Error()
		}
		uploadHTTPError(w, status, code)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func uploadHTTPError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code}})
}

func (a *App) uploadStatus(ctx context.Context, target device.Identity, sessionID, id string) (upload.Snapshot, error) {
	snapshot, err := a.uploads.Status(target, sessionID, id)
	if err == nil && snapshot.Purpose != "" && !designPermissionsAllowed(ctx) {
		return upload.Snapshot{}, denied()
	}
	return snapshot, err
}
