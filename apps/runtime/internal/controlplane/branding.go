/**
 * [INPUT]: 依赖当前账号服务器地址、HTTP 与运行时取消信号。
 * [OUTPUT]: 无凭据读取并校验公开品牌的产品名与团队名。
 * [POS]: 品牌公开接口边界；不跟随重定向、不接收任意提示词或额外服务端字段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

const DefaultProductName = "MonkeyAI"

type Branding struct {
	ProductName string `json:"product_name"`
	// WorkspaceName 是当前部署的团队名称，字段名沿用服务端协议，空串表示未指定。
	WorkspaceName string `json:"workspace_name"`
}

// Branding is public: neither OAuth nor gateway credentials belong on this request.
func (a *API) Branding(ctx context.Context) (*Branding, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(a.ServerURL, "/")+"/api/auth/v1/branding", nil)
	if err != nil {
		return nil, errors.New("invalid branding server")
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Cache-Control", "no-cache")
	client := *a.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("branding request failed")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, &Error{Status: response.StatusCode, Message: "branding request rejected"}
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, (64<<10)+1))
	if err != nil || len(data) > 64<<10 {
		return nil, errors.New("invalid branding response")
	}
	var value struct {
		ProductName   *string `json:"product_name"`
		WorkspaceName *string `json:"workspace_name"`
	}
	if json.Unmarshal(data, &value) != nil || value.ProductName == nil || value.WorkspaceName == nil {
		return nil, errors.New("invalid branding response")
	}
	product, workspace := strings.TrimSpace(*value.ProductName), strings.TrimSpace(*value.WorkspaceName)
	if product == "" {
		product = DefaultProductName // 与客户端公开品牌默认值一致。
	}
	return &Branding{ProductName: product, WorkspaceName: workspace}, nil
}
