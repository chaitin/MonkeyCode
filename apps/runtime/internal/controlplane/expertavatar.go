// [INPUT]: 个人专家头像 data URL、store 的完整图片校验与服务端头像写入能力。
// [OUTPUT]: 校验编码、类型、尺寸和完整图片；写入前拒绝不支持头像的服务端。
// [POS]: 资源保存的头像边界；避免旧服务端忽略字段后误报创建成功，不发起独立头像变更。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const expertAvatarMaxBytes = store.ExpertAvatarMaxBytes

func validateExpertAvatar(value any) error {
	if value == nil {
		return nil
	}
	raw, ok := value.(string)
	header, encoded, found := strings.Cut(raw, ",")
	mime := strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64")
	if !ok || !found || header != "data:"+mime+";base64" || (mime != "image/png" && mime != "image/jpeg" && mime != "image/webp") {
		return errors.New("expert_avatar_invalid")
	}
	if len(encoded) > base64.StdEncoding.EncodedLen(expertAvatarMaxBytes) {
		return errors.New("expert_avatar_too_large")
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(data) == 0 || len(data) > expertAvatarMaxBytes || http.DetectContentType(data) != mime {
		return errors.New("expert_avatar_invalid")
	}
	_, err = store.ExpertAvatarDataURL(data)
	return err
}

func (c *ResourceClient) requireExpertAvatarSupport(ctx context.Context) error {
	return c.requireExpertFeature(ctx, "avatar")
}

func (c *ResourceClient) requireExpertFeature(ctx context.Context, feature string) error {
	response, err := c.api.Fetch(ctx, "/api/v1/experts/"+feature+"-support", RequestOptions{})
	if err != nil {
		var failure *Error
		if errors.As(err, &failure) && (failure.Status == http.StatusNotFound || failure.Status == http.StatusMethodNotAllowed || failure.Status == http.StatusBadRequest && failure.Code == "invalid_reference") {
			return errors.New("expert_" + feature + "_unsupported")
		}
		return err
	}
	defer response.Body.Close()
	var support struct {
		Version   int  `json:"version"`
		Available bool `json:"available"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&support) != nil || support.Version != 1 {
		return errors.New("expert_" + feature + "_unsupported")
	}
	if !support.Available {
		return errors.New("expert_" + feature + "_unavailable")
	}
	return nil
}
