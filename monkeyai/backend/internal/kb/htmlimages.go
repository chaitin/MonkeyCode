package kb

import (
	"context"
	"io"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"golang.org/x/net/html"
)

// Preserve source bytes outside image tags, including the position of each image.
func replaceHTMLImages(content string, describe func(string) (string, error)) (string, error) {
	return replaceHTMLImagesMatching(content, embeddedImage, describe)
}

func replaceHTMLImagesMatching(content string, matches func(string) bool, describe func(string) (string, error)) (string, error) {
	z := html.NewTokenizer(strings.NewReader(content))
	var out strings.Builder
	for {
		kind := z.Next()
		if kind == html.ErrorToken {
			if z.Err() != io.EOF {
				return "", z.Err()
			}
			break
		}
		raw := string(z.Raw())
		replacement := raw
		if kind == html.StartTagToken || kind == html.SelfClosingTagToken {
			token := z.Token()
			if token.Data == "img" {
				for _, attr := range token.Attr {
					source := strings.TrimSpace(attr.Val)
					if attr.Key != "src" || !matches(source) {
						continue
					}
					value, err := describe(source)
					if err != nil {
						return "", err
					}

					replacement = "<span>" + html.EscapeString("[图片描述："+value+"]") + "</span>"
					break
				}
			}
		}
		out.WriteString(replacement)
		if out.Len() > importContentLimit {
			return "", resource.Invalid("转换后的正文超过 16 MiB")
		}
	}
	result := out.String()

	return result, nil
}

func (s *Service) describeLearningImages(ctx context.Context, document, book resource.Object) (string, error) {
	concurrency, err := s.visionConcurrency(ctx)
	if err != nil {
		return "", err
	}
	return describeDocumentImagesParallel(ctx, document.String("content"), document.String("file_type"), concurrency, func(ctx context.Context, data []byte, mime string) (string, error) {
		if s.vision == nil {
			return "", resource.Invalid("知识库图片解析服务不可用")
		}
		actor := document.String("created_by_user_id")
		// 快照中的内嵌图片已经在正文里，不再写入只读知识库。
		if book.String("snapshot_expert_id") != "" {
			return s.describeVisionImage(ctx, book.String("owner_user_id"), mime, data)
		}
		if _, err := s.storeContentImage(ctx, actor, document.String("kb_id"), book.String("ownership_type") == "system", func() ([]byte, error) { return data, nil }); err != nil {
			return "", err
		}
		return s.describeVisionImage(ctx, actor, mime, data)
	})
}

// Markdown code and comments must not turn example tags into vision requests.
func replaceMarkdownHTMLImages(content string, matches func(string) bool, describe func(string) (string, error)) (string, error) {
	spans := importHTMLImage.FindAllStringIndex(importLinkSource(content), -1)
	for i := len(spans) - 1; i >= 0; i-- {
		span := spans[i]
		if importEscaped(content, span[0]) {
			continue
		}
		replacement, err := replaceHTMLImagesMatching(content[span[0]:span[1]], matches, describe)
		if err != nil {
			return "", err
		}
		content = content[:span[0]] + replacement + content[span[1]:]
	}
	return content, nil
}
