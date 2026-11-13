// [INPUT]: 依赖已核验文件范围、工作区根目录与标准 HTTP 文件传输。
// [OUTPUT]: 从工作区或获准临时根句柄流式返回单个文件，支持 GET/HEAD 和单段 Range。
// [POS]: 远程文件内容入口；共享传输 origin 上的活动内容只按下载交付。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// ServeGrantedFile 的调用方先完成签名、授权、方法、范围与期限核验。
func ServeGrantedFile(w http.ResponseWriter, r *http.Request, cwd, path, purpose string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		plain(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	if !filepath.IsAbs(cwd) {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	canonical, err := workspace.Root(cwd)
	if err != nil {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	selected, relative, err := workspace.PreviewLocation(cwd, canonical, path)
	if err != nil {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	if _, err := workspace.Path(selected, relative); err != nil {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	root, err := os.OpenRoot(selected)
	if err != nil {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	defer root.Close()
	before, err := root.Stat(relative)
	if err != nil || !before.Mode().IsRegular() {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	file, err := root.Open(relative)
	if err != nil {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		plain(w, http.StatusNotFound, "file_not_found")
		return
	}
	contentType := fileTypes[strings.ToLower(filepath.Ext(path))]
	if info.Size() > maxFileBytes && !streamingMediaType(contentType) {
		plain(w, http.StatusRequestEntityTooLarge, "file_too_large")
		return
	}
	if len(r.Header.Values("Range")) > 1 || strings.Contains(r.Header.Get("Range"), ",") {
		plain(w, http.StatusRequestedRangeNotSatisfiable, "invalid_range")
		return
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	active := strings.HasPrefix(contentType, "text/html") || contentType == "image/svg+xml" || strings.HasPrefix(contentType, "text/javascript")
	if purpose == filegrant.Download || active || contentType == "application/octet-stream" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filepath.Base(path)}))
		if active {
			contentType = "application/octet-stream"
		}
	}
	w.Header().Set("Content-Type", contentType)
	// 弱指纹用于确认源文件版本，不作为内容摘要或访问授权。
	w.Header().Set("ETag", fmt.Sprintf(`W/"%x-%x"`, info.Size(), info.ModTime().UnixNano()))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'")
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Now().Add(2 * time.Minute))
	stopped := make(chan struct{})
	stop := context.AfterFunc(r.Context(), func() { _ = controller.SetWriteDeadline(time.Now()); _ = file.Close(); close(stopped) })
	defer func() {
		if !stop() {
			<-stopped
		}
		if r.Context().Err() == nil {
			_ = controller.SetWriteDeadline(time.Time{})
		}
	}()
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}

// FileFailure 不在错误响应中泄露工作区绝对路径。
func FileFailure(w http.ResponseWriter, err error) {
	status, code := http.StatusForbidden, "invalid_file_grant"
	if errors.Is(err, filegrant.ErrExpired) {
		status, code = http.StatusGone, "file_grant_expired"
	}
	plain(w, status, code)
}
