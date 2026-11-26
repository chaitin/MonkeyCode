package web

import (
	"errors"
	"math"
	"net/http"
	"strconv"
)

const MaxTablePageSize = 5000

// TablePageParams is shared only by the admin lists supporting CSV export.
func TablePageParams(r *http.Request) (int, int, error) {
	q := r.URL.Query()
	page, size := 1, 20
	for _, f := range []struct {
		key    string
		target *int
		max    int
	}{{"page", &page, 1_000_000}, {"page_size", &size, MaxTablePageSize}} {
		if q.Has(f.key) {
			n, err := strconv.Atoi(q.Get(f.key))
			if err != nil || n < 1 || n > f.max {
				return 0, 0, errors.New(f.key + " 无效")
			}
			*f.target = n
		}
	}
	// SQL list queries use a signed 32-bit offset.
	if int64(page-1)*int64(size) > math.MaxInt32 {
		return 0, 0, errors.New("分页偏移量超出范围")
	}
	return page, size, nil
}
