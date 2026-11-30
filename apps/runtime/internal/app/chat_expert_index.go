package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

const expertPageSize = 20

type expertTextRow struct {
	ID, Name, Description, Origin, Scope string
	Names, Descriptions                  controlplane.Localized
	Builtin, Owned                       bool
}

func (r expertTextRow) display(lang string) map[string]any {
	return map[string]any{"id": r.ID, "name": session.LocalizedExpertText(r.Names, lang, r.Name), "description": session.LocalizedExpertText(r.Descriptions, lang, r.Description), "origin": r.Origin, "scope": r.Scope, "builtin": r.Builtin, "read_only": !r.Owned}
}

type expertDocument struct {
	expertTextRow
	names []string
	text  string
}
type expertTextIndex struct {
	docs        []expertDocument
	byID        map[string]int
	postings    map[uint64][]int
	fingerprint string
}

// 单字也可搜索；双字连续片段先缩小候选，再核对原文，保留中文及英文子串语义。
func expertGrams(s string, visit func(uint64)) {
	var prev uint64
	for _, r := range s {
		c := uint64(r) + 1
		visit(c)
		if prev != 0 {
			visit(prev<<32 | c)
		}
		prev = c
	}
}

func newExpertTextIndex(rows []expertTextRow) *expertTextIndex {
	slices.SortFunc(rows, func(a, b expertTextRow) int { return strings.Compare(a.ID, b.ID) })
	x := &expertTextIndex{docs: make([]expertDocument, 0, len(rows)), byID: make(map[string]int, len(rows)), postings: map[uint64][]int{}}
	digest := sha256.New()
	enc := json.NewEncoder(digest)
	for i, r := range rows {
		_ = enc.Encode(r) // 只含值类型；JSON 对翻译键排序，未变化的目录重建后仍可翻页。
		names := []string{strings.ToLower(r.ID), strings.ToLower(r.Name)}
		for _, n := range r.Names {
			names = append(names, strings.ToLower(n))
		}
		fields := append(slices.Clone(names), strings.ToLower(r.Description))
		for _, d := range r.Descriptions {
			fields = append(fields, strings.ToLower(d))
		}
		body := strings.Join(fields, "\n")
		x.docs = append(x.docs, expertDocument{r, names, body})
		x.byID[r.ID] = i
		expertGrams(body, func(k uint64) {
			list := x.postings[k]
			if len(list) == 0 || list[len(list)-1] != i {
				x.postings[k] = append(list, i)
			}
		})
	}
	x.fingerprint = hex.EncodeToString(digest.Sum(nil))
	return x
}

// 目录会定期重发；只有可搜索文本、归属或可见集合确实变了才重建倒排表。
func (x *expertTextIndex) unchanged(rows []expertTextRow) bool {
	if len(rows) != len(x.docs) {
		return false
	}
	for _, r := range rows {
		i, ok := x.byID[r.ID]
		if !ok {
			return false
		}
		old := &x.docs[i]
		if old.Name != r.Name || old.Description != r.Description || old.Scope != r.Scope || old.Origin != r.Origin || old.Builtin != r.Builtin || old.Owned != r.Owned || !maps.Equal(old.Names, r.Names) || !maps.Equal(old.Descriptions, r.Descriptions) {
			return false
		}
	}
	return true
}

type expertResultPage struct {
	Results    []map[string]any `json:"results"`
	Total      int              `json:"total"`
	NextCursor string           `json:"next_cursor,omitempty"`
}

func (x *expertTextIndex) page(query, lang, cursor string) (expertResultPage, error) {
	q := strings.ToLower(strings.TrimSpace(query))
	terms := strings.FieldsFunc(q, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	signature := fmt.Sprintf("%x", sha256.Sum256([]byte(x.fingerprint+"\x00"+lang+"\x00"+q)))
	start := 0
	var err error
	if cursor != "" {
		prefix, offset, ok := strings.Cut(cursor, ":")
		start, err = strconv.Atoi(offset)
		if !ok || prefix != signature || err != nil || start <= 0 || start%expertPageSize != 0 {
			return expertResultPage{}, errors.New("翻页凭据无效或目录已变化，请从第一页重新查询")
		}
	}
	page := expertResultPage{Results: []map[string]any{}}
	var buckets [3][]int
	if q == "" {
		page.Total = len(x.docs)
	} else {
		grams := terms
		if len(grams) == 0 {
			grams = []string{q}
		}
		var candidates []int
		selected := false
		for _, term := range grams {
			expertGrams(term, func(k uint64) {
				p := x.postings[k]
				if !selected || len(p) < len(candidates) {
					selected = true
					candidates = p
				}
			})
		}
		for _, i := range candidates {
			d := &x.docs[i]
			rank := 2
			switch {
			case slices.Contains(d.names, q):
				rank = 0
			case strings.Contains(d.text, q):
				rank = 1
			default:
				all := len(terms) > 0
				for _, term := range terms {
					if !strings.Contains(d.text, term) {
						all = false
						break
					}
				}
				if !all {
					continue
				}
			}
			buckets[rank] = append(buckets[rank], i)
			page.Total++
		}
	}
	if cursor != "" && start >= page.Total {
		return expertResultPage{}, errors.New("翻页超出范围")
	}
	appendRow := func(i int) {
		r := x.docs[i].display(lang)
		s := r["description"].(string)
		if len(s) > 240 {
			rs := []rune(s)
			if len(rs) > 240 {
				r["description"] = string(rs[:240]) + "…"
			}
		}
		page.Results = append(page.Results, r)
	}
	if q == "" {
		for i := start; i < min(start+expertPageSize, page.Total); i++ {
			appendRow(i)
		}
	} else {
		skip := start
		for _, bucket := range buckets {
			if skip >= len(bucket) {
				skip -= len(bucket)
				continue
			}
			for _, i := range bucket[skip:] {
				if len(page.Results) == expertPageSize {
					break
				}
				appendRow(i)
			}
			skip = 0
		}
	}
	if start+len(page.Results) < page.Total {
		page.NextCursor = signature + ":" + strconv.Itoa(start+len(page.Results))
	}
	return page, nil
}
