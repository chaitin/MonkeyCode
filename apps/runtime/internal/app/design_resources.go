// [INPUT]: 依赖控制面设计资源客户端、本机 HTTP 鉴权与 JSON 编解码。
// [OUTPUT]: 注册设计资源 config/token 方法，分别报告登录失效和权限不足，并提供只代理 catalog JSON/ZIP 的本机桥接。
// [POS]: App 的设计资源入口；token 与媒体不经过桥接，媒体由渲染进程直连。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

const (
	designBridgePrefix = "/design-resources"
	designJSONLimit    = 4 << 20
	designZIPLimit     = 100 << 20
	designJSONTimeout  = 20 * time.Second
	designZIPTimeout   = 60 * time.Second
)

var (
	designDetailPath     = regexp.MustCompile(`^/catalog/(templates|design-systems|styles|directions)/([^/]+)$`)
	designTemplateZip    = regexp.MustCompile(`^/catalog/templates/([^/]+)/download$`)
	designSystemZip      = regexp.MustCompile(`^/design-systems/([^/]+)/download$`)
	designListPaths      = map[string]struct{}{"/catalog/snapshot": {}, "/catalog/templates": {}, "/catalog/design-systems": {}, "/catalog/styles": {}, "/catalog/directions": {}, "/catalog/taxonomy": {}}
	designForwardHeaders = []string{"Content-Type", "Content-Length", "Content-Range", "ETag", "Last-Modified", "Cache-Control", "Accept-Ranges", "Content-Disposition"}
)

func (a *App) registerDesignResources() {
	a.withParams("_monkeyai/design/resources/config", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.design == nil {
			return nil, jsonrpc.InvalidRequest("design_unavailable")
		}
		config, err := a.design.Config(ctx, false)
		if err != nil {
			return nil, designRPCError(err)
		}
		return config, nil
	})
	a.withParams("_monkeyai/design/resources/token", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.design == nil {
			return nil, jsonrpc.InvalidRequest("design_unavailable")
		}
		target, _ := p["target"].(string)
		refresh, _ := p["refresh"].(bool)
		token, err := a.design.Token(ctx, target, refresh)
		if err != nil {
			return nil, designRPCError(err)
		}
		return token, nil
	})
	// 切账号或换凭据后旧 base 与 token 一律作废
	a.onCredentialsChanged = append(a.onCredentialsChanged, func() {
		if a.design != nil {
			a.design.Reset()
		}
	})
}

// isDesignBridgePath 只放行文档约定的 catalog JSON/ZIP 路径；媒体、config、token 明确拒绝。
func isDesignBridgePath(path string) bool {
	if _, ok := designListPaths[path]; ok {
		return true
	}
	return designDetailPath.MatchString(path) || designTemplateZip.MatchString(path) || designSystemZip.MatchString(path)
}

