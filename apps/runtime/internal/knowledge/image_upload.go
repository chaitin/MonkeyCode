// [INPUT]: 依赖服务端图片上传声明、会话工作目录、workspace 路径边界和 os.Root 文件读取。
// [OUTPUT]: 将 kb_upload_image 的模型参数改为 source_path，在执行设备内读取并编码图片。
// [POS]: 知识库图片的文件适配；保留工具名、上游 gateway 和回执，不把图片字节交给模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

const imageUploadTool = "kb_upload_image"
const maxImageBytes = 32 << 20

var errImagePath = errors.New("source_path 必须指向当前会话工作区内的普通图片文件，不支持符号链接")
var errImageSize = errors.New("图片不能为空且不能超过 32 MiB")

// 只适配已核对的两字段上传契约；服务端改变必填参数时不猜测映射。
func imageUploadSchema(tool, schema, properties map[string]json.RawMessage, required []string) bool {
	var kind string
	var data map[string]json.RawMessage
	if json.Unmarshal(schema["type"], &kind) != nil || kind != "object" || len(properties) != 2 || len(required) != 2 ||
		!slices.Contains(required, "kb_id") || !slices.Contains(required, "data_base64") ||
		json.Unmarshal(properties["data_base64"], &data) != nil || json.Unmarshal(data["type"], &kind) != nil || kind != "string" {
		return false
	}
	delete(properties, "data_base64")
	properties["source_path"], _ = json.Marshal(map[string]any{
		"type": "string", "minLength": 1, "maxLength": workspace.ReferencePathMax,
		"description": "执行设备上当前会话工作区内的图片路径；支持相对工作区的路径或工作区内的绝对路径。",
	})
	schema["required"] = json.RawMessage(`["kb_id","source_path"]`)
	schema["additionalProperties"] = json.RawMessage(`false`)
	tool["description"], _ = json.Marshal("上传当前会话工作区内的图片到已选知识库。只需提供 kb_id 和 source_path，文件由执行设备读取并上传。图片最多 32 MiB，支持 PNG/JPEG/GIF/WebP；像素和内容由服务端校验。返回 name、url、mime_type、size_bytes、markdown；需再用文档工具保存 markdown 图片引用，上传本身不修改文档。")
	return true
}

func (p *toolPolicy) imageArguments(ctx context.Context, args map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	var source string
	if len(args) != 2 || json.Unmarshal(args["source_path"], &source) != nil || strings.TrimSpace(source) == "" ||
		len(source) > workspace.ReferencePathMax || strings.ContainsAny(source, "\x00\r\n") {
		return nil, errors.New("图片上传只接受 kb_id 和 source_path，请传文件路径")
	}
	data, err := p.readImage(ctx, source)
	if err != nil {
		return nil, err
	}
	encoded, _ := json.Marshal(base64.StdEncoding.EncodeToString(data))
	return map[string]json.RawMessage{"kb_id": args["kb_id"], "data_base64": encoded}, nil
}

func (p *toolPolicy) readImage(ctx context.Context, source string) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !filepath.IsAbs(p.cwd) {
		return nil, errImagePath
	}
	base, err := workspace.Root(p.cwd)
	if err != nil {
		return nil, errImagePath
	}
	path, err := workspace.Path(base, workspace.InputPath(p.cwd, base, source))
	if err != nil {
		return nil, errImagePath
	}
	relative, err := filepath.Rel(base, path)
	if err != nil {
		return nil, errImagePath
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, errImagePath
	}
	defer root.Close()
	before, err := root.Stat(relative)
	if err != nil || !before.Mode().IsRegular() {
		return nil, errImagePath
	}
	file, err := root.Open(relative)
	if err != nil {
		return nil, errImagePath
	}
	defer file.Close()
	stop := context.AfterFunc(ctx, func() { _ = file.Close() })
	defer stop()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errImagePath
	}
	if info.Size() <= 0 || info.Size() > maxImageBytes {
		return nil, errImageSize
	}
	// 多读一个字节检测文件增长；只分配已核对的文件大小，不读取无界输入。
	data := make([]byte, int(info.Size())+1)
	n, readErr := io.ReadFull(file, data)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	after, err := file.Stat()
	if readErr != io.ErrUnexpectedEOF || int64(n) != info.Size() || err != nil || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return nil, errors.New("图片读取失败或文件已变化，请确认文件后重试")
	}
	data = data[:n]
	switch http.DetectContentType(data) {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return data, nil
	default:
		return nil, errors.New("仅支持 PNG/JPEG/GIF/WebP 图片，图片格式须与内容一致")
	}
}
