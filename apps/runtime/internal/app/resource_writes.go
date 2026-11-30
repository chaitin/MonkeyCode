// [INPUT]: 依赖资源客户端、ETag、持久操作、已验证设备身份及有界 HTTP 正文。
// [OUTPUT]: 持久受理文本资源写入，返回资源编号及正式版本或审核单号；规则就地发布，其他文本资源在后台核对目录。观察端断线不撤销执行。
// [POS]: 资源大正文的数据入口；连接器凭据和本机路径导入不进入此协议。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
)

const resourceWriteMaxBytes = 64 << 20

func isResourceWrite(method string) bool {
	return method == "_monkeyai/resources/save" || method == "_monkeyai/resources/skills/create"
}
func (a *App) resourceWritesAvailable() bool {
	return a.operations != nil && a.resourceClient != nil && a.configSync != nil && a.resourceWriteSlots != nil
}

func (a *App) resourceWriteHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, err error) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": jsonrpc.AsError(err)})
	}
	if r.Method != http.MethodPost || r.URL.RawQuery != "" {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_resource_write"))
		return
	}
	if auth == nil || access.FromContext(r.Context()) != auth || !auth.Allows(access.ResourcesManage) || !auth.Allows(access.SessionRead) || auth.Issuer() != a.opts.ServerURL || auth.Authority().OwnerID != a.opts.UserID || auth.Authority().MachineID != a.opts.MachineID {
		fail(http.StatusForbidden, denied())
		return
	}
	if !a.resourceWritesAvailable() {
		fail(http.StatusServiceUnavailable, jsonrpc.InvalidRequest("resource_writes_unavailable"))
		return
	}
	select {
	case a.resourceWriteSlots <- struct{}{}:
	default:
		fail(http.StatusTooManyRequests, jsonrpc.InvalidRequest("resource_writes_busy"))
		return
	}
	var once sync.Once
	release := func() { once.Do(func() { <-a.resourceWriteSlots }) }
	owned := false
	defer func() {
		if !owned {
			release()
		}
	}()
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
	defer controller.SetReadDeadline(time.Time{})
	var input struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, resourceWriteMaxBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			fail(http.StatusRequestEntityTooLarge, jsonrpc.InvalidParams("resource_write_too_large"))
			return
		}
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_resource_write"))
		return
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF || !isResourceWrite(input.Method) {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_resource_write"))
		return
	}
	p, err := checkedParams(input.Method, input.Params)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	kind, _ := p["kind"].(string)
	if input.Method == "_monkeyai/resources/skills/create" {
		kind = "skill"
	}
	if kind != "rule" && kind != "skill" && kind != "expert" {
		fail(http.StatusForbidden, denied())
		return
	}
	request, payload, err := a.operationRequest(r.Context(), input.Method, p)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	if request == nil {
		fail(http.StatusBadRequest, jsonrpc.InvalidParams("invalid_operationId"))
		return
	}
	owned = true
	result, err := a.operations.ExecuteReserved(r.Context(), *request, func(task context.Context, _ *operation.Attempt) (any, error) {
		ctx, cancel := context.WithTimeout(task, 3*time.Minute)
		defer cancel()
		ctx, attempt := controlplane.TrackWriteAttempt(ctx)
		var detail *controlplane.ResourceDetail
		var err error
		if input.Method == "_monkeyai/resources/skills/create" {
			detail, err = a.resourceClient.CreateSkill(ctx, payload["name"].(string), payload["description"].(string), payload["content"].(string))
		} else {
			detail, err = a.resourceClient.Save(ctx, kind, payload["input"], optionalText(payload["id"]), optionalText(payload["etag"]))
		}
		if err != nil {
			var failure *controlplane.Error
			if attempt.Sent() && !(errors.As(err, &failure) && failure.Status >= 400 && failure.Status < 500 && failure.Status != 408) {
				return nil, errors.Join(operation.ErrUnknown, err)
			}
			return nil, err
		}
		if detail.ApprovalReceipt != nil {
			return map[string]any{"kind": kind, "resourceId": detail.ResourceID, "approval_id": detail.ApprovalID}, nil
		}
		// 回执发布归已受理任务；观察端断线及去重查询不会重放创建。
		a.afterResourceWrite(ctx, kind, optionalText(payload["id"]), detail, "background")
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return map[string]any{"kind": kind, "resourceId": detail.Resource["id"], "etag": detail.ETag}, nil
	}, release)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
	defer controller.SetWriteDeadline(time.Time{})
	_ = json.NewEncoder(w).Encode(map[string]any{"target": request.Target, "result": result})
}
