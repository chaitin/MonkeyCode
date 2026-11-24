// [INPUT]: 依赖草稿存储、设备身份和会话工作区。
// [OUTPUT]: 保存附件和单段/多段消息引用快照，按读取连接投影远程引用或本机文件 URI。
// [POS]: 草稿跨控制端兼容边界；响应转换不写回共享草稿。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"maps"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type draftInput struct {
	FileSelections json.RawMessage
	Text           any
	Files          []any
	Quote          json.RawMessage
	Quotes         json.RawMessage
}

func (a *App) registerDrafts() {
	a.withParams("_monkeyai/draft/set", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := p.requireObject("target")
		if err != nil {
			return nil, err
		}
		value, present := p["draft"]
		if !present {
			return nil, jsonrpc.InvalidParams("missing_draft")
		}
		var draft *draftInput
		if value != nil {
			object, ok := value.(map[string]any)
			if !ok {
				return nil, jsonrpc.InvalidParams("invalid_draft")
			}
			draft = &draftInput{Text: object["text"]}
			if value, present := object["fileSelections"]; present {
				draft.FileSelections, _ = json.Marshal(value)
				if _, err := store.ParseSourceSelections(draft.FileSelections); err != nil {
					return nil, jsonrpc.InvalidParams("invalid_file_selection")
				}
			}
			if value, present := object["quote"]; present {
				draft.Quote, _ = json.Marshal(value)
				if _, err := store.ParseMessageQuote(draft.Quote); err != nil {
					return nil, jsonrpc.InvalidParams("invalid_message_quote")
				}
			}
			if value, present := object["quotes"]; present {
				draft.Quotes, _ = json.Marshal(value)
			}
			if _, _, err := store.ParseMessageQuoteFields(draft.Quote, draft.Quotes); err != nil {
				return nil, jsonrpc.InvalidParams("invalid_message_quote")
			}
			if files, ok := object["files"].([]any); ok {
				draft.Files = files
			}
		}
		if sessionID, ok := target["sessionId"].(string); ok {
			if err := a.requireSession(sessionID); err != nil {
				return nil, err
			}
			return a.setDraft(ctx, sessionID, "", draft)
		}
		newSession, ok := target["newSession"].(string)
		if !ok || newSession == "" {
			return nil, jsonrpc.InvalidParams("invalid_target")
		}
		return a.setDraft(ctx, "", newSession, draft)
	})
}

func (a *App) setDraft(ctx context.Context, sessionID, newSession string, draft *draftInput) (any, error) {
	var raw *store.RawDraft
	if draft != nil {
		raw = &store.RawDraft{Text: draft.Text, Files: draft.Files, Quote: draft.Quote, Quotes: draft.Quotes, FileSelections: draft.FileSelections}
	}
	book, err := a.local.SetDraft(sessionID, newSession, raw)
	if err != nil {
		return nil, err
	}
	return a.clientDrafts(ctx, book), nil
}

func (a *App) clientDrafts(ctx context.Context, book *store.DraftBook) *store.DraftBook {
	if access.FromContext(ctx) != nil {
		return a.sessions.ClientDrafts(ctx, book)
	}
	target, err := a.operationTarget(ctx)
	if err != nil {
		return book
	}
	return localDraftFiles(book, target, a.store.Get)
}

// 本机窗口仍使用原生文件入口；URI 从验证过的文件身份派生，不信任草稿的 URI。
func localDraftFiles(book *store.DraftBook, target device.Identity, lookup func(string) (*store.SessionInfo, error)) *store.DraftBook {
	if book == nil {
		return nil
	}
	out := *book
	out.Sessions = maps.Clone(book.Sessions)
	for id, draft := range book.Sessions {
		draft.Files = append([]store.DraftFile(nil), draft.Files...)
		for i := range draft.Files {
			file := &draft.Files[i]
			if file.FileRef == nil || file.FileRef.Identity != target || file.FileRef.SessionID != id {
				continue
			}
			info, err := lookup(id)
			if err != nil || info == nil {
				continue
			}
			file.URI = store.FileURL(filepath.Join(info.Cwd, filepath.FromSlash(file.FileRef.Path)))
			file.FileRef = nil
		}
		out.Sessions[id] = draft
	}
	return &out
}