// DesignResourceHTTP 是 design-provider 访问本地资源的桥接：目标固定为 config 返回的 monkeyai.base_url。
func (a *App) DesignResourceHTTP(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.EscapedPath(), designBridgePrefix)
	if path == "" || !strings.HasPrefix(path, "/") || !isDesignBridgePath(path) {
		designReplyError(w, http.StatusNotFound, "resource_not_found", "设计资源路径不受支持")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		designReplyError(w, http.StatusMethodNotAllowed, "invalid_argument", "只支持 GET 与 HEAD")
		return
	}
	if a.design == nil {
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源需要登录后使用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), designTimeout(path))
	defer cancel()
	config, err := a.design.Config(ctx, false)
	if err != nil {
		designReplyFailure(w, err)
		return
	}
	target, err := designBridgeTarget(config.MonkeyAI.BaseURL, path, r.URL.RawQuery)
	if err != nil {
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源地址不可用")
		return
	}
	request, err := http.NewRequestWithContext(ctx, r.Method, target, nil)
	if err != nil {
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源地址不可用")
		return
	}
	request.Header.Set("Accept", "application/json")
	if value := r.Header.Get("Range"); value != "" {
		request.Header.Set("Range", value)
	}
	if value := r.Header.Get("If-Range"); value != "" {
		request.Header.Set("If-Range", value)
	}
	response, err := a.designBridge.Do(request)
	if err != nil {
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源暂时不可用")
		return
	}
	defer response.Body.Close()
	// 错误响应另写统一信封，不能继承上游的 Content-Length / Content-Type
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		designReplyError(w, statusCode(response.StatusCode), designErrorCode(response.StatusCode), designErrorMessage(response.StatusCode))
		return
	}
	for _, header := range designForwardHeaders {
		if value := response.Header.Get(header); value != "" {
			w.Header().Set(header, value)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	limit := int64(designJSONLimit)
	if isDesignZIP(path) {
		limit = designZIPLimit
	}
	if size, err := strconv.ParseInt(response.Header.Get("Content-Length"), 10, 64); err == nil && size > limit {
		designReplyError(w, http.StatusBadGateway, "unavailable", "设计资源超出大小限制")
		return
	}
	w.WriteHeader(response.StatusCode)
	if r.Method == http.MethodHead {
		return
	}
	if _, err := io.Copy(w, io.LimitReader(response.Body, limit)); err != nil {
		return
	}
}

func designTimeout(path string) time.Duration {
	if isDesignZIP(path) {
		return designZIPTimeout
	}
	return designJSONTimeout
}

// isDesignZIP 只有两个下载接口返回 ZIP 字节。
func isDesignZIP(path string) bool {
	return designTemplateZip.MatchString(path) || designSystemZip.MatchString(path)
}

// designBridgeTarget 保留 base 的 path，只追加允许的相对路径与调用方查询参数。
func designBridgeTarget(base, path, rawQuery string) (string, error) {
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", errors.New("invalid_design_base")
	}
	// path 来自 EscapedPath，保留百分号编码：同时设置 Path 与 RawPath，避免再编码一次
	raw := strings.TrimRight(parsed.EscapedPath(), "/") + path
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return "", errors.New("invalid_design_path")
	}
	target := *parsed
	target.Path = decoded
	target.RawPath = raw
	target.RawQuery = rawQuery
	return target.String(), nil
}

// designRPCError 把控制面失败折成界面能翻译的原因码；服务端原文不进应答。
func designRPCError(err error) error {
	switch {
	case errors.Is(err, controlplane.ErrDesignUnauthorized), controlplane.IsStatus(err, http.StatusUnauthorized):
		return jsonrpc.InvalidRequest("design_unauthorized")
	case errors.Is(err, controlplane.ErrDesignForbidden), controlplane.IsStatus(err, http.StatusForbidden):
		return jsonrpc.InvalidRequest("design_forbidden")
	case errors.Is(err, controlplane.ErrDesignUnsupported):
		return jsonrpc.InvalidRequest("design_unsupported")
	default:
		return jsonrpc.InvalidRequest("design_unavailable")
	}
}

func designReplyFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, controlplane.ErrDesignUnauthorized):
		designReplyError(w, http.StatusUnauthorized, "unauthorized", "登录状态已失效")
	case errors.Is(err, controlplane.ErrDesignUnavailable):
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源暂时不可用")
	default:
		var failure *controlplane.Error
		if errors.As(err, &failure) && failure.Status != 0 {
			designReplyError(w, statusCode(failure.Status), designErrorCode(failure.Status), designErrorMessage(failure.Status))
			return
		}
		designReplyError(w, http.StatusServiceUnavailable, "unavailable", "设计资源暂时不可用")
	}
}

func statusCode(status int) int {
	switch status {
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusRequestedRangeNotSatisfiable:
		return status
	default:
		return http.StatusServiceUnavailable
	}
}

func designErrorCode(status int) string {
	switch status {
	case http.StatusBadRequest:
		return "invalid_argument"
	case http.StatusUnauthorized:
		return "unauthorized"
	case http.StatusForbidden:
		return "forbidden"
	case http.StatusNotFound:
		return "resource_not_found"
	case http.StatusConflict:
		return "resource_version_mismatch"
	default:
		return "unavailable"
	}
}

func designErrorMessage(status int) string {
	switch status {
	case http.StatusBadRequest:
		return "设计资源参数不正确"
	case http.StatusUnauthorized:
		return "登录状态已失效"
	case http.StatusForbidden:
		return "没有访问该设计资源的权限"
	case http.StatusNotFound:
		return "设计资源不存在"
	case http.StatusConflict:
		return "设计资源内容已变化，请重新选择"
	default:
		return "设计资源暂时不可用"
	}
}

// designReplyError 输出统一错误信封；不透出上游正文、OAuth 或 token。
func designReplyError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"code": code, "message": message, "data": nil})
}
