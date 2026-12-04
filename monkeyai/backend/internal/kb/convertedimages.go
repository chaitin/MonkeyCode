package kb

import (
	"context"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func convertedFileType(kind string) bool {
	switch kind {
	case "pdf", "docx", "pptx", "xls", "xlsx":
		return true
	}
	return false
}

// Converted images must be references to this knowledge base's managed assets.
// Read object storage directly; never issue HTTP requests for document links.
func (s *Service) describeConvertedImages(ctx context.Context, document, book resource.Object) (string, error) {
	concurrency, err := s.visionConcurrency(ctx)
	if err != nil {
		return "", err
	}
	return describeStoredImages(ctx, document.String("content"), document.String("kb_id"), concurrency, func(attempt context.Context, name string) (string, error) {
		c := importContext{Actor: document.String("created_by_user_id"), KB: document.String("kb_id"), Admin: book.String("ownership_type") == "system"}
		if book.String("snapshot_expert_id") != "" {
			c.Actor = book.String("owner_user_id")
		} else if err := s.importAccess(attempt, c); err != nil {
			return "", err
		}
		data, mime, err := s.readBookAsset(attempt, book, name)
		if err != nil {
			return "", err
		}
		if _, _, err = readContentImage(data); err != nil {
			return "", err
		}
		return s.describeVisionImage(attempt, c.Actor, mime, data)
	})
}

func describeStoredImages(ctx context.Context, content, kbID string, concurrency int, describe func(context.Context, string) (string, error)) (string, error) {
	batch := newImageLearningBatch()
	invalid := map[string]string{}
	// Only actual image nodes are selected; ordinary links and code are not images.
	render := func(resolve func(string) (string, error)) (string, error) {
		return replaceAllMarkdownImages(content, func(string) bool { return true }, resolve)
	}
	prefix := "/api/kb/" + kbID + "/assets/"
	_, err := render(func(source string) (string, error) {
		name := strings.TrimPrefix(source, prefix)
		if !strings.HasPrefix(source, prefix) || !assetName.MatchString(name) {
			invalid[source] = "图片解析失败：图片引用不属于当前知识库或格式无效"
		} else {
			batch.add(source, func(attempt context.Context) (string, error) { return describe(attempt, name) })
		}
		return "图片待识别", nil
	})
	if err != nil {
		return "", err
	}
	if err = batch.run(ctx, concurrency); err != nil {
		return "", err
	}
	result, err := render(func(source string) (string, error) {
		if reason, ok := invalid[source]; ok {
			return reason, nil
		}
		return batch.results[source].result, nil
	})
	if err != nil {
		return "", err
	}
	if len(result) > importContentLimit {
		return "", resource.Invalid("转换后的学习文本超过 16 MiB")
	}
	return result, nil
}
