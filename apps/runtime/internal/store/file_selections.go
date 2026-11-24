package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"regexp"
	"strings"
	"unicode/utf8"
)

// SourceSelection uses one-based Unicode columns and excludes the end position.
type SourceSelection struct {
	Path        string  `json:"path"`
	StartLine   int     `json:"startLine"`
	StartColumn int     `json:"startColumn"`
	EndLine     int     `json:"endLine"`
	EndColumn   int     `json:"endColumn"`
	Text        *string `json:"text,omitempty"`
	SHA256      string  `json:"sha256,omitempty"`
}

var sourceDigest = regexp.MustCompile("^[0-9a-f]{64}$")

func ParseSourceSelections(raw json.RawMessage) ([]SourceSelection, error) {
	if raw == nil {
		return nil, nil
	}
	var selections []SourceSelection
	invalid := errors.New("invalid_file_selection")
	if json.Unmarshal(raw, &selections) != nil || selections == nil || len(selections) > 8 {
		return nil, invalid
	}
	for _, s := range selections {
		if !fs.ValidPath(s.Path) || s.Path == "." || strings.HasPrefix(s.Path, "@temporary/") || strings.ContainsAny(s.Path, "\\:") || len(s.Path) > 4096 || strings.IndexFunc(s.Path, func(r rune) bool { return r < 32 }) >= 0 || s.StartLine < 1 || s.StartColumn < 1 || s.EndColumn < 1 || s.EndLine < s.StartLine || s.EndLine == s.StartLine && s.EndColumn <= s.StartColumn {
			return nil, invalid
		}
		if s.Text == nil {
			if !sourceDigest.MatchString(s.SHA256) {
				return nil, invalid
			}
		} else if s.SHA256 != "" || *s.Text == "" || utf8.RuneCountInString(*s.Text) > 4096 {
			return nil, invalid
		}
	}
	return selections, nil
}
