/**
 * [INPUT]: 依赖专家和连接器目录、知识库详情的图标路径与控制面 API。
 * [OUTPUT]: 提供 ResourceImage 与 KnowledgeImage，带账号凭证读取图标，返回 data URL 和实际路径；共用账号缓存，限制并发下载。
 * [POS]: sync 的资源图片代取；知识库每次先核对可访问详情，客户端版本只用于核对目录。取图路径只取自服务端，禁止重定向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const (
	// 图片读取有独立预算，超出时拒绝写入内存和磁盘缓存。
	maxImageBytes     = 2 << 20
	maxImageDownloads = 4
	// 内存里最多留这么多张、这么多字节（data URL 的长度）；路径带 ?v= 摘要，内容变了路径就变，旧条目自然不再命中
	maxImageMemory      = 128
	maxImageMemoryBytes = 16 << 20
	// 磁盘缓存最多留这么多张，超出按修改时间回收最旧的
	maxImageFiles = 256
	imageTimeout  = 20 * time.Second
)

var (
	errImageUnavailable = errors.New("resource_image_unavailable")
	errImageInvalid     = errors.New("resource_image_invalid")
	imageTypes          = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true, "image/gif": true}
)

// imageCache 是一个账号的资源图片缓存：内存按读取路径，带单飞，避免一屏几十行同时请求同一张头像。
type imageCache struct {
	entries   map[string]string
	order     []string
	bytes     int
	inflight  map[string]*imageLoad
	downloads chan struct{}
}

type imageLoad struct {
	cancel  context.CancelFunc
	waiters int
	done    chan struct{}
	dataURL string
	err     error
}

func imagesDir(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "images")
}

// imagePath 只从账号目录读取服务端给出的路径。
func (r *ResourceSync) imagePath(kind, id string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	switch kind {
	case "expert":
		for _, expert := range r.experts {
			if expert.ID == id {
				return controlplane.ResourcePath(expert.AvatarPath)
			}
		}
	case "connector":
		for _, connector := range r.connections {
			if connector["id"] == id {
				return controlplane.ResourcePath(connector["icon_path"])
			}
		}
	}
	return "", false
}

// ResourceImage 读取专家头像或连接器图标，返回 {dataUrl, path}；path 保留读取开始时的版本。
func (r *ResourceSync) ResourceImage(ctx context.Context, kind, id, expectedPath string) (map[string]any, error) {
	path, ok := r.imagePath(kind, id)
	if expectedPath != "" && path != expectedPath {
		// 工作台和控制端的目录可能不同步。同类请求共用目录刷新，调用方的路径不用于取图。
		if kind != "expert" && kind != "connector" {
			return nil, errImageUnavailable
		}
		r.Refresh(ctx, kind+"s")
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		path, ok = r.imagePath(kind, id)
		if path != expectedPath {
			return nil, errImageUnavailable
		}
	}
	if !ok {
		return nil, errImageUnavailable
	}
	return r.resourceImage(ctx, path)
}

// KnowledgeImage 先读取当前可访问的知识库详情，再复用图片缓存；撤权后不能从磁盘读回旧图。
func (r *ResourceSync) KnowledgeImage(ctx context.Context, id string) (map[string]any, error) {
	r.mu.Lock()
	stopped := r.stopped
	r.mu.Unlock()
	if stopped {
		return nil, errImageUnavailable
	}
	result, err := controlplane.NewResourceClient(r.o.API, r.o.UserID).Knowledge(ctx, "get", map[string]any{"id": id})
	if err != nil {
		return nil, err
	}
	detail, ok := result.(*controlplane.ResourceDetail)
	if !ok {
		return nil, errImageUnavailable
	}
	path, ok := controlplane.ResourcePath(detail.Resource["avatar_path"])
	parsed, err := url.Parse(path)
	if !ok || err != nil || parsed.Path != "/api/v1/kb/"+id+"/avatar" {
		return nil, errImageUnavailable
	}
	return r.resourceImage(ctx, path)
}

// resourceImage 按已核对的路径合并读取，保持读取开始时的版本。
func (r *ResourceSync) resourceImage(ctx context.Context, path string) (map[string]any, error) {
	if err := context.Cause(ctx); err != nil {
		return nil, err
	}
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return nil, errImageUnavailable
	}
	if r.images == nil {
		r.images = &imageCache{entries: map[string]string{}, inflight: map[string]*imageLoad{}, downloads: make(chan struct{}, maxImageDownloads)}
	}
	if dataURL, hit := r.images.entries[path]; hit {
		r.mu.Unlock()
		return map[string]any{"dataUrl": dataURL, "path": path}, nil
	}
	load := r.images.inflight[path]
	if load == nil {
		shared, cancel := context.WithCancel(r.ctx)
		load = &imageLoad{done: make(chan struct{}), cancel: cancel}
		r.images.inflight[path] = load
		go r.loadImage(shared, path, load)
	}
	load.waiters++
	r.mu.Unlock()
	select {
	case <-load.done:
	case <-ctx.Done():
		r.mu.Lock()
		load.waiters--
		if load.waiters == 0 && r.images.inflight[path] == load {
			delete(r.images.inflight, path)
			load.cancel()
		}
		r.mu.Unlock()
		return nil, context.Cause(ctx)
	}
	if load.err != nil {
		return nil, load.err
	}
	return map[string]any{"dataUrl": load.dataURL, "path": path}, nil
}

// versioned：路径带 ?v= 内容摘要时，内容变了路径就变，可以长期缓存；没有摘要的不落盘，免得图换了还一直用旧的。
func versioned(path string) bool {
	parsed, err := url.Parse(path)
	return err == nil && parsed.Query().Get("v") != ""
}

func (r *ResourceSync) loadImage(ctx context.Context, path string, load *imageLoad) {
	defer close(load.done)
	defer load.cancel()
	file := ""
	if versioned(path) {
		file = filepath.Join(imagesDir(r.o.ProfileDir), hashPath(path))
	}
	var data []byte
	err := errImageUnavailable
	contentType := ""
	if file != "" {
		if data, err = os.ReadFile(file); err == nil {
			contentType, err = imageType(data)
		}
	}
	if err != nil {
		data, err = r.fetchImage(ctx, path)
		if err == nil {
			contentType, err = imageType(data)
		}
		if err == nil && file != "" {
			r.saveImage(file, data)
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.images.inflight[path] != load {
		return
	}
	delete(r.images.inflight, path)
	if err != nil {
		load.err = err
		return
	}
	load.dataURL = "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(data)
	r.images.entries[path] = load.dataURL
	r.images.order = append(r.images.order, path)
	r.images.bytes += len(load.dataURL)
	// 按张数和字节一起限：头像接近上限时几十张就能占满，最旧的先出
	for len(r.images.order) > maxImageMemory || (r.images.bytes > maxImageMemoryBytes && len(r.images.order) > 1) {
		oldest := r.images.order[0]
		r.images.bytes -= len(r.images.entries[oldest])
		delete(r.images.entries, oldest)
		r.images.order = r.images.order[1:]
	}
}

func (r *ResourceSync) fetchImage(parent context.Context, path string) ([]byte, error) {
	select {
	case r.images.downloads <- struct{}{}:
		defer func() { <-r.images.downloads }()
	case <-parent.Done():
		return nil, context.Cause(parent)
	}
	ctx, cancel := context.WithTimeout(parent, imageTimeout)
	defer cancel()
	response, err := r.o.API.Fetch(ctx, path, controlplane.RequestOptions{Accept: "image/png, image/jpeg, image/webp, image/gif", Timeout: imageTimeout, NoRedirect: true})
	if err != nil {
		var failure *controlplane.Error
		if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
			return nil, errImageUnavailable
		}
		return nil, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxImageBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxImageBytes {
		r.report("image size "+path, "资源图片超过大小上限，已忽略："+controlplane.DiagnosticURL(path))
		return nil, errImageInvalid
	}
	return data, nil
}

// imageType 按内容判断，不信响应头；只认常见的位图格式。
func imageType(data []byte) (string, error) {
	if len(data) == 0 || len(data) > maxImageBytes {
		return "", errImageInvalid
	}
	contentType := http.DetectContentType(data)
	if !imageTypes[contentType] {
		return "", errImageInvalid
	}
	return contentType, nil
}

// saveImage 写磁盘缓存，失败只影响下次冷启动；先写临时文件再改名，崩溃或磁盘满不会留下截断的图。超出上限回收最旧的。
func (r *ResourceSync) saveImage(file string, data []byte) {
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return
	}
	temp, err := os.CreateTemp(filepath.Dir(file), ".image-*")
	if err != nil {
		return
	}
	_, err = temp.Write(data)
	if closeErr := temp.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(temp.Name(), file)
	}
	if err != nil {
		_ = os.Remove(temp.Name())
		return
	}
	entries, err := os.ReadDir(filepath.Dir(file))
	if err != nil || len(entries) <= maxImageFiles {
		return
	}
	type aged struct {
		name string
		at   time.Time
	}
	files := []aged{}
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() {
			files = append(files, aged{entry.Name(), info.ModTime()})
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].at.Before(files[j].at) })
	for _, item := range files[:max(0, len(files)-maxImageFiles)] {
		_ = os.Remove(filepath.Join(filepath.Dir(file), item.name))
	}
}

func hashPath(path string) string {
	sum := sha256.Sum256([]byte(path))
	return hex.EncodeToString(sum[:])
}
