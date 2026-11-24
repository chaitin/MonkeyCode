// [INPUT]: 依赖协议队列字段、附件引用与会话请求类型。
// [OUTPUT]: 校验队列动作及同会话单段/多段消息引用；本机 URI、上传标识和完整文件引用互斥。
// [POS]: ACP 参数到会话队列的转换；权限和文件读取由业务入口完成。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"strings"
)

// parseQueueRequest 按 queueParams 的规则校验。
func parseQueueRequest(p params) (session.QueueRequest, error) {
	var request session.QueueRequest
	id, err := p.requireString("sessionId")
	if err != nil {
		return request, err
	}
	request.SessionID = id
	action, err := p.requireEnum("action", "get", "add", "update", "move", "remove", "resume", "sendNow", "beginEdit", "endEdit")
	if err != nil {
		return request, err
	}
	request.Action = action
	if action == "get" || action == "resume" {
		return request, nil
	}
	request.ID, err = p.requireString("id")
	if err != nil {
		return request, err
	}
	if !session.ValidateQueueID(request.ID) {
		return request, jsonrpc.InvalidParams("invalid_id")
	}
	if action == "move" {
		value, present := p["beforeId"]
		if !present {
			return request, jsonrpc.InvalidParams("missing_beforeId")
		}
		request.HasBeforeID = true
		if value != nil {
			before, ok := value.(string)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_beforeId")
			}
			request.BeforeID = &before
		}
	}
	if action == "add" {
		sendIfIdle, err := p.optionalBool("sendIfIdle")
		if err != nil {
			return request, err
		}
		request.SendIfIdle = sendIfIdle != nil && *sendIfIdle
	}
	if action == "beginEdit" || action == "endEdit" {
		request.EditID, err = p.requireString("editId")
		if err != nil {
			return request, err
		}
		request.HasEditID = true
	}
	if action == "add" || action == "update" {
		if value, present := p["fileSelections"]; present {
			data, _ := json.Marshal(value)
			request.FileSelections, err = store.ParseSourceSelections(data)
			if action != "add" || err != nil {
				return request, jsonrpc.InvalidParams("invalid_file_selection")
			}
		}
		request.Text, err = p.requireString("text")
		if err != nil {
			return request, err
		}
		var rawQuote, rawQuotes json.RawMessage
		if value, present := p["quote"]; present {
			request.HasQuote = true
			rawQuote, _ = json.Marshal(value)
			if action == "add" && value == nil {
				return request, jsonrpc.InvalidParams("invalid_message_quote")
			}
		}
		if value, present := p["quotes"]; present {
			request.HasQuote = true
			rawQuotes, _ = json.Marshal(value)
		}
		request.Quote, request.Quotes, err = store.ParseMessageQuoteFields(rawQuote, rawQuotes)
		if err != nil {
			return request, jsonrpc.InvalidParams("invalid_message_quote")
		}
		for _, quote := range store.MessageQuotes(request.Quote, request.Quotes) {
			if quote.SessionID != id || strings.TrimSpace(request.Text) == "" {
				return request, jsonrpc.InvalidParams("invalid_message_quote")
			}
		}
		if value, present := p["attachments"]; present && value != nil {
			list, ok := value.([]any)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_attachments")
			}
			for _, item := range list {
				attachment, ok := item.(map[string]any)
				if !ok {
					return request, jsonrpc.InvalidParams("params_object_required")
				}
				if value, present := attachment["uri"]; present && value == nil {
					return request, jsonrpc.InvalidParams("invalid_uri")
				}
				if value, present := attachment["uploadId"]; present && value == nil {
					return request, jsonrpc.InvalidParams("invalid_uploadId")
				}
				uri, err := params(attachment).optionalString("uri")
				if err != nil {
					return request, err
				}
				uploadID, err := params(attachment).optionalString("uploadId")
				if err != nil {
					return request, err
				}
				name, err := params(attachment).requireString("name")
				if err != nil {
					return request, err
				}
				var fileRef *device.FileRef
				if raw, present := attachment["fileRef"]; present {
					encoded, _ := json.Marshal(raw)
					parsed, err := device.ParseFileRef(encoded)
					if err != nil {
						return request, jsonrpc.InvalidParams("invalid_device_file_ref")
					}
					fileRef = &parsed
				}
				count := 0
				for _, supplied := range []bool{uri != nil, uploadID != nil, fileRef != nil} {
					if supplied {
						count++
					}
				}
				if count != 1 {
					return request, jsonrpc.InvalidParams("invalid_attachment")
				}
				input := session.QueueAttachmentInput{Name: name, FileRef: fileRef}
				if value, present := attachment["browserAnnotation"]; present {
					encoded, _ := json.Marshal(value)
					annotation, err := store.ParseBrowserAnnotation(encoded)
					if err != nil {
						return request, jsonrpc.InvalidParams("invalid_browser_annotation")
					}
					input.BrowserAnnotation = annotation
				}
				if uri != nil {
					input.URI = *uri
				}
				if uploadID != nil {
					input.UploadID = *uploadID
				}
				if node, ok := attachment["canvasNodeId"].(string); ok {
					input.CanvasNodeID = node
				}
				request.Attachments = append(request.Attachments, input)
			}
		}
		if value, present := p["keepAttachments"]; present && value != nil {
			keep, err := p.requireStrings("keepAttachments")
			if err != nil {
				return request, err
			}
			request.KeepAttachments = keep
			request.HasKeep = true
		}
		if value, present := p["editId"]; present && value != nil {
			editID, ok := value.(string)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_editId")
			}
			request.EditID = editID
			request.HasEditID = true
		}
		if value, present := p["canvasNodes"]; present && value != nil {
			data, _ := json.Marshal(value)
			var nodes []store.CanvasNodeRef
			if json.Unmarshal(data, &nodes) != nil || len(nodes) > 32 {
				return request, jsonrpc.InvalidParams("invalid_canvas_nodes")
			}
			seen := map[string]bool{}
			for i := range nodes {
				node := &nodes[i]
				node.Title = strings.TrimSpace(node.Title)
				if node.ID == "" || len(node.ID) > 256 || node.Title == "" || text.CodePointLength(node.Title) > 256 || (node.NodeType != "image" && node.NodeType != "html" && node.NodeType != "video" && node.NodeType != "audio" && node.NodeType != "text" && node.NodeType != "media-project") || seen[node.ID] {
					return request, jsonrpc.InvalidParams("invalid_canvas_nodes")
				}
				seen[node.ID] = true
			}
			request.CanvasNodes = nodes
			request.HasCanvasNodes = true
		}
	}
	if request.HasEditID && request.EditID != "" && !session.ValidateQueueID(request.EditID) {
		return request, jsonrpc.InvalidParams("invalid_editId")
	}
	return request, nil
}
