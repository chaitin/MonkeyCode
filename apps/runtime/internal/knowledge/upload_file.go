// [INPUT]: 依赖会话工作区边界、os.Root 和调用方取消信号。
// [OUTPUT]: 校验路径参数，按本地与上游限额读取最多 100 MiB 的普通文件，返回工作区相对路径与原始字节。
// [POS]: 图片引用与原件导入共用的本地读取边界。路径不发往上游。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

const maxUploadBytes = 100 << 20

var errUploadPath = errors.New("source_path 必须指向当前会话工作区内的普通文件，不支持符号链接")

func uploadSource(raw json.RawMessage) (string, error) {
	var path string
	if json.Unmarshal(raw, &path) != nil || strings.TrimSpace(path) == "" || len(path) > workspace.ReferencePathMax || strings.ContainsAny(path, "\x00\r\n") {
		return "", errUploadPath
	}
	return path, nil
}

func sourcePathSchema() json.RawMessage {
	raw, _ := json.Marshal(map[string]any{"type": "string", "minLength": 1, "maxLength": workspace.ReferencePathMax, "description": "执行设备上当前会话工作区内的非空文件路径。客户端最多读取 100 MiB，同时遵守服务端上传上限。"})
	return raw
}

func (p *toolPolicy) readUploadFile(ctx context.Context, source string, maxEncoded int) (string, []byte, error) {
	if err := ctx.Err(); err != nil {
		return "", nil, err
	}
	if !filepath.IsAbs(p.cwd) {
		return "", nil, errUploadPath
	}
	base, err := workspace.Root(p.cwd)
	if err != nil {
		return "", nil, errUploadPath
	}
	path, err := workspace.Path(base, workspace.InputPath(p.cwd, base, source))
	if err != nil {
		return "", nil, errUploadPath
	}
	relative, err := filepath.Rel(base, path)
	if err != nil {
		return "", nil, errUploadPath
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return "", nil, errUploadPath
	}
	defer root.Close()
	before, err := root.Stat(relative)
	if err != nil || !before.Mode().IsRegular() {
		return "", nil, errUploadPath
	}
	file, err := root.Open(relative)
	if err != nil {
		return "", nil, errUploadPath
	}
	defer file.Close()
	stop := context.AfterFunc(ctx, func() { _ = file.Close() })
	defer stop()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || !os.SameFile(before, info) {
		return "", nil, errUploadPath
	}
	if info.Size() <= 0 || info.Size() > maxUploadBytes {
		return "", nil, errors.New("文件不能为空且不能超过 100 MiB")
	}
	if base64.StdEncoding.EncodedLen(int(info.Size())) > maxEncoded {
		return "", nil, errors.New("文件超过当前服务端的上传上限")
	}
	// 多读一个字节检测文件增长；只分配已核对的文件大小，不读取无界输入。
	data := make([]byte, int(info.Size())+1)
	n, readErr := io.ReadFull(file, data)
	if err := ctx.Err(); err != nil {
		return "", nil, err
	}
	after, err := file.Stat()
	if readErr != io.ErrUnexpectedEOF || int64(n) != info.Size() || err != nil || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return "", nil, errors.New("文件读取失败或文件已变化，请确认文件后重试")
	}
	return relative, data[:n], nil
}
