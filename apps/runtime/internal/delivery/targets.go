// [INPUT]: 依赖执行设备工作区校验与有界回环服务探测。
// [OUTPUT]: 核验明确提交的文件和安全链接，给出逐项结果与固定展示分类。
// [POS]: 不执行命令、不跟随探测重定向、不代探测第三方地址。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package delivery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

func Validate(ctx context.Context, cwd string, req Request, hasService bool) ([]store.Deliverable, []store.DeliveryFailure) {
	items := []store.Deliverable{}
	failed := []store.DeliveryFailure{}
	root, _ := workspace.Root(cwd)
	for index, input := range req.Items {
		if ctx.Err() != nil {
			failed = append(failed, store.DeliveryFailure{Index: index, Reason: "交付核验已取消"})
			continue
		}
		d := store.Deliverable{Index: index, Title: input.Title, VerifiedAt: time.Now().UnixMilli()}
		raw := strings.TrimSpace(input.Target)
		if strings.HasPrefix(strings.ToLower(raw), "http:") || strings.HasPrefix(strings.ToLower(raw), "https:") {
			u, err := url.Parse(raw)
			if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || sensitiveURL(u) {
				failed = append(failed, store.DeliveryFailure{Index: index, Reason: "链接无效或包含不能持久保存的凭据"})
				continue
			}
			d.Kind = "url"
			d.Target = u.String()
			d.Loopback = loopback(u.Hostname())
			if d.Title == "" {
				d.Title = u.Hostname() + u.EscapedPath()
			}
			if d.Loopback && hasService && probe(ctx, u) {
				d.Preview = "web"
			}
		} else {
			if !filepath.IsAbs(raw) || root == "" {
				failed = append(failed, store.DeliveryFailure{Index: index, Reason: "文件必须使用执行设备上的获准绝对路径"})
				continue
			}
			ref := workspace.ResolveReference(cwd, root, raw)
			stat, err := workspace.Stat(cwd, root, raw)
			if ref.Status != "resolved" || ref.Kind != "file" || err != nil || !stat.Exists {
				failed = append(failed, store.DeliveryFailure{Index: index, Reason: "文件不存在、不是常规文件或不在获准预览范围"})
				continue
			}
			d.Kind = "file"
			d.Target = stat.Path
			if d.Title == "" {
				d.Title = filepath.Base(stat.Path)
			}
			switch strings.ToLower(filepath.Ext(stat.Path)) {
			case ".html", ".htm":
				d.Preview = "html"
			case ".pptx":
				d.Preview = "ppt"
			case ".pdf":
				d.Preview = "pdf"
			case ".docx":
				d.Preview = "word"
			case ".xlsx":
				d.Preview = "excel"
			}
		}
		key := d.Kind + ":" + d.Target
		if d.Kind == "file" && runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		sum := sha256.Sum256([]byte(key))
		d.ID = hex.EncodeToString(sum[:])
		duplicate := false
		for _, old := range items {
			if old.ID == d.ID {
				duplicate = true
				break
			}
		}
		if !duplicate {
			items = append(items, d)
		}
	}
	return items, failed
}
func sensitiveURL(u *url.URL) bool {
	if u == nil {
		return true
	}
	for key := range u.Query() {
		if sensitiveKey(key) {
			return true
		}
	}
	fragment, _ := url.ParseQuery(u.Fragment)
	for key := range fragment {
		if sensitiveKey(key) {
			return true
		}
	}
	return false
}
func sensitiveKey(key string) bool {
	key = strings.ToLower(key)
	return strings.Contains(key, "token") || strings.Contains(key, "secret") || strings.Contains(key, "signature") || strings.Contains(key, "password") || key == "key" || strings.HasSuffix(key, "_key") || key == "authorization" || key == "auth" || key == "apikey" || key == "credential" || key == "sig" || key == "code"
}
func loopback(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}
func probe(ctx context.Context, u *url.URL) bool {
	// localhost 不交给 DNS；只检查这个明确入口，不允许重定向到其他主机。
	transport := &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil || !loopback(host) {
			return nil, &net.AddrError{Err: "非回环地址", Addr: address}
		}
		if strings.EqualFold(strings.TrimSuffix(host, "."), "localhost") {
			host = "127.0.0.1"
		}
		return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, network, net.JoinHostPort(host, port))
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	r, err := http.NewRequestWithContext(ctx, http.MethodHead, u.String(), nil)
	if err != nil {
		return false
	}
	response, err := client.Do(r)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode >= 200 && response.StatusCode < 300
}
