package web

import (
	"net/http/httptest"
	"testing"
)

func TestTablePageExportBounds(t *testing.T) {
	for _, tc := range []struct {
		query      string
		page, size int
	}{
		{"", 1, 20}, {"page=1&page_size=5000", 1, 5000}, {"page=429497&page_size=5000", 429497, 5000},
		{"page=429498&page_size=5000", 0, 0}, {"page_size=5001", 0, 0}, {"page_size=-1", 0, 0},
	} {
		p, s, err := TablePageParams(httptest.NewRequest("GET", "/?"+tc.query, nil))
		if (err != nil) != (tc.size == 0) || p != tc.page || s != tc.size {
			t.Errorf("%s: got %d, %d, %v", tc.query, p, s, err)
		}
	}
}
