package resource

import (
	"log/slog"
	"net/http"
	"strconv"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

func TablePageParams(r *http.Request) (int, int, error) {
	page, size, err := web.TablePageParams(r)
	if err != nil {
		return 0, 0, Invalid(err.Error())
	}
	return page, size, nil
}

func PageParams(r *http.Request) (page, size int, err error) {
	return PageParamsWithLimit(r, 100)
}

func PageParamsWithLimit(r *http.Request, maxSize int) (page, size int, err error) {
	page, size = 1, 20
	for _, field := range []struct {
		name  string
		value *int
		max   int
	}{{"page", &page, 1000000}, {"page_size", &size, maxSize}} {
		if raw := r.URL.Query().Get(field.name); raw != "" {
			n, parseErr := strconv.Atoi(raw)
			if parseErr != nil || n < 1 || n > field.max {
				if parseErr != nil {
					slog.WarnContext(r.Context(), "操作失败", "module", "resource", "operation", "PageParamsWithLimit", "error", parseErr)
				}
				return 0, 0, Invalid(field.name + " 无效")
			}
			*field.value = n
		}
	}
	return PageValuesWithLimit(page, size, maxSize)
}

// PageValuesWithLimit 校验非 HTTP 调用方传入的分页参数，默认值由调用方补齐。
func PageValuesWithLimit(page, size, maxSize int) (int, int, error) {
	if page < 1 || page > 1000000 {
		return 0, 0, Invalid("page 无效")
	}
	if size < 1 || size > maxSize {
		return 0, 0, Invalid("page_size 无效")
	}
	return page, size, nil
}

func PageSlice[T any](items []T, page, size int) []T {
	start := (page - 1) * size
	if start >= len(items) {
		return items[:0]
	}
	end := min(start+size, len(items))
	return items[start:end]
}
