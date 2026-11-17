// [INPUT]: 依赖已验证设备身份、会话工作区和存储投影。
// [OUTPUT]: 为远程历史、显式交付、消息、队列、文件变更快照、增量和草稿补充完整引用。
// [POS]: 会话出站投影边界；复制响应字段，不修改持久记录或共享快照。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"maps"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// 引用只存在于发送副本中。原始路径保留给展示与历史工具记录匹配。
type clientFilePart struct {
	store.Part
	FileRef *device.FileRef `json:"fileRef,omitempty"`
}
type clientFileChange struct {
	store.FileChange
	FileRef *device.FileRef `json:"fileRef,omitempty"`
}
type clientMessage struct {
	*store.Message
	Parts []clientFilePart   `json:"parts"`
	Files []clientFileChange `json:"files,omitempty"`
}
type clientAttachment struct {
	store.QueuedAttachment
	FileRef *device.FileRef `json:"fileRef,omitempty"`
}
type clientQueuedMessage struct {
	store.QueuedMessage
	Attachments []clientAttachment `json:"attachments"`
}

type fileProjection struct {
	identity  device.Identity
	sessionID string
	cwd       string
	root      string
}

func remoteFiles(ctx context.Context, sessionID, cwd string) *fileProjection {
	auth := access.FromContext(ctx)
	if auth == nil {
		return nil
	}
	return &fileProjection{identity: auth.Authority().Identity(), sessionID: sessionID, cwd: cwd}
}

func (p *fileProjection) ref(input string) *device.FileRef {
	if strings.HasPrefix(input, "file:") {
		path, err := store.FileURLToPath(input)
		if err != nil {
			return nil
		}
		input = path
	} else if strings.Contains(input, "://") {
		return nil
	}
	if p.root == "" {
		p.root, _ = workspace.Root(p.cwd)
		if p.root == "" {
			// 已删除或暂不可访问的工作区仍可展示历史；读取时另做权限与磁盘校验。
			p.root = p.cwd
		}
	}
	path, err := workspace.LinkPath(p.cwd, p.root, input)
	if err != nil {
		return nil
	}
	data, _ := json.Marshal(device.FileRef{Identity: p.identity, SessionID: p.sessionID, Path: path})
	ref, err := device.ParseFileRef(data)
	if err != nil {
		return nil
	}
	return &ref
}

func (p *fileProjection) files(files []store.FileChange) []clientFileChange {
	out := make([]clientFileChange, len(files))
	for i, file := range files {
		out[i] = clientFileChange{FileChange: file, FileRef: p.ref(file.Path)}
	}
	return out
}

func (p *fileProjection) message(message *store.Message) *clientMessage {
	if message == nil {
		return nil
	}
	out := &clientMessage{Message: message, Parts: make([]clientFilePart, len(message.Parts)), Files: p.files(message.Files)}
	for i, part := range message.Parts {
		out.Parts[i].Part = part
		if part.Type == "file" {
			out.Parts[i].FileRef = p.ref(part.URI)
		}
	}
	return out
}

func (p *fileProjection) queue(queue map[string]any) map[string]any {
	messages, ok := queue["messages"].([]store.QueuedMessage)
	if !ok {
		return queue
	}
	out := maps.Clone(queue)
	projected := make([]clientQueuedMessage, len(messages))
	for i, message := range messages {
		projected[i] = clientQueuedMessage{QueuedMessage: message, Attachments: make([]clientAttachment, len(message.Attachments))}
		for j, file := range message.Attachments {
			projected[i].Attachments[j] = clientAttachment{QueuedAttachment: file, FileRef: p.ref(file.Path)}
		}
	}
	out["messages"] = projected
	return out
}

func (p *fileProjection) metadata(value map[string]any) map[string]any {
	out := maps.Clone(value)
	for _, key := range []string{"files", "messageFiles", "fileChanges"} {
		if files, ok := value[key].([]store.FileChange); ok {
			out[key] = p.files(files)
		}
	}
	return out
}

func clientFilePayload(ctx context.Context, sessionID, cwd string, value map[string]any) map[string]any {
	p := remoteFiles(ctx, sessionID, cwd)
	if p == nil || value == nil {
		return value
	}
	out := maps.Clone(value)
	if message, ok := value["message"].(*store.Message); ok {
		out["message"] = p.message(message)
	}
	if queue, ok := value["queue"].(map[string]any); ok {
		out["queue"] = p.queue(queue)
	}
	for _, key := range []string{"state", "_meta"} {
		if meta, ok := value[key].(map[string]any); ok {
			out[key] = p.metadata(meta)
		}
	}
	if update, ok := value["update"].(Update); ok {
		if content, ok := update["content"].(map[string]any); ok && content["type"] == "resource_link" {
			uri, _ := content["uri"].(string)
			if ref := p.ref(uri); ref != nil {
				projected, resource := maps.Clone(update), maps.Clone(content)
				meta, _ := content["_meta"].(map[string]any)
				meta = maps.Clone(meta)
				if meta == nil {
					meta = map[string]any{}
				}
				meta["fileRef"] = ref
				resource["_meta"] = meta
				projected["content"] = resource
				out["update"] = projected
			}
		}
	}
	return out
}

// ClientHistory 为历史分页补引用；本机调用直接返回原值。
func ClientHistory(ctx context.Context, page *store.HistoryPage) any {
	if page == nil || page.Session == nil {
		return page
	}
	p := remoteFiles(ctx, page.Session.ID, page.Session.Cwd)
	if p == nil {
		return page
	}
	messages := make([]*clientMessage, len(page.Messages))
	for i, message := range page.Messages {
		messages[i] = p.message(message)
	}
	return struct {
		*store.HistoryPage
		Session    any                    `json:"session"`
		Messages   []*clientMessage       `json:"messages"`
		Deliveries []clientDeliveryRecord `json:"deliveries,omitempty"`
	}{page, struct {
		*store.SessionInfo
		Files []clientFileChange `json:"files"`
	}{page.Session, p.files(page.Session.Files)}, messages, p.deliveries(page.Deliveries)}
}

// ClientQueue 为队列请求的响应补引用，通知使用同一投影规则。
func (m *Manager) ClientQueue(ctx context.Context, sessionID string, value any) any {
	if access.FromContext(ctx) == nil {
		return value
	}
	payload, ok := value.(map[string]any)
	if !ok {
		return value
	}
	info, err := m.deps.Store.Get(sessionID)
	if err != nil || info == nil {
		return value
	}
	return clientFilePayload(ctx, sessionID, info.Cwd, payload)
}

// ClientDrafts 将本机留下的工作区附件补成远程引用；外部路径和上传源标识不转换。
func (m *Manager) ClientDrafts(ctx context.Context, book *store.DraftBook) *store.DraftBook {
	if access.FromContext(ctx) == nil || book == nil {
		return book
	}
	out := *book
	out.Sessions = maps.Clone(book.Sessions)
	for id, draft := range book.Sessions {
		if len(draft.Files) == 0 {
			continue
		}
		info, err := m.deps.Store.Get(id)
		if err != nil || info == nil {
			continue
		}
		p := remoteFiles(ctx, id, info.Cwd)
		draft.Files = append([]store.DraftFile(nil), draft.Files...)
		for i := range draft.Files {
			file := &draft.Files[i]
			if file.FileRef == nil && strings.HasPrefix(file.URI, "file:") {
				file.FileRef = p.ref(file.URI)
			}
		}
		out.Sessions[id] = draft
	}
	return &out
}
