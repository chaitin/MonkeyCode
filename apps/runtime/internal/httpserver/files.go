// [INPUT]: 依赖会话工作区查询、os.Root 文件身份与目录边界、能力提供方地址。
// [OUTPUT]: 提供工作区及临时产物的本机文件服务和流式能力代理；文件通过同一根句柄预检与读取，设计上传头仅在本机界面入口放行。
// [POS]: 本机文件与能力访问边界；签名和根目录校验独立于主连接 token。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// /files/<grant>/<path>（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：会话工作区内的文件，以及界面发布的 HTML 页面。
// 这些地址要放进 <img>、内置浏览器或预览窗口，带不了请求头，所以授权在路径里：grant 是"会话 ID.过期时间.签名"，
// 签名用本进程启动时生成的密钥，runtime 重启后旧地址全部失效。主 token 从不出现在 URL 里。

const (
	defaultTTL   = 12 * time.Hour
	maxTTL       = 24 * time.Hour
	maxFileBytes = 200 * 1024 * 1024
	maxPageBytes = 2 * 1024 * 1024
	maxPages     = 64
	// 网页能跑脚本，但不能联网、提交表单或嵌入别的页面
	htmlPolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
)

var (
	sessionIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
	pathSeparators   = regexp.MustCompile(`[\\/]+`)
	byteRange        = regexp.MustCompile(`^bytes=(\d+)-(\d*)$`)
	videoOpening     = regexp.MustCompile(`(?i)<video\b`)
)

var fileTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif",
	".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
	".pdf": "application/pdf",
	".md":  "text/plain; charset=utf-8", ".markdown": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

// WorkspaceFiles 签发并校验 /files 地址。
type WorkspaceFiles struct {
	secret []byte
	mu     sync.Mutex
	pages  map[string]string
	order  []string
	cwdOf  func(sessionID string) string
}

// NewWorkspaceFiles 建签发器；cwdOf 给出会话的工作目录（没有时为空）。
func NewWorkspaceFiles(cwdOf func(sessionID string) string) *WorkspaceFiles {
	secret := make([]byte, 32)
	_, _ = rand.Read(secret)
	return &WorkspaceFiles{secret: secret, pages: map[string]string{}, cwdOf: cwdOf}
}

// segments 把路径拆成段：不许空段、. 与 ..，长度 4096 以内。
func segments(path string) []string {
	if len(path) > 4096 || strings.ContainsRune(path, 0) {
		return nil
	}
	var parts []string
	for _, part := range pathSeparators.Split(path, -1) {
		if part == "" {
			continue
		}
		if part == "." || part == ".." {
			return nil
		}
		parts = append(parts, part)
	}
	if len(parts) == 0 {
		return nil
	}
	return parts
}

func (f *WorkspaceFiles) sign(sessionID string, expires int64) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	mac := hmac.New(sha256.New, f.secret)
	mac.Write([]byte(sessionID + "\n" + strconv.FormatInt(expires, 10)))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))[:32]
}

// Invalidate links issued to the previous desktop window without dropping the account's pages.
func (f *WorkspaceFiles) RotateSigningKey() {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, _ = rand.Read(f.secret)
}

// Link 是会话工作区内一个文件的地址（不含 httpBase）；没给 ttl 时默认 12 小时，给了就夹在 1 秒到 24 小时之间。
func (f *WorkspaceFiles) Link(sessionID, path string, ttl time.Duration, hasTTL bool) (string, error) {
	parts := segments(path)
	if !sessionIDPattern.MatchString(sessionID) || parts == nil {
		return "", errors.New("invalid_workspace_path")
	}
	if !hasTTL {
		ttl = defaultTTL
	}
	if ttl < time.Second {
		ttl = time.Second
	}
	if ttl > maxTTL {
		ttl = maxTTL
	}
	expires := time.Now().Add(ttl).Unix()
	escaped := make([]string, len(parts))
	for i, part := range parts {
		escaped[i] = url.PathEscape(part)
	}
	return fmt.Sprintf("/files/%s.%d.%s/%s", sessionID, expires, f.sign(sessionID, expires), strings.Join(escaped, "/")), nil
}

