// [INPUT]: 真实图片编码器、小型 WebP 夹具与共用头像校验。
// [OUTPUT]: 验证三种上传格式、完整解码、尺寸和体积边界，不接受仅有图片头的损坏文件。
// [POS]: ZIP 导入和资源保存共用的图片契约回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

const expertTestWebP = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"

func expertTestPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestExpertAvatarDataURL(t *testing.T) {
	var jpegData bytes.Buffer
	if err := jpeg.Encode(&jpegData, image.NewRGBA(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	webpData, err := base64.StdEncoding.DecodeString(expertTestWebP)
	if err != nil {
		t.Fatal(err)
	}
	for format, data := range map[string][]byte{"png": expertTestPNG(t, 512, 512), "jpeg": jpegData.Bytes(), "webp": webpData} {
		got, err := ExpertAvatarDataURL(data)
		if err != nil || got != "data:image/"+format+";base64,"+base64.StdEncoding.EncodeToString(data) {
			t.Fatalf("%s: %v", format, err)
		}
	}
}

func TestExpertAvatarRejectsInvalidImagesBeforeFullDecode(t *testing.T) {
	var gifData bytes.Buffer
	if err := gif.Encode(&gifData, image.NewRGBA(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{
		"empty": nil, "text": []byte("not an image"), "gif": gifData.Bytes(),
		"truncated": expertTestPNG(t, 2, 2)[:33],
		"wide":      expertTestPNG(t, 513, 1), "tall": expertTestPNG(t, 1, 513),
		"large": []byte(strings.Repeat("x", ExpertAvatarMaxBytes+1)),
	} {
		t.Run(name, func(t *testing.T) {
			_, err := ExpertAvatarDataURL(data)
			want := "expert_avatar_invalid"
			if name == "wide" || name == "tall" || name == "large" {
				want = "expert_avatar_too_large"
			}
			if err == nil || err.Error() != want {
				t.Fatalf("want %s, got %v", want, err)
			}
		})
	}
}
