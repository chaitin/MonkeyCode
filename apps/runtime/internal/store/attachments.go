// [INPUT]: 依赖引擎消息文本和会话工作区。
// [OUTPUT]: 解析输入的单段/多段消息引用、附件、画布引用与助手发送附件；实时通知和持久历史共用发送消息投影及文件 URI 转换。
// [POS]: 历史消息的附件投影；上传与本机复制共用相同文本格式。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"fmt"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// 附件在消息里的表示（与 store/attachments.ts 一致）：消息末尾由本应用生成的附件行
//   [图片] .monkeyai/uploads/<批次>/<文件>\t"<原名 JSON>"
//   [画布节点] {"id":…,"title":…,"nodeType":…,"attachmentPath"?:…}
// 只识别末尾这些行，其余文本保持原样。

var attachmentLine = regexp.MustCompile(`^\[(?:图片|文件)\] (\.monkeyai/uploads/[A-Za-z0-9_-]+/[^\s/\\]+)\t(.+)$`)
var canvasNodeLine = regexp.MustCompile(`^\[画布节点\] (.+)$`)

type canvasNode struct {
	ID       string
	Title    string
	NodeType string
}

type splitMessage struct {
	Text        string
	Files       []Part
	CanvasNodes []canvasNode
	Quote       *MessageQuote
	Quotes      []*MessageQuote
}

// splitAttachmentMessage 把消息拆成正文、附件卡片与画布节点引用。
func splitAttachmentMessage(message, workspace string) splitMessage {
	lines := strings.Split(message, "\n")
	var files []Part
	var nodes []canvasNode
	nodeAttachments := map[string]string{}
	for len(lines) > 0 {
		line := lines[len(lines)-1]
		if match := canvasNodeLine.FindStringSubmatch(line); match != nil {
			var value map[string]any
			if err := json.Unmarshal([]byte(match[1]), &value); err != nil || value == nil {
				break
			}
			id := str(value["id"])
			title := str(value["title"])
			nodeType := str(value["nodeType"])
			if id == "" || title == "" || (nodeType != "image" && nodeType != "html" && nodeType != "video" && nodeType != "audio" && nodeType != "text" && nodeType != "media-project") {
				break
			}
			nodes = append([]canvasNode{{ID: id, Title: title, NodeType: nodeType}}, nodes...)
			if attachment := str(value["attachmentPath"]); attachment != "" {
				nodeAttachments[attachment] = id
			}
			lines = lines[:len(lines)-1]
			continue
		}
		match := attachmentLine.FindStringSubmatch(line)
		if match == nil || path.Clean(match[1]) != match[1] {
			break
		}
		var name string
		if err := json.Unmarshal([]byte(match[2]), &name); err != nil || name == "" {
			break
		}
		files = append([]Part{{Type: "file", Name: name, URI: FileURL(filepath.Join(workspace, filepath.FromSlash(match[1]))), CanvasNodeID: nodeAttachments[match[1]]}}, files...)
		lines = lines[:len(lines)-1]
	}
	text, quote, quotes := splitQuotesInput(strings.Join(lines, "\n"))
	return splitMessage{Text: text, Files: files, CanvasNodes: nodes, Quote: quote, Quotes: quotes}
}

// PromptText 返回输入正文，去掉末尾由本应用生成的附件行与画布节点行；不含上传路径。
func PromptText(message, workspace string) string {
	return splitAttachmentMessage(message, workspace).Text
}

// SentMessageParts 保留专用发送事件的正文与附件顺序；历史恢复不重新检查文件是否仍存在。
func SentMessageParts(data map[string]any) []Part {
	var parts []Part
	if message, ok := data["message"].(string); ok && message != "" {
		parts = append(parts, textPart("text", message))
	}
	attachments, _ := data["attachments"].([]any)
	for _, value := range attachments {
		attachment, _ := value.(map[string]any)
		filename, _ := attachment["path"].(string)
		if strings.TrimSpace(filename) == "" || strings.ContainsRune(filename, 0) {
			continue
		}
		name := path.Base(strings.ReplaceAll(filename, "\\", "/"))
		if name == "." || name == "/" {
			continue
		}
		parts = append(parts, Part{Type: "file", Name: name, URI: FileURL(filename)})
	}
	return parts
}

// FileURL 与 Node 的 pathToFileURL 一致：file:// 加按 WHATWG 路径规则百分号编码的路径
// （控制字符、空格、" # < > ? ` { } 与非 ASCII 字节），另外编码 % 和 \ 免得被当成转义或分隔。
func FileURL(absolute string) string {
	p := filepath.ToSlash(absolute)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	var out strings.Builder
	out.WriteString("file://")
	for i := 0; i < len(p); i++ {
		c := p[i]
		if c <= 0x20 || c >= 0x7f || strings.IndexByte("\"#%<>?`{}\\", c) >= 0 {
			fmt.Fprintf(&out, "%%%02X", c)
			continue
		}
		out.WriteByte(c)
	}
	return out.String()
}

// canvasNodeParts 把画布节点引用变成消息片段。
func canvasNodeParts(nodes []canvasNode) []Part {
	parts := make([]Part, 0, len(nodes))
	for _, node := range nodes {
		parts = append(parts, Part{Type: "canvas_node", ID: node.ID, Title: node.Title, NodeType: node.NodeType})
	}
	return parts
}
