// [INPUT]: 接收截图批注元数据、固定附件及日志快照。
// [OUTPUT]: 有界校验、实际点击点保真、文字投影及历史快照恢复；不把几何及底图交给引擎。
// [POS]: 批注贯穿草稿、队列、实时消息及历史重建的共享边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type BrowserAnnotationRect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}
type BrowserAnnotationPoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type BrowserAnnotationItem struct {
	ID     string                  `json:"id"`
	Number int                     `json:"number"`
	Text   string                  `json:"text"`
	Rect   BrowserAnnotationRect   `json:"rect"`
	Point  *BrowserAnnotationPoint `json:"point,omitempty"`
}
type BrowserAnnotation struct {
	Version    int                     `json:"version"`
	ID         string                  `json:"id"`
	URL        string                  `json:"url"`
	Title      string                  `json:"title"`
	CapturedAt float64                 `json:"capturedAt"`
	Width      int                     `json:"width"`
	Height     int                     `json:"height"`
	BaseURI    string                  `json:"baseUri,omitempty"`
	Items      []BrowserAnnotationItem `json:"items"`
}

func ParseBrowserAnnotation(raw json.RawMessage) (*BrowserAnnotation, error) {
	bad := errors.New("invalid_browser_annotation")
	var a BrowserAnnotation
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&a) != nil || a.Version != 1 || !sessionID.MatchString(a.ID) || len(a.ID) > 80 ||
		len(a.URL) > 8192 || len(a.Title) > 4096 || a.CapturedAt < 0 || math.IsNaN(a.CapturedAt) || math.IsInf(a.CapturedAt, 0) ||
		a.Width < 1 || a.Height < 1 || a.Width > 8192 || a.Height > 8192 || int64(a.Width)*int64(a.Height) > 16000000 ||
		len(a.BaseURI) > 8192 || len(a.Items) == 0 || len(a.Items) > 32 {
		return nil, bad
	}
	ids, numbers, total := map[string]bool{}, map[int]bool{}, 0
	for _, item := range a.Items {
		r := item.Rect
		if !sessionID.MatchString(item.ID) || len(item.ID) > 80 || ids[item.ID] || item.Number < 1 || item.Number > 10000 || numbers[item.Number] ||
			strings.TrimSpace(item.Text) == "" || utf8.RuneCountInString(item.Text) > 2000 || r.X < 0 || r.Y < 0 || r.Width <= 0 || r.Height <= 0 ||
			r.X+r.Width > 1.000001 || r.Y+r.Height > 1.000001 {
			return nil, bad
		}
		if p := item.Point; p != nil && (p.X < 0 || p.X > 1 || p.Y < 0 || p.Y > 1 || math.IsNaN(p.X) || math.IsNaN(p.Y) || math.IsInf(p.X, 0) || math.IsInf(p.Y, 0)) {
			return nil, bad
		}
		total += utf8.RuneCountInString(item.Text)
		ids[item.ID], numbers[item.Number] = true, true
	}
	if total > 16000 {
		return nil, bad
	}
	return &a, nil
}
func (a *BrowserAnnotation) Prompt() string {
	lines := []string{"网页截图批注（编号对应图片中的标记）："}
	for _, item := range a.Items {
		lines = append(lines, fmt.Sprintf("%d. %s", item.Number, item.Text))
	}
	return strings.Join(lines, "\n")
}

type InputSnapshot struct {
	Text        string             `json:"text"`
	Attachments []QueuedAttachment `json:"attachments"`
}

func AnnotationInputSnapshot(message QueuedMessage) *InputSnapshot {
	for _, file := range message.Attachments {
		if file.BrowserAnnotation != nil {
			return &InputSnapshot{Text: message.Text, Attachments: message.Attachments}
		}
	}
	return nil
}
func applyAnnotationSnapshot(split *splitMessage, snapshot *InputSnapshot, workspace string) {
	if snapshot == nil {
		return
	}
	split.Text = snapshot.Text
	for i := range split.Files {
		for _, file := range snapshot.Attachments {
			if split.Files[i].URI == FileURL(filepath.Join(workspace, filepath.FromSlash(file.Path))) {
				split.Files[i].BrowserAnnotation = file.BrowserAnnotation
			}
		}
	}
}
