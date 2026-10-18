// [INPUT]: 依赖已确认 issuer 的 HTTP 客户端与 OAuth 发现文档。
// [OUTPUT]: 提供远程能力发现、版本协商、签名公钥；桥接和文件地址跟随 server 协议。
// [POS]: 设备连接前的控制面发现边界；请求不携带 OAuth，也不跟随重定向。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/google/uuid"
)

const runtimeDiscoveryLimit = 64 * 1024

var (
	ErrRuntimeMetadata = errors.New("invalid_runtime_metadata")
	ErrRuntimeUpgrade  = errors.New("upgrade_required")
)

type RuntimeMetadata struct {
	ServerID       string              `json:"server_id"`
	BridgeURL      string              `json:"bridge_url"`
	FilesOrigin    string              `json:"files_origin"`
	RuntimeAPI     []int               `json:"runtime_api"`
	TunnelVersions []int               `json:"tunnel_versions"`
	Features       map[string]bool     `json:"features"`
	SigningKeys    []access.SigningKey `json:"access_signing_keys,omitempty"`
}

// DiscoverRuntime 缺少扩展时返回 nil，旧服务端继续使用原本机路径。
// 声明业务代理能力时必须提供可验证的签名公钥，业务入口再核对每次断言。
func (a *API) DiscoverRuntime(ctx context.Context) (*RuntimeMetadata, error) {
	server, err := identity.NormalizeServerURL(a.ServerURL)
	if err != nil {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, server+"/.well-known/oauth-authorization-server", nil)
	if err != nil {
		return nil, ErrRuntimeMetadata
	}
	request.Header.Set("Accept", "application/json")
	client := *a.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return nil, &Error{Message: "runtime discovery: network request failed"}
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if response.StatusCode != http.StatusOK {
		return nil, &Error{Status: response.StatusCode, Message: "runtime discovery: unexpected HTTP status"}
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, runtimeDiscoveryLimit+1))
	if err != nil || len(data) > runtimeDiscoveryLimit {
		return nil, ErrRuntimeMetadata
	}
	var document struct {
		Issuer  string           `json:"issuer"`
		Runtime *RuntimeMetadata `json:"monkeyai_runtime"`
	}
	if json.Unmarshal(data, &document) != nil {
		return nil, ErrRuntimeMetadata
	}
	if document.Runtime == nil {
		return nil, nil
	}
	issuer, err := identity.NormalizeServerURL(document.Issuer)
	if err != nil || issuer != server {
		return nil, ErrRuntimeMetadata
	}
	meta := document.Runtime
	parsedID, err := uuid.Parse(meta.ServerID)
	if err != nil || parsedID.String() != meta.ServerID || !versionList(meta.RuntimeAPI) || !versionList(meta.TunnelVersions) {
		return nil, ErrRuntimeMetadata
	}
	if !meta.Features["device_binding"] && !meta.Features["runtime_relay"] {
		return nil, nil
	}
	if !slices.Contains(meta.RuntimeAPI, 1) || !slices.Contains(meta.TunnelVersions, 1) {
		return nil, ErrRuntimeUpgrade
	}
	httpScheme, wsScheme := "https", "wss"
	if strings.HasPrefix(server, "http://") {
		httpScheme, wsScheme = "http", "ws"
	}
	if !publicRuntimeURL(meta.BridgeURL, wsScheme, false) || (meta.FilesOrigin != "" && !publicRuntimeURL(meta.FilesOrigin, httpScheme, true)) || (meta.Features["runtime_relay"] && meta.FilesOrigin == "") {
		return nil, ErrRuntimeMetadata
	}
	if meta.Features["runtime_relay"] || len(meta.SigningKeys) > 0 {
		if _, err := access.NewVerifier(issuer, meta.SigningKeys); err != nil {
			return nil, ErrRuntimeMetadata
		}
	}
	return meta, nil
}

func versionList(versions []int) bool {
	if len(versions) == 0 || len(versions) > 32 {
		return false
	}
	seen := map[int]bool{}
	for _, version := range versions {
		if version < 1 || version > 65535 || seen[version] {
			return false
		}
		seen[version] = true
	}
	return true
}

func publicRuntimeURL(value, scheme string, originOnly bool) bool {
	u, err := url.Parse(value)
	return err == nil && u.Scheme == scheme && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" && !strings.Contains(value, "#") && (!originOnly || u.Path == "" || u.Path == "/")
}

// RevokeDevice 用登记版本限定关闭范围，迟到请求不能关闭已经重新发布的设备。
func (a *API) RevokeDevice(ctx context.Context, machineID string, registration uint64) error {
	if !tunnel.ValidUUID(machineID) || registration > tunnel.MaxSafeInteger {
		return ErrRuntimeMetadata
	}
	response, err := a.Fetch(ctx, "/api/v1/endpoints/"+machineID, RequestOptions{Method: http.MethodDelete, Headers: http.Header{"If-Match": {`"` + strconv.FormatUint(registration, 10) + `"`}}, Timeout: 10 * time.Second})
	if IsStatus(err, http.StatusNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	defer response.Body.Close()
	return nil
}
