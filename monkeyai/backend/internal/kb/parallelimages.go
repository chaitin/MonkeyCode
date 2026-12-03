package kb

import (
	"context"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"log/slog"
	"strings"
	"sync"
	"time"
)

// Extract and validate before any model calls. The final pass uses only cached
// results, so completion order cannot change image positions in the document.
func describeDocumentImagesParallel(ctx context.Context, content, kind string, concurrency int, describe func(context.Context, []byte, string) (string, error)) (string, error) {
	batch := newImageLearningBatch()
	_, err := transformDocumentImages(content, kind, func(data []byte, mime string) (string, error) {
		batch.add(imageHash(data), func(attempt context.Context) (string, error) { return describe(attempt, data, mime) })
		return "图片待识别", nil
	}, true)
	if err != nil {
		return "", err
	}
	if err = batch.run(ctx, concurrency); err != nil {
		return "", err
	}
	return transformDocumentImages(content, kind, func(data []byte, _ string) (string, error) { return batch.results[imageHash(data)].result, nil }, true)
}

type imageLearningTask struct {
	describe func(context.Context) (string, error)
	result   string
}

// One batch owns de-duplication, bounded workers and per-image failure handling.
// Adapters collect references first and render results only after run returns.
type imageLearningBatch struct {
	tasks   []*imageLearningTask
	results map[string]*imageLearningTask
}

func newImageLearningBatch() *imageLearningBatch {
	return &imageLearningBatch{results: map[string]*imageLearningTask{}}
}
func (b *imageLearningBatch) add(key string, describe func(context.Context) (string, error)) {
	if b.results[key] != nil {
		return
	}
	task := &imageLearningTask{describe: describe}
	b.results[key] = task
	b.tasks = append(b.tasks, task)
}
func (b *imageLearningBatch) run(ctx context.Context, concurrency int) error {
	jobs := make(chan int, len(b.tasks))
	for i := range b.tasks {
		jobs <- i
	}
	close(jobs)
	var wg sync.WaitGroup
	for i := 0; i < min(max(concurrency, 1), 20, len(b.tasks)); i++ {
		wg.Go(func() {
			for index := range jobs {
				task := b.tasks[index]
				result, err := describeImageWithRetries(ctx, index+1, task.describe)
				if err != nil {
					return
				}
				task.result = result
			}
		})
	}
	wg.Wait()
	return ctx.Err()
}

// A failed image contributes a visible placeholder, never aborts its siblings.
func describeImageWithRetries(ctx context.Context, index int, describe func(context.Context) (string, error)) (string, error) {
	for attempt := 1; attempt <= 3; attempt++ {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		imageCtx, stop := context.WithTimeout(ctx, 60*time.Second)
		result, err := describe(imageCtx)
		if imageCtx.Err() != nil {
			err = imageCtx.Err()
		}
		stop()
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if err == nil {
			result, err = validateImportText([]byte(result))
		}
		if err == nil && strings.Contains(strings.ToLower(result), "data:image/") {
			err = resource.Invalid("图片描述不能包含内嵌图片数据")
		}
		if err == nil {
			return result, nil
		}
		slog.WarnContext(ctx, "文档图片识别失败", "image_index", index, "attempt", attempt, "error", err)
	}
	return "图片识别失败：已尝试 3 次，未生成描述", nil
}
