// 当前会话的历史是附件来源。草稿不能指定路径，也不拥有文件。
package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"regexp"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

type QuoteVersionIssue struct {
	MessageID string `json:"messageId"`
	Index     int    `json:"index"`
	Name      string `json:"name"`
	Status    string `json:"status"`
	SHA256    string `json:"sha256"`
}

var originalDigestPath = regexp.MustCompile(`^[.]monkeyai/uploads/attachment-[A-Za-z0-9_-]+/sha256-([0-9a-f]{64})-[1-9][0-9]*-.+$`)

func (m *Manager) CheckQuoteVersions(ctx context.Context, sessionID string, quotes []*store.MessageQuote) ([]QuoteVersionIssue, error) {
	issues := []QuoteVersionIssue{}
	_, err := m.resolveQuoteFiles(ctx, sessionID, quotes, false, &issues)
	return issues, err
}

func (m *Manager) resolveQuoteFiles(ctx context.Context, sessionID string, quotes []*store.MessageQuote, checkTextSources bool, issues *[]QuoteVersionIssue) ([]store.QuoteFilePath, error) {
	var files []store.QuoteFilePath
	var cwd, root string
	for _, q := range quotes {
		if !checkTextSources && len(q.Attachments) == 0 {
			continue
		}
		if q.SessionID != sessionID {
			return nil, jsonrpc.InvalidParams("invalid_message_quote")
		}
		page, err := m.deps.Store.Page(sessionID, store.PageOptions{MessageID: q.MessageID})
		if err != nil {
			return nil, jsonrpc.InvalidParams("quote_source_unavailable")
		}
		var src *store.Message
		for _, msg := range page.Messages {
			if msg.ID == q.MessageID && msg.Role == q.Role {
				src = msg
				break
			}
		}
		if src == nil {
			return nil, jsonrpc.InvalidParams("quote_source_unavailable")
		}
		if len(q.Attachments) == 0 {
			continue
		}
		if root == "" {
			info, err := m.deps.Store.Get(sessionID)
			if err != nil {
				return nil, err
			}
			cwd = info.Cwd
			root, err = workspace.Root(cwd)
			if err != nil {
				return nil, quoteFileUnavailable(q.Attachments[0].Name)
			}
		}
		var parts []store.Part
		for _, p := range src.Parts {
			if p.Type == "file" && p.CanvasNodeID == "" {
				parts = append(parts, p)
			}
		}
		for _, ref := range q.Attachments {
			if ref.Index < 0 || ref.Index >= len(parts) || parts[ref.Index].Name != ref.Name {
				return nil, quoteFileUnavailable(ref.Name)
			}
			target, err := fileURLToPath(parts[ref.Index].URI)
			if err != nil {
				return nil, quoteFileUnavailable(ref.Name)
			}
			path, err := workspace.Path(root, workspace.InputPath(cwd, root, target))
			if err != nil {
				return nil, quoteFileUnavailable(ref.Name)
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return nil, quoteFileUnavailable(ref.Name)
			}
			current, err := quoteDigest(ctx, root, rel)
			if err != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return nil, quoteFileUnavailable(ref.Name)
			}
			original := parts[ref.Index].OriginalSHA256
			if match := originalDigestPath.FindStringSubmatch(filepath.ToSlash(rel)); src.Role == "user" && match != nil {
				original = match[1]
			}
			expected := original
			if ref.AcceptedSHA256 != "" {
				expected = ref.AcceptedSHA256
			}
			if current != expected {
				status, reason := "changed", "原附件已更改"
				if expected == "" {
					status, reason = "unverified", "没有原始指纹，无法确认原版"
				}
				if issues == nil {
					return nil, queueError(reason + "：" + ref.Name + "。请选择使用当前版本或仅引用文字。")
				}
				*issues = append(*issues, QuoteVersionIssue{q.MessageID, ref.Index, ref.Name, status, current})
				continue
			}
			files = append(files, store.QuoteFilePath{MessageID: q.MessageID, QuoteAttachment: ref, Path: path, SHA256: current})
		}
	}
	return files, nil
}

func quoteFileUnavailable(name string) error {
	return queueError("原附件不可用：" + name + "。文件可能已删除、已更改或无权读取；请移除该附件引用或重新选择文件。")
}

func (m *Manager) quotedText(sessionID, text string, sub *submission) (string, error) {
	quotes := store.MessageQuotes(sub.quote, sub.quotes)
	files, err := m.resolveQuoteFiles(sub.ctx, sessionID, quotes, false, nil)
	if err != nil {
		return "", err
	}
	return store.QuotesInputWithFiles(text, quotes, files), nil
}

func quoteDigest(ctx context.Context, root, relative string) (string, error) {
	info, err := os.Stat(filepath.Join(root, relative))
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", os.ErrInvalid
	}
	f, err := os.OpenInRoot(root, relative)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err = f.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", os.ErrInvalid
	}
	h := sha256.New()
	buf := make([]byte, 128*1024)
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		n, err := f.Read(buf)
		h.Write(buf[:n])
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func sentFileSnapshot(cwd string, parts []store.Part) *store.InputSnapshot {
	root, err := workspace.Root(cwd)
	if err != nil {
		return nil
	}
	hashes := map[string]string{}
	for _, p := range parts {
		if p.Type != "file" {
			continue
		}
		target, err := fileURLToPath(p.URI)
		if err != nil {
			continue
		}
		path, err := workspace.Path(root, workspace.InputPath(cwd, root, target))
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			continue
		}
		sum, err := quoteDigest(context.Background(), root, rel)
		if err == nil {
			hashes[p.URI] = sum
		}
	}
	if len(hashes) == 0 {
		return nil
	}
	return &store.InputSnapshot{SentFileSHA256: hashes}
}
