// [INPUT]: 专家头像原始字节、标准库 PNG/JPEG 与 x/image 的 WebP 解码器。
// [OUTPUT]: ExpertAvatarDataURL 校验完整图片及上传预算，返回可直接保存的 data URL。
// [POS]: ZIP 导入和资源保存共用的头像边界；先限尺寸再完整解码，不写磁盘。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"

	_ "golang.org/x/image/webp"
)

const ExpertAvatarMaxBytes = 256 << 10
const expertAvatarMaxEdge = 512

func ExpertAvatarDataURL(data []byte) (string, error) {
	if len(data) > ExpertAvatarMaxBytes {
		return "", errors.New("expert_avatar_too_large")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") || config.Width <= 0 || config.Height <= 0 {
		return "", errors.New("expert_avatar_invalid")
	}
	if config.Width > expertAvatarMaxEdge || config.Height > expertAvatarMaxEdge {
		return "", errors.New("expert_avatar_too_large")
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return "", errors.New("expert_avatar_invalid")
	}
	return "data:image/" + format + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}
