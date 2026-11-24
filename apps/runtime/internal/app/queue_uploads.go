// [INPUT]: 依赖完整设备身份、上传槽位、原工作区文件与队列入口。
// [OUTPUT]: 在去重之后打开上传或同会话文件，按摘要生成独立附件副本。
// [POS]: 上传与消息的接缝；解析发生在操作去重之后，不能重读控制端路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"
	"io"
	"sort"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
)

func (a *App) queueUploadTarget(ctx context.Context, input session.QueueRequest) (*device.Identity, error) {
	auth := access.FromContext(ctx)
	if auth != nil && !auth.Allows(access.FilesRead) {
		if len(input.FileSelections) > 0 {
			return nil, denied()
		}
		// 立即发送、恢复或只改正文会沿用持久引用；不能绕过新引用的读权限检查。
		if input.Action == "resume" || input.Action == "sendNow" || input.Action == "update" && !input.HasQuote {
			queue, err := a.store.Queue(input.SessionID)
			if err != nil {
				return nil, err
			}
			for _, msg := range queue.Messages {
				if input.Action != "resume" && msg.ID != input.ID {
					continue
				}
				for _, q := range store.MessageQuotes(msg.Quote, msg.Quotes) {
					if len(q.Attachments) > 0 {
						return nil, denied()
					}
				}
			}
		}
		for _, q := range store.MessageQuotes(input.Quote, input.Quotes) {
			if len(q.Attachments) > 0 {
				return nil, denied()
			}
		}
	}
	hasSource := false
	for _, file := range input.Attachments {
		if auth != nil && ((file.UploadID == "" && file.FileRef == nil) || file.URI != "" || file.CanvasNodeID != "") {
			return nil, jsonrpc.InvalidParams("remote_upload_required")
		}
		if file.UploadID != "" || file.FileRef != nil {
			hasSource = true
		}
	}
	if !hasSource {
		return nil, nil
	}
	if len(input.Attachments) > 32 {
		return nil, jsonrpc.InvalidParams("too_many_attachments")
	}
	target, err := a.uploadTarget(ctx)
	if err != nil {
		return nil, err
	}
	for _, file := range input.Attachments {
		if file.FileRef != nil && (file.FileRef.Identity != target || file.FileRef.SessionID != input.SessionID || (auth != nil && !auth.Allows(access.FilesRead))) {
			return nil, denied()
		}
	}
	return &target, nil
}

func (a *App) queueWithUploads(ctx context.Context, input session.QueueRequest, conn *jsonrpc.Conn, target *device.Identity) (map[string]any, error) {
	if target == nil {
		return a.sessions.Queue(ctx, input, conn)
	}
	release, err := a.uploads.BeginCopy(ctx)
	if err != nil {
		return nil, uploadError(err)
	}
	defer release()
	files := append([]session.QueueAttachmentInput(nil), input.Attachments...)
	indices := make([]int, 0, len(files))
	seen := map[string]bool{}
	for i, file := range files {
		if file.UploadID == "" {
			continue
		}
		if seen[file.UploadID] {
			return nil, jsonrpc.InvalidParams("invalid_attachment")
		}
		seen[file.UploadID] = true
		indices = append(indices, i)
	}
	// 同一批的锁顺序固定，两个控制端反向选择附件也不会互相等待。
	sort.Slice(indices, func(i, j int) bool { return files[indices[i]].UploadID < files[indices[j]].UploadID })
	var opened []io.ReadCloser
	defer func() {
		for _, reader := range opened {
			_ = reader.Close()
		}
	}()
	for _, index := range indices {
		file := &files[index]
		status, err := a.uploads.Status(*target, input.SessionID, file.UploadID)
		if err != nil {
			return nil, uploadError(err)
		}
		if status.Purpose != "" {
			return nil, jsonrpc.InvalidParams("invalid_attachment")
		}
		reader, info, err := a.uploads.OpenSource(ctx, *target, input.SessionID, file.UploadID)
		if err != nil {
			return nil, uploadError(err)
		}
		opened = append(opened, reader)
		if file.Name != info.Name {
			return nil, jsonrpc.InvalidParams("upload_conflict")
		}
		file.Source = &session.AttachmentSource{Name: info.Name, Reader: reader, Size: info.Size, SHA256: info.SHA256}
	}
	for index := range files {
		file := &files[index]
		if file.FileRef == nil {
			continue
		}
		source, err := a.uploads.OpenReference(ctx, *file.FileRef)
		if err != nil {
			if errors.Is(err, upload.ErrNotFound) || errors.Is(err, upload.ErrUnavailable) {
				return nil, jsonrpc.InvalidParams("file_unavailable")
			}
			return nil, uploadError(err)
		}
		opened = append(opened, source)
		file.Source = &session.AttachmentSource{Name: file.Name, CanvasNodeID: file.CanvasNodeID, Reader: source, Size: source.Size, SHA256: source.SHA256}
	}
	input.Attachments = files
	return a.sessions.Queue(ctx, input, conn)
}
