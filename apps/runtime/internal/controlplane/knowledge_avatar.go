// [INPUT]: 依赖知识库元信息、可选头像 data URL、既有专家头像校验与 multipart 编码。
// [OUTPUT]: 构造知识库保存请求体；无图保持 JSON，有图使用 metadata 和 avatar 两个表单部分。
// [POS]: 知识库图标上传边界；沿用专家的格式、尺寸和 256 KiB 草稿预算，不查询专家服务端能力，不修改调用方输入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"strings"
)

func knowledgeSaveBody(input map[string]any) ([]byte, http.Header, error) {
	avatar, present := input["avatar"]
	if !present {
		body, err := json.Marshal(input)
		return body, nil, err
	}
	if avatar == nil {
		return nil, nil, errors.New("kb_avatar_invalid")
	}
	if err := validateExpertAvatar(avatar); err != nil {
		return nil, nil, errors.New(strings.Replace(err.Error(), "expert_avatar_", "kb_avatar_", 1))
	}
	header, encoded, _ := strings.Cut(avatar.(string), ",")
	mime := strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64")
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return nil, nil, errors.New("kb_avatar_invalid")
	}
	metadata := make(map[string]any, len(input)-1)
	for key, value := range input {
		if key != "avatar" {
			metadata[key] = value
		}
	}
	encodedMetadata, err := json.Marshal(metadata)
	if err != nil {
		return nil, nil, err
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("metadata", string(encodedMetadata)); err != nil {
		return nil, nil, err
	}
	ext := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[mime]
	part, err := form.CreatePart(map[string][]string{"Content-Disposition": {`form-data; name="avatar"; filename="avatar.` + ext + `"`}, "Content-Type": {mime}})
	if err != nil {
		return nil, nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, nil, err
	}
	if err := form.Close(); err != nil {
		return nil, nil, err
	}
	return body.Bytes(), http.Header{"Content-Type": {form.FormDataContentType()}}, nil
}
