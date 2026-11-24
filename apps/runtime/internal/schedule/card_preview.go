package schedule

import (
	"bytes"
	"encoding/base64"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"path/filepath"
	"strings"
	"unicode"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

type cardPreview struct {
	Image string `json:"image,omitempty"`
	Text  string `json:"text,omitempty"`
}

func previewByteLimit(name string) int {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return 12 << 20
	case ".txt", ".md", ".csv", ".tsv", ".json", ".log":
		return 512
	}
	return 0
}

func makeCardPreview(name string, data []byte) *cardPreview {
	limit := previewByteLimit(name)
	if limit == 0 || len(data) == 0 {
		return nil
	}
	if limit == 512 {
		sample := strings.TrimPrefix(string(bytes.ToValidUTF8(data[:min(len(data), limit)], nil)), "\uFEFF")
		if strings.IndexFunc(sample, func(r rune) bool { return unicode.IsControl(r) && !unicode.IsSpace(r) }) >= 0 {
			return nil
		}
		text := []rune(strings.Join(strings.Fields(sample), " "))
		if len(text) == 0 {
			return nil
		}
		return &cardPreview{Text: string(text[:min(len(text), 96)])}
	}
	if len(data) > limit {
		return nil
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 16_000_000/cfg.Height {
		return nil
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	scale := min(1., 112./float64(cfg.Width), 80./float64(cfg.Height))
	dst := image.NewRGBA(image.Rect(0, 0, max(1, int(float64(cfg.Width)*scale)), max(1, int(float64(cfg.Height)*scale))))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)
	var buf bytes.Buffer
	if jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 78}) != nil {
		return nil
	}
	return &cardPreview{Image: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())}
}
