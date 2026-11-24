package session

import (
	"crypto/sha256"
	"fmt"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// Locate columns in the verified bytes; never slice the live file after checking its digest.
func sourceOffset(content string, line, column int) (int, bool) {
	if line < 1 || column < 1 {
		return 0, false
	}
	offset := 0
	for i := 1; i < line; i++ {
		n := strings.IndexByte(content[offset:], '\n')
		if n < 0 {
			return 0, false
		}
		offset += n + 1
	}
	for i := 1; i < column; i++ {
		if offset >= len(content) || content[offset] == '\n' || strings.HasPrefix(content[offset:], "\r\n") {
			return 0, false
		}
		_, n := utf8.DecodeRuneInString(content[offset:])
		offset += n
	}
	return offset, true
}

func selectionText(cwd string, s store.SourceSelection) (string, error) {
	if s.Text != nil {
		return *s.Text, nil
	}
	root, err := workspace.Root(cwd)
	if err != nil {
		return "", err
	}
	preview, err := workspace.Read(cwd, root, s.Path)
	if err != nil || preview.Content == nil || fmt.Sprintf("%x", sha256.Sum256([]byte(*preview.Content))) != s.SHA256 {
		return "", queueError("文件已变更或不可读取，请刷新文件并重新选择：" + s.Path)
	}
	content := *preview.Content
	start, ok := sourceOffset(content, s.StartLine, s.StartColumn)
	end, valid := sourceOffset(content, s.EndLine, s.EndColumn)
	if !ok || !valid || end <= start {
		return "", queueError("选区已失效，请重新选择：" + s.Path)
	}
	return content[start:end], nil
}

func resolveSourceSelections(cwd string, selections []store.SourceSelection) ([]AttachmentSource, error) {
	var attachments []AttachmentSource
	for i, s := range selections {
		excerpt, err := selectionText(cwd, s)
		if err != nil {
			return nil, err
		}
		name := fmt.Sprintf("选段%d-%s.txt", i+1, path.Base(s.Path))
		attachments = append(attachments, AttachmentSource{FileSelection: &s, Name: name, Reader: strings.NewReader(excerpt), Size: int64(len(excerpt)), SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(excerpt)))})
	}
	return attachments, nil
}