// Publish 把一页 HTML 挂到会话下的这个路径上，返回它的地址。
func (f *WorkspaceFiles) Publish(sessionID, path, content string) (string, error) {
	parts := segments(path)
	if parts == nil || len(content) > maxPageBytes {
		return "", errors.New("invalid_html_preview")
	}
	key := sessionID + "\x00" + strings.Join(parts, "/")
	f.mu.Lock()
	if _, exists := f.pages[key]; exists {
		for i, item := range f.order {
			if item == key {
				f.order = append(f.order[:i], f.order[i+1:]...)
				break
			}
		}
	}
	f.pages[key] = PresentPublishedMedia(content)
	f.order = append(f.order, key)
	for len(f.order) > maxPages {
		delete(f.pages, f.order[0])
		f.order = f.order[1:]
	}
	f.mu.Unlock()
	return f.Link(sessionID, strings.Join(parts, "/"), 0, false)
}

// Forget：会话删除，它发布过的页面一并丢掉。
func (f *WorkspaceFiles) Forget(sessionID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	kept := f.order[:0]
	for _, key := range f.order {
		if strings.HasPrefix(key, sessionID+"\x00") {
			delete(f.pages, key)
		} else {
			kept = append(kept, key)
		}
	}
	f.order = kept
}

func (f *WorkspaceFiles) verify(grant string) string {
	parts := strings.Split(grant, ".")
	if len(parts) != 3 {
		return ""
	}
	sessionID, expiresText, signature := parts[0], parts[1], parts[2]
	expires, err := strconv.ParseInt(expiresText, 10, 64)
	if err != nil || !sessionIDPattern.MatchString(sessionID) || expires*1000 < time.Now().UnixMilli() {
		return ""
	}
	expected := f.sign(sessionID, expires)
	if len(signature) != len(expected) || subtle.ConstantTimeCompare([]byte(signature), []byte(expected)) != 1 {
		return ""
	}
	return sessionID
}

