// [INPUT]: 依赖既有服务端地址、账号请求头、目录响应检查与标准 HTTP 反向代理。
// [OUTPUT]: 校验目标地址并代理 HTTP；为范围聚合提供同地址、同凭据的 JSON 请求。
// [POS]: Gateway 的唯一出站鉴权边界；普通代理和内部读取共享请求头及响应预算，不重试或跳转。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
)

// 与上游一致，给完整原图的标准 Base64 留出 JSON-RPC 信封空间。
const maxProxyBodyBytes = (maxUploadBytes+2)/3*4 + (64 << 10)

func proxyURL(raw string) (*url.URL, error) {
	target, err := url.Parse(raw)
	if err != nil || target.Host == "" || target.User != nil || target.Fragment != "" || (target.Scheme != "http" && target.Scheme != "https") {
		return nil, errors.New("invalid_knowledge_url")
	}
	return target, nil
}

type mcpProxy struct {
	target  *url.URL
	headers map[string]string
	handler http.Handler
}

func newProxy(target *url.URL, headers map[string]string, inspect func(*http.Response) error) *mcpProxy {
	p := &mcpProxy{target: target, headers: headers}
	p.handler = &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			p.prepare(request.Out, request.In.Header)
		},
		ModifyResponse: func(response *http.Response) error {
			if err := proxyResponse(response); err != nil {
				return err
			}
			if inspect != nil {
				return inspect(response)
			}
			return nil
		},
		FlushInterval: -1,
		ErrorLog:      log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "knowledge_proxy_unavailable", http.StatusBadGateway)
		},
	}
	return p
}

func (p *mcpProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.handler.ServeHTTP(w, r)
}

func (p *mcpProxy) prepare(request *http.Request, source http.Header) {
	target := *p.target
	request.URL, request.Host = &target, target.Host
	request.Header = http.Header{}
	for _, name := range []string{"Accept", "Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-Id"} {
		if values := source.Values(name); len(values) > 0 {
			request.Header[http.CanonicalHeaderKey(name)] = append([]string(nil), values...)
		}
	}
	for name, value := range p.headers {
		request.Header.Set(name, value)
	}
}

func proxyResponse(response *http.Response) error {
	if response.StatusCode >= 300 && response.StatusCode < 400 || response.ContentLength > maxProxyBodyBytes {
		return errors.New("invalid_knowledge_proxy_response")
	}
	response.Header.Del("Set-Cookie")
	response.Header.Set("Cache-Control", "no-store")
	response.Body = http.MaxBytesReader(nil, response.Body, maxProxyBodyBytes)
	return nil
}

// requestJSON 复用外层调用的取消与协议头，账号凭据只来自绑定时的快照。
func (p *mcpProxy) requestJSON(parent *http.Request, body []byte) (*http.Response, error) {
	request, err := http.NewRequestWithContext(parent.Context(), http.MethodPost, p.target.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	p.prepare(request, parent.Header)
	request.GetBody = nil
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultTransport.RoundTrip(request)
	if err != nil {
		return nil, err
	}
	if err := proxyResponse(response); err != nil {
		_ = response.Body.Close()
		return nil, err
	}
	return response, nil
}
