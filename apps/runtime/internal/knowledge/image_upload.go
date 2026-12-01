// [INPUT]: 依赖服务端图片上传声明、工作区文件读取及图片 MIME 检查。
// [OUTPUT]: 将 kb_upload_image 的模型参数改为 source_path，在执行设备内读取并编码图片。
// [POS]: 知识库图片的文件适配；保留工具名、上游 gateway 和回执，不把图片字节交给模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
)

const imageUploadTool = "kb_upload_image"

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
	properties["source_path"] = sourcePathSchema()
	schema["required"] = json.RawMessage(`["kb_id","source_path"]`)
	schema["additionalProperties"] = json.RawMessage(`false`)
	tool["description"], _ = json.Marshal("上传当前会话工作区内的图片到已选知识库。只需提供 kb_id 和 source_path，文件由执行设备读取并上传。图片最多 32 MiB，支持 PNG/JPEG/GIF/WebP；像素和内容由服务端校验。返回 name、url、mime_type、size_bytes、markdown；需再用文档工具保存 markdown 图片引用，上传本身不修改文档。")
	return true
}

func (p *toolPolicy) imageArguments(ctx context.Context, args map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	source, err := uploadSource(args["source_path"])
	if len(args) != 2 || err != nil {
		return nil, errors.New("图片上传只接受 kb_id 和 source_path，请传文件路径")
	}
	_, data, err := p.readUploadFile(ctx, source)
	if err != nil {
		return nil, err
	}
	switch http.DetectContentType(data) {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return nil, errors.New("仅支持 PNG/JPEG/GIF/WebP 图片，图片格式须与内容一致")
	}
	encoded, _ := json.Marshal(data)
	return map[string]json.RawMessage{"kb_id": args["kb_id"], "data_base64": encoded}, nil
}