func plain(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

// Serve 处理 /files/<grant>/<path>。
func (f *WorkspaceFiles) Serve(w http.ResponseWriter, r *http.Request, grant, rawPath string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		plain(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	sessionID := f.verify(grant)
	if sessionID == "" {
		plain(w, http.StatusForbidden, "Link expired")
		return
	}
	var decoded []string
	for _, part := range strings.Split(rawPath, "/") {
		value, err := url.PathUnescape(part)
		if err != nil {
			plain(w, http.StatusNotFound, "Not found")
			return
		}
		decoded = append(decoded, value)
	}
	parts := segments(strings.Join(decoded, "/"))
	if parts == nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	f.mu.Lock()
	page, isPage := f.pages[sessionID+"\x00"+strings.Join(parts, "/")]
	f.mu.Unlock()
	if isPage {
		w.Header().Set("Content-Type", fileTypes[".html"])
		w.Header().Set("Content-Security-Policy", htmlPolicy)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = io.WriteString(w, page)
		}
		return
	}
	cwd := f.cwdOf(sessionID)
	contentType := fileTypes[strings.ToLower(filepath.Ext(parts[len(parts)-1]))]
	if cwd == "" || !filepath.IsAbs(cwd) || contentType == "" {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	canonical, err := workspace.Root(cwd)
	if err != nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	selected, target, err := workspace.PreviewLocation(cwd, canonical, strings.Join(parts, "/"))
	if err != nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	if _, err := workspace.Path(selected, target); err != nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	root, err := os.OpenRoot(selected)
	if err != nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	defer root.Close()
	// Root.Lstat 从句柄取得文件身份；Windows 的 os.Lstat 会延迟按路径读取文件 ID。
	info, err := root.Lstat(target)
	if err != nil || !info.Mode().IsRegular() {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	if info.Size() > maxFileBytes && !streamingMediaType(contentType) {
		plain(w, http.StatusRequestEntityTooLarge, "file_too_large")
		return
	}
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": info.Name()}))
	}
	sendFile(w, r, root, target, info, contentType)
}

// 媒体直接流式交付，不沿用文档/内联预览的整文件大小预算。
func streamingMediaType(contentType string) bool {
	return strings.HasPrefix(contentType, "video/") || strings.HasPrefix(contentType, "audio/")
}

// info 必须来自同一 Root 的 Lstat，打开后继续核对身份与最新大小。
func sendFile(w http.ResponseWriter, r *http.Request, root *os.Root, path string, info os.FileInfo, contentType string) {
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(contentType, "text/html") {
		w.Header().Set("Content-Security-Policy", htmlPolicy)
		w.Header().Set("Referrer-Policy", "no-referrer")
	}
	if len(r.Header.Values("Range")) > 1 || strings.Contains(r.Header.Get("Range"), ",") {
		plain(w, http.StatusRequestedRangeNotSatisfiable, "invalid_range")
		return
	}
	file, err := root.Open(path)
	if err != nil {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		plain(w, http.StatusNotFound, "Not found")
		return
	}
	if opened.Size() > maxFileBytes && !streamingMediaType(contentType) {
		plain(w, http.StatusRequestEntityTooLarge, "file_too_large")
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`W/"%x-%x"`, opened.Size(), opened.ModTime().UnixNano()))
	http.ServeContent(w, r, opened.Name(), opened.ModTime(), file)
}

var videoTag = regexp.MustCompile(`(?i)<video\b([^>]*)>`)
var controlsAttr = regexp.MustCompile(`(?i)\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>` + "`" + `]+))?`)
var headTag = regexp.MustCompile(`(?i)<head([^>]*)>`)

// PresentPublishedMedia：模板主视觉经常是装饰视频，预览不能把它画成带播放条的播放器。
func PresentPublishedMedia(content string) string {
	if !videoOpening.MatchString(content) {
		return content
	}
	rewritten := videoTag.ReplaceAllStringFunc(content, func(tag string) string {
		attrs := videoTag.FindStringSubmatch(tag)[1]
		return "<video" + controlsAttr.ReplaceAllString(attrs, "") + ">"
	})
	if strings.Contains(rewritten, "data-prototype-media") {
		return rewritten
	}
	patch := `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style>`
	if headTag.MatchString(rewritten) {
		return headTag.ReplaceAllStringFunc(rewritten, func(tag string) string { return tag + patch })
	}
	return patch + rewritten
}

// CapabilityTarget 是 /cap/<server>/mcp 的转发目标。
type CapabilityTarget struct {
	URL     string
	Headers map[string]string
}

var forwardedRequest = []string{"accept", "content-type", "content-length", "mcp-session-id", "mcp-protocol-version", "last-event-id"}
var hopByHop = map[string]bool{"connection": true, "keep-alive": true, "transfer-encoding": true, "upgrade": true, "proxy-authenticate": true, "proxy-authorization": true, "te": true, "trailer": true, "set-cookie": true}

type previewProxyLogKey struct{}

// ProxyCapability 把本机客户端的 MCP 请求转给已注册能力的服务：请求头只转 MCP 需要的几项，换上能力登记的 headers；响应按流转发。
func ProxyCapability(target CapabilityTarget) http.Handler {
	return proxyCapability(target, nil)
}

func proxyCapability(target CapabilityTarget, modify func(*http.Response) error) http.Handler {
	upstream, err := url.Parse(target.URL)
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reply(w, http.StatusBadGateway, map[string]any{"error": "capability_unreachable"})
		})
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.Out.URL.Scheme = upstream.Scheme
			request.Out.URL.Host = upstream.Host
			request.Out.URL.Path = upstream.Path
			request.Out.URL.RawPath = upstream.RawPath
			request.Out.URL.RawQuery = upstream.RawQuery
			request.Out.Host = upstream.Host
			headers := http.Header{}
			for _, name := range forwardedRequest {
				if values := request.In.Header.Values(name); len(values) > 0 {
					headers[http.CanonicalHeaderKey(name)] = values
				}
			}
			// 只给本机设计界面的二进制上传传递会话与上传凭证，不向 Agent 工具开放会话头伪造。
			if request.In.Method == http.MethodPost && request.In.URL.Path == "/cap/monkeyai-design/mcp" && request.In.Header.Get("Content-Type") == "application/octet-stream" {
				for _, name := range []string{"X-MonkeyAI-Session-ID", "X-MonkeyAI-Upload-ID", "X-MonkeyAI-Upload-Offset"} {
					if values := request.In.Header.Values(name); len(values) > 0 {
						headers[http.CanonicalHeaderKey(name)] = values
					}
				}
			}
			for name, value := range target.Headers {
				headers.Set(name, value)
			}
			request.Out.Header = headers
		},
		ModifyResponse: func(response *http.Response) error {
			if log, ok := response.Request.Context().Value(previewProxyLogKey{}).(func(string, bool)); ok {
				log(fmt.Sprintf("upstream-status-%d", response.StatusCode), response.StatusCode >= 400)
			}
			for name := range response.Header {
				if hopByHop[strings.ToLower(name)] {
					response.Header.Del(name)
				}
			}
			if modify != nil {
				return modify(response)
			}
			return nil
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if log, ok := r.Context().Value(previewProxyLogKey{}).(func(string, bool)); ok {
				log("upstream-error", true)
			}
			reply(w, http.StatusBadGateway, map[string]any{"error": "capability_unreachable"})
		},
	}
	return proxy
}
