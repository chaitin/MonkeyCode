// [INPUT]: 依赖逐工具策略、同注册者内部 MCP、持久操作、完成上传槽位及可信访问身份。
// [OUTPUT]: 经标准 MCP tools/call 持久受理并立即返回操作记录，结果沿已有查询读取，保留提供方确认的生成前失败。
// [POS]: 设计命令数据入口；不将控制端提供的会话头或目标交给能力进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

const capabilityInvokeMethod = "_monkeyai/capabilities/invoke"
const capabilityWriteMaxBytes = httpserver.RemoteMCPOperationLimit
const capabilityReceiptMaxBytes = 64 << 10

func (a *App) capabilityWriteSupport(ctx context.Context) map[string]any {
	if a.operations == nil {
		return nil
	}
	if _, err := a.operationTarget(ctx); err != nil {
		return nil
	}
	return map[string]any{"version": 2, "maxBytes": capabilityWriteMaxBytes}
}
func (a *App) capabilityWriteHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	var requestID json.RawMessage
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, err error) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": requestID, "error": jsonrpc.AsError(err)})
	}
	if r.Method != http.MethodPost || r.URL.RawQuery != "" {
		fail(400, jsonrpc.InvalidParams("invalid_capability_write"))
		return
	}
	if auth != nil && (access.FromContext(r.Context()) != auth || auth.Issuer() != a.opts.ServerURL || auth.Authority().OwnerID != a.opts.UserID || auth.Authority().MachineID != a.opts.MachineID) {
		fail(403, denied())
		return
	}
	if a.operations == nil {
		fail(503, jsonrpc.InvalidRequest("operations_unavailable"))
		return
	}
	a.capabilityWriteOnce.Do(func() { a.capabilityWriteSlots = make(chan struct{}, 8) })
	select {
	case a.capabilityWriteSlots <- struct{}{}:
	default:
		fail(429, jsonrpc.InvalidRequest("capability_busy"))
		return
	}
	var once sync.Once
	release := func() { once.Do(func() { <-a.capabilityWriteSlots }) }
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
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
			Meta      struct {
				Operation map[string]any `json:"monkeyaiOperation"`
			} `json:"_meta"`
		} `json:"params"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, capabilityWriteMaxBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			fail(413, jsonrpc.InvalidParams("capability_write_too_large"))
		} else {
			fail(400, jsonrpc.InvalidParams("invalid_capability_write"))
		}
		return
	}
	requestID = input.ID
	var extra any
	var rpcID string
	if decoder.Decode(&extra) != io.EOF || input.JSONRPC != "2.0" || input.Method != "tools/call" || json.Unmarshal(input.ID, &rpcID) != nil || rpcID == "" {
		fail(400, jsonrpc.InvalidParams("invalid_capability_write"))
		return
	}
	serverName := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/cap/"), "/mcp")
	_, declared := a.capabilityRegistry.Server(serverName)
	if declared == nil || declared.Remote == nil {
		fail(403, denied())
		return
	}
	rule, exists := declared.Remote.Tools[input.Params.Name]
	if !exists || rule.Mode != "operation" {
		fail(403, denied())
		return
	}
	args := input.Params.Arguments
	p := params{"server": serverName, "tool": input.Params.Name, "sessionId": args[rule.SessionField], "arguments": args}
	delete(args, rule.SessionField)
	for key, value := range input.Params.Meta.Operation {
		switch key {
		case "operationId":
			p["_meta"] = map[string]any{"operationId": value}
		case "expectedRevision", "expectedStateRevision":
			p[key] = value
		default:
			fail(400, jsonrpc.InvalidParams("invalid_capability_write"))
			return
		}
	}
	for key := range p {
		if key != "server" && key != "tool" && key != "sessionId" && key != "arguments" && key != "expectedRevision" && key != "expectedStateRevision" && key != "_meta" {
			fail(400, jsonrpc.InvalidParams("invalid_capability_write"))
			return
		}
	}
	server, _ := p["server"].(string)
	tool, _ := p["tool"].(string)
	id, _ := p["sessionId"].(string)
	entry, source := a.capabilityRegistry.Server(server)
	if entry == nil || !a.clients.Alive(entry.Owner) || source.Agent || source.Remote == nil {
		fail(403, jsonrpc.InvalidRequest("remote_host_unsupported"))
		return
	}
	policy, ok := source.Remote.Tools[tool]
	if !ok || policy.Mode != "operation" || policy.Scope != "session" {
		fail(403, denied())
		return
	}
	for _, permission := range policy.Permissions {
		if auth != nil && !auth.Allows(permission) {
			fail(403, denied())
			return
		}
	}
	internal, command := a.capabilityRegistry.Server(source.Remote.OperationServer)
	if internal == nil || internal.Owner != entry.Owner || command.Agent || command.Remote != nil || command.RemoteRead {
		fail(503, jsonrpc.InvalidRequest("capability_unavailable"))
		return
	}
	if !session.ValidateQueueID(id) {
		fail(400, jsonrpc.InvalidParams("invalid_session_id"))
		return
	}
	if info, err := a.store.Get(id); err != nil || info == nil {
		fail(404, jsonrpc.InvalidParams("session_not_found"))
		return
	}
	args, ok = p["arguments"].(map[string]any)
	if !ok {
		fail(400, jsonrpc.InvalidParams("invalid_arguments"))
		return
	}
	for _, key := range []string{"sessionId", "session_id", "_meta", "target"} {
		if _, present := args[key]; present {
			fail(400, jsonrpc.InvalidParams("invalid_arguments"))
			return
		}
	}
	for _, key := range []string{"expectedRevision", "expectedStateRevision"} {
		if v, present := p[key]; present {
			n, ok := v.(float64)
			if !ok || n < 0 || n > 9007199254740991 || n != float64(int64(n)) {
				fail(400, jsonrpc.InvalidParams("invalid_revision"))
				return
			}
		}
	}
	if policy.Revision != "" {
		field := "expectedRevision"
		if policy.Revision == "state" {
			field = "expectedStateRevision"
		}
		if _, ok := p[field]; !ok {
			fail(400, jsonrpc.InvalidParams("missing_revision"))
			return
		}
	}
	request, _, err := a.operationRequest(r.Context(), capabilityInvokeMethod, p)
	if err != nil || request == nil {
		if err == nil {
			err = jsonrpc.InvalidParams("invalid_operationId")
		}
		fail(400, err)
		return
	}
	// 查询权限进入同一持久记录；提供方离线或会话删除后仍可安全查回执。
	request.Permissions = strings.Join(policy.Permissions, ",")
	callArgs := make(map[string]any, len(args)+1)
	for key, value := range args {
		callArgs[key] = value
	}
	callArgs[policy.SessionField] = id
	metadata := map[string]any{"operationId": request.OperationID, "sessionId": id}
	for _, key := range []string{"expectedRevision", "expectedStateRevision"} {
		if v, ok := p[key]; ok {
			metadata[key] = v
		}
	}
	if auth != nil {
		metadata["observer"] = httpserver.CapabilityObserver(auth)
		metadata["remote"] = true
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": request.OperationID, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": callArgs, "_meta": map[string]any{"monkeyaiOperation": metadata}}})
	if len(body) > capabilityWriteMaxBytes {
		fail(413, jsonrpc.InvalidParams("capability_write_too_large"))
		return
	}
	owned = true
	result, err := a.operations.AcceptReserved(r.Context(), *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
		if err := attempt.BindSession(id); err != nil {
			return nil, err
		}
		current, found := a.capabilityRegistry.Server(command.Name)
		if current == nil || current.Owner != internal.Owner || !a.clients.Alive(current.Owner) || found.URL != command.URL {
			return nil, jsonrpc.InvalidRequest("capability_unavailable")
		}
		task, stop := context.WithTimeout(task, 30*time.Minute)
		defer stop()
		commandBody := body
		if auth != nil {
			sources, releaseSources, err := a.capabilityUploadSources(task, request.Target, id, args)
			if err != nil {
				return nil, err
			}
			defer releaseSources()
			if len(sources) > 0 {
				metadata["uploads"] = sources
				commandBody, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": request.OperationID, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": callArgs, "_meta": map[string]any{"monkeyaiOperation": metadata}}})
				if len(commandBody) > capabilityWriteMaxBytes {
					return nil, jsonrpc.InvalidParams("capability_write_too_large")
				}
			}
		}
		value, err := invokeCapabilityCommand(task, *command, commandBody, request.OperationID)
		if err != nil {
			return nil, err
		}
		if tool == "canvas_selected_sources" && auth != nil {
			receipt, ok := value.(map[string]any)
			if !ok {
				return nil, operation.ErrUnknown
			}
			files, ok := receipt["value"].([]any)
			if !ok {
				return nil, operation.ErrUnknown
			}
			for _, raw := range files {
				file, ok := raw.(map[string]any)
				if !ok {
					return nil, operation.ErrUnknown
				}
				path, ok := file["path"].(string)
				if !ok || path == "" || strings.HasPrefix(path, "/") || strings.Contains(path, "\\") {
					return nil, operation.ErrUnknown
				}
				for _, part := range strings.Split(path, "/") {
					if part == ".." || part == "." || part == "" {
						return nil, operation.ErrUnknown
					}
				}
				delete(file, "path")
				file["fileRef"] = map[string]any{"serverId": request.Target.ServerID, "userId": request.Target.UserID, "machineId": request.Target.MachineID, "sessionId": id, "path": path}
			}
		}
		return map[string]any{"sessionId": id, "server": server, "tool": tool, "value": value}, nil
	}, release)
	if err != nil {
		fail(400, err)
		return
	}
	_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
	defer controller.SetWriteDeadline(time.Time{})
	_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": requestID, "result": map[string]any{"content": []any{}, "structuredContent": map[string]any{"operation": result}}})
}

// 内部无状态 MCP 使用 JSON 应答；请求一旦发出，传输错误一律保留未知结果。
func invokeCapabilityCommand(ctx context.Context, server capability.MCPServer, body []byte, id string) (any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	for k, v := range server.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2025-03-26")
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return nil, errors.Join(operation.ErrUnknown, err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, capabilityReceiptMaxBytes+1))
	if err != nil || len(data) > capabilityReceiptMaxBytes || response.StatusCode != 200 {
		return nil, operation.ErrUnknown
	}
	var reply struct {
		JSONRPC string         `json:"jsonrpc"`
		ID      string         `json:"id"`
		Error   *jsonrpc.Error `json:"error"`
		Result  struct {
			IsError    bool `json:"isError"`
			Structured struct {
				Result any `json:"result"`
			} `json:"structuredContent"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.JSONRPC != "2.0" || reply.ID != id {
		return nil, operation.ErrUnknown
	}
	if reply.Error != nil {
		return nil, reply.Error
	}
	if reply.Result.IsError {
		reason := "capability_operation_failed"
		if len(reply.Result.Content) > 0 && len(reply.Result.Content[0].Text) <= 1024 {
			reason = reply.Result.Content[0].Text
		}
		if failure, ok := reply.Result.Structured.Result.(map[string]any); ok {
			switch failure["reason"] {
			case "canvas_revision_conflict", "design_state_revision_conflict":
				return nil, jsonrpc.InvalidParamsData(failure)
			case "media_model_not_configured":
				if failure["submitted"] == false {
					return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "media_model_not_configured", "submitted": false})
				}
			}
			if failure["error"] == "image_processing_unavailable" && failure["submitted"] == false && failure["task_id"] == nil && failure["source_path"] == nil {
				return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "image_processing_unavailable", "imageFailure": failure})
			}
		}
		return nil, errors.Join(operation.ErrUnknown, jsonrpc.InvalidRequest(reason))
	}
	if reply.Result.Structured.Result == nil {
		return nil, operation.ErrUnknown
	}
	return reply.Result.Structured.Result, nil
}

