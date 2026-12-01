// [INPUT]: 依赖服务端 kb_upload_file 声明、会话身份与工作区有界文件读取。
// [OUTPUT]: 用 source_path 导入原件，按目录声明兼容全局与显式视觉模型，保留签名上下文续传和临时上传入口。
// [POS]: 知识库原件导入适配。在执行设备生成文件参数及重试键，模型只接触路径、选项与回执。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
)

const fileImportTool = "kb_upload_file"

func fileImportSchema(tool, schema, properties map[string]json.RawMessage, required []string) bool {
	var schemaType string
	if json.Unmarshal(schema["type"], &schemaType) != nil || schemaType != "object" || !slices.Equal(required, []string{"kb_id"}) {
		return false
	}
	fields := []string{"file_name", "data_base64", "upload_key", "import_context", "title"}
	imageHint := "JPG、PNG、WebP 图片使用知识库全局视觉模型。"
	if _, legacy := properties["model_id"]; legacy {
		fields = append(fields, "model_id")
		imageHint = "JPG、PNG 图片须明确选择视觉 model_id。"
	}
	if len(properties) != len(fields)+2 { // kb_id、parent_id 另行校验。
		return false
	}
	for _, key := range fields {
		var prop struct{ Type string }
		if json.Unmarshal(properties[key], &prop) != nil || prop.Type != "string" {
			return false
		}
	}
	if _, ok := properties["parent_id"]; !ok {
		return false
	}
	for key, description := range map[string]string{
		"upload_key":     "可选。重试同一次导入时复用；另存副本或 restart_required 时提供新键。",
		"import_context": "用服务端返回的签名上下文继续导入，与 source_path 互斥。",
	} {
		var prop map[string]json.RawMessage
		_ = json.Unmarshal(properties[key], &prop)
		prop["description"], _ = json.Marshal(description)
		properties[key], _ = json.Marshal(prop)
	}
	schema["additionalProperties"] = json.RawMessage(`false`)
	delete(properties, "file_name")
	delete(properties, "data_base64")
	properties["source_path"] = sourcePathSchema()
	tool["description"], _ = json.Marshal("将会话工作区内的文件导入已选知识库。提供 kb_id、source_path，可附 title、parent_id。支持 TXT、Markdown、HTML、SVG、CSV、DOCX、XLS、XLSX、PPTX、PDF。" + imageHint + "图片解析可能计费，失败后不要自动重试。相同文件和选项在本会话复用上传键；另存副本或服务端要求重新开始导入时，指定新的 32 位十六进制 upload_key。也可只传 kb_id 获取临时上传入口，或使用 import_context 继续先前的导入。pending 时按 poll_after_seconds 用 task_context 调用 kb_get_file_import_status；completed 返回 document_id。")
	return true
}

func (p *toolPolicy) fileImportArguments(ctx context.Context, args map[string]json.RawMessage, rule toolRule) ([]byte, error) {
	for key := range args {
		switch key {
		case "kb_id", "source_path", "import_context", "upload_key", "title", "parent_id":
		case "model_id":
			if !rule.legacyImageModel {
				return nil, errors.New("知识库使用全局视觉模型，请移除 model_id")
			}
		default:
			return nil, errors.New("原件导入只接受文件路径或导入上下文及目标选项")
		}
	}
	raw, local := args["source_path"]
	if !local {
		// 临时上传入口和签名上下文沿用上游协议。
		return nil, nil
	}
	if _, resume := args["import_context"]; resume {
		return nil, errors.New("source_path 和 import_context 只能提供一项")
	}
	source, err := uploadSource(raw)
	if err != nil {
		return nil, err
	}
	var key, title, parent, model string
	for field, dst := range map[string]*string{"upload_key": &key, "title": &title, "parent_id": &parent, "model_id": &model} {
		if value, ok := args[field]; ok && json.Unmarshal(value, dst) != nil {
			return nil, errors.New("原件导入选项无效")
		}
	}
	if _, supplied := args["upload_key"]; supplied {
		if nonce, err := hex.DecodeString(key); err != nil || len(nonce) != 16 {
			return nil, errors.New("upload_key 须为 32 位十六进制字符")
		}
	}
	path, data, err := p.readUploadFile(ctx, source, rule.maxEncodedUpload)
	if err != nil {
		return nil, err
	}
	name := filepath.Base(path)
	switch strings.ToLower(filepath.Ext(name)) {
	case ".txt", ".md", ".markdown", ".html", ".htm", ".svg", ".csv", ".docx", ".xls", ".xlsx", ".pptx", ".pdf":
	case ".jpg", ".jpeg", ".png":
		if rule.legacyImageModel && strings.TrimSpace(model) == "" {
			return nil, errors.New("导入图片需要选择视觉模型 model_id")
		}
	case ".webp":
		if rule.legacyImageModel {
			return nil, errors.New("当前服务端不支持 WebP 原件")
		}
	default:
		return nil, errors.New("知识库不支持此原件格式")
	}
	if key == "" {
		// 服务端另将账号、库、文件名及内容摘要纳入文档标识。
		intent, _ := json.Marshal([]string{p.sessionID, p.cwd, filepath.ToSlash(path), title, parent, model})
		sum := sha256.Sum256(intent)
		args["upload_key"], _ = json.Marshal(hex.EncodeToString(sum[:16]))
	}
	delete(args, "source_path")
	args["file_name"], _ = json.Marshal(name)
	return data, nil
}
