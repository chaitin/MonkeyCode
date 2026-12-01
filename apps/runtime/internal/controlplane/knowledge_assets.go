// [INPUT]: 依赖知识库 ID、服务端内容图片名与当前账号的 API 传输。
// [OUTPUT]: 按固定资源路径读取至多 100 MiB 的位图，返回 data URL 与原始路径。
// [POS]: 知识库正文图片的账号读取边界；每次由服务端验权，不缓存、不跟随跳转。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"regexp"
)

const knowledgeAssetMaxBytes = knowledgeFileLimit

var knowledgeAssetName = regexp.MustCompile(`^[a-f0-9]{64}\.(png|jpg|gif|webp)$`)

func (c *ResourceClient) knowledgeAsset(ctx context.Context, id, name string) (map[string]any, error) {
	if !knowledgeAssetName.MatchString(name) {
		return nil, ErrKnowledgeInput
	}
	path := "/api/kb/" + id + "/assets/" + name
	response, err := c.api.Fetch(ctx, path, RequestOptions{Accept: "image/png, image/jpeg, image/gif, image/webp", NoRedirect: true, Timeout: knowledgeFileReadTimeout})
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	invalid := errors.New("invalid_knowledge_image")
	if response.StatusCode != http.StatusOK || response.ContentLength > knowledgeAssetMaxBytes {
		return nil, invalid
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, knowledgeAssetMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || len(data) > knowledgeAssetMaxBytes {
		return nil, invalid
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return map[string]any{"path": path, "dataUrl": "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)}, nil
	default:
		return nil, invalid
	}
}