// 本机沿同一 MCP 路径受理命令；其余工具和本机二进制仍转给原提供方。
func (a *App) capabilityCommandProxy(target httpserver.CapabilityTarget, policy *capability.RemotePolicy) http.Handler {
	proxy := httpserver.ProxyCapability(target)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || strings.Split(r.Header.Get("Content-Type"), ";")[0] != "application/json" {
			proxy.ServeHTTP(w, r)
			return
		}
		controller := http.NewResponseController(w)
		_ = controller.SetReadDeadline(time.Now().Add(30 * time.Second))
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, capabilityWriteMaxBytes))
		_ = r.Body.Close()
		_ = controller.SetReadDeadline(time.Time{})
		if err != nil {
			http.Error(w, "capability_write_too_large", http.StatusRequestEntityTooLarge)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		r.ContentLength = int64(len(data))
		var message struct {
			Params struct {
				Meta map[string]json.RawMessage `json:"_meta"`
			} `json:"params"`
		}
		_ = json.Unmarshal(data, &message)
		if httpserver.IsCapabilityOperation(data, policy) && message.Params.Meta["monkeyaiOperation"] != nil {
			a.capabilityWriteHTTP(w, r, nil)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}

// 复用已完成槽位；先按稳定顺序锁定并校验摘要，私有命令执行期间禁止回收。
func (a *App) capabilityUploadSources(ctx context.Context, target device.Identity, sessionID string, args map[string]any) (map[string]any, func(), error) {
	ids := map[string]bool{}
	var collect func(any) error
	collect = func(value any) error {
		switch v := value.(type) {
		case []any:
			for _, child := range v {
				if err := collect(child); err != nil {
					return err
				}
			}
		case map[string]any:
			for key, child := range v {
				if key == "uploadId" || key == "imageUploadId" {
					id, ok := child.(string)
					if !ok || len(ids) >= 64 {
						return jsonrpc.InvalidParams("invalid_upload")
					}
					ids[id] = true
				} else if err := collect(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	sources := map[string]any{}
	readers := []io.ReadCloser{}
	release := func() {
		for _, reader := range readers {
			_ = reader.Close()
		}
	}
	if err := collect(args); err != nil {
		return nil, release, err
	}
	sorted := make([]string, 0, len(ids))
	for id := range ids {
		sorted = append(sorted, id)
	}
	sort.Strings(sorted)
	for _, id := range sorted {
		if a.uploads == nil {
			release()
			return nil, func() {}, jsonrpc.InvalidRequest("uploads_unavailable")
		}
		reader, info, err := a.uploads.OpenSource(ctx, target, sessionID, id)
		if err != nil {
			release()
			return nil, func() {}, uploadError(err)
		}
		readers = append(readers, reader)
		if info.Purpose == "" || info.FileRef == nil {
			release()
			return nil, func() {}, jsonrpc.InvalidParams("invalid_upload")
		}
		sources[id] = map[string]any{"path": info.FileRef.Path, "size": info.Size, "purpose": info.Purpose}
	}
	return sources, release, nil
}
