// [INPUT]: 依赖本机附件、已校验上传流和队列存储格式。
// [OUTPUT]: 提供流式附件暂存、回收、消息文本引用及批注与对应标记截图的显式关联。
// [POS]: 消息拥有独立附件副本；上传槽位过期不影响已入队文件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 附件：和旧 desktop 一样，文件在本地直拷进工作区的 .monkeyai/uploads/attachment-<批次>/；
// 消息里附件行与画布节点行的格式见 store/attachments.go。

var imageFile = regexp.MustCompile(`(?i)\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$`)
var uploadsDir = ".monkeyai/uploads"

// AttachmentSource 是客户端给出的附件：本机路径与原名。
type AttachmentSource struct {
	FileSelection     *store.SourceSelection
	BrowserAnnotation *store.BrowserAnnotation
	Name              string
	Path              string
	CanvasNodeID      string
	Reader            io.Reader
	Size              int64
	SHA256            string
}

type staged struct {
	references []store.QueuedAttachment
	batch      string
}

func (s *staged) discard() {
	if s != nil && s.batch != "" {
		_ = os.RemoveAll(s.batch)
	}
}

func subdirectory(parent, name string) (string, error) {
	directory := filepath.Join(parent, name)
	if err := os.Mkdir(directory, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	info, err := os.Lstat(directory)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("attachment_directory_invalid")
	}
	return directory, nil
}

var unsafeName = regexp.MustCompile(`[^\p{L}\p{N}._-]+`)
var unsafeExtension = regexp.MustCompile(`[^.a-zA-Z0-9]`)

func storageName(name string, index int) string {
	extension := filepath.Ext(name)
	stem := strings.TrimSuffix(filepath.Base(name), extension)
	stem = unsafeName.ReplaceAllString(stem, "_")
	runes := []rune(stem)
	if len(runes) > 32 {
		runes = runes[:32]
	}
	short := string(runes)
	if short == "" {
		short = "file"
	}
	suffix := unsafeExtension.ReplaceAllString(extension, "")
	if len(suffix) > 16 {
		suffix = suffix[:16]
	}
	return strconv.Itoa(index+1) + "-" + short + suffix
}

// stageAttachments 把附件拷进工作区；失败时整批丢弃。
func stageAttachments(workspace string, files []AttachmentSource) (*staged, error) {
	if len(files) == 0 {
		return &staged{references: []store.QueuedAttachment{}}, nil
	}
	root, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		return nil, err
	}
	appDirectory, err := subdirectory(root, ".monkeyai")
	if err != nil {
		return nil, err
	}
	uploads, err := subdirectory(appDirectory, "uploads")
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(uploads, ".gitignore")); errors.Is(err, os.ErrNotExist) {
		_ = os.WriteFile(filepath.Join(uploads, ".gitignore"), []byte("*\n"), 0o600)
	}
	batch, err := os.MkdirTemp(uploads, "attachment-")
	if err != nil {
		return nil, err
	}
	result := &staged{batch: batch, references: []store.QueuedAttachment{}}
	for index, file := range files {
		name := file.Name
		if name == "" {
			name = filepath.Base(file.Path)
		}
		sourceName := filepath.Base(file.Path)
		if file.Reader != nil {
			sourceName = name
		}
		filename := storageName(sourceName, index)
		original := filepath.Join(batch, filename)
		digest, err := copyAttachment(original, file)
		if err != nil {
			result.discard()
			return nil, err
		}
		// 摘要进入源消息持久路径，只重命名刚写完的文件；不另外保存一份。
		filename = "sha256-" + digest + "-" + filename
		if err := os.Rename(original, filepath.Join(batch, filename)); err != nil {
			result.discard()
			return nil, err
		}
		result.references = append(result.references, store.QueuedAttachment{Name: name, Path: uploadsDir + "/" + filepath.Base(batch) + "/" + filename, IsImage: imageFile.MatchString(sourceName), CanvasNodeID: file.CanvasNodeID, BrowserAnnotation: file.BrowserAnnotation, FileSelection: file.FileSelection})
	}
	return result, nil
}

func copyAttachment(destination string, source AttachmentSource) (string, error) {
	reader := source.Reader
	if reader == nil {
		file, err := os.Open(source.Path)
		if err != nil {
			return "", errors.New("attachment_unavailable: " + source.Name)
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			return "", errors.New("attachment_not_file: " + source.Name)
		}
		reader = file
	}
	file, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if source.Reader != nil {
		reader = io.LimitReader(reader, source.Size+1)
	}
	n, err := io.Copy(io.MultiWriter(file, hash), reader)
	if err != nil {
		return "", errors.New("attachment_copy_failed: " + source.Name)
	}
	digest := hex.EncodeToString(hash.Sum(nil))
	if source.Reader != nil && (n != source.Size || digest != source.SHA256) {
		return "", errors.New("upload_digest_mismatch")
	}
	if err := file.Sync(); err != nil {
		return "", err
	}
	return digest, file.Close()
}

// discardQueuedAttachments 只回收队列独占的未发送副本。
func discardQueuedAttachments(workspace string, files []store.QueuedAttachment) {
	root, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		return
	}
	for _, file := range files {
		if !regexp.MustCompile(`^\.monkeyai/uploads/attachment-[A-Za-z0-9_-]+/[^\s/\\]+$`).MatchString(file.Path) {
			continue
		}
		parent := filepath.Dir(filepath.Join(root, filepath.FromSlash(file.Path)))
		if resolved, err := filepath.EvalSymlinks(parent); err != nil || resolved != parent {
			continue
		}
		_ = os.Remove(filepath.Join(root, filepath.FromSlash(file.Path)))
		_ = os.Remove(parent)
	}
}

// attachmentMessage 沿用旧 desktop 的路径行，并附上原名供回放恢复附件卡片。
func attachmentMessage(message string, files []store.QueuedAttachment, nodes []store.CanvasNodeRef) string {
	parts := []string{}
	if message != "" {
		parts = append(parts, message)
	}
	for _, file := range files {
		if s := file.FileSelection; s != nil {
			description := fmt.Sprintf("文件选段 · %s:%d:%d–%d:%d（不含结束位置）；选段快照：%q", s.Path, s.StartLine, s.StartColumn, s.EndLine, s.EndColumn, file.Path)
			if s.Text != nil {
				description += "\n> " + strings.ReplaceAll(*s.Text, "\n", "\n> ") + "\n（选段结束）"
			} else {
				description += "；请分段读取快照。原文件 SHA-256：" + s.SHA256 + "；修改前请核对版本。"
			}
			parts = append(parts, description)
		}
		if file.BrowserAnnotation != nil {
			if file.BrowserAnnotation.HasTargets() {
				path, _ := json.Marshal(file.Path)
				parts = append(parts, "以下批注对应标记截图："+string(path))
			}
			parts = append(parts, file.BrowserAnnotation.Prompt())
		}
	}
	for _, file := range files {
		kind := "文件"
		if file.IsImage {
			kind = "图片"
		}
		encoded, _ := json.Marshal(file.Name)
		var name strings.Builder
		for _, r := range string(encoded) {
			if unicode.IsSpace(r) {
				name.WriteString(`\u` + leftPad(strings.ToLower(strconvHex(int(r))), 4))
			} else {
				name.WriteRune(r)
			}
		}
		parts = append(parts, "["+kind+"] "+file.Path+"\t"+name.String())
	}
	for _, node := range nodes {
		// 字段顺序与 TS 内核一致（id、title、nodeType、attachmentPath）：引擎看到的是这行文本
		value := struct {
			ID             string `json:"id"`
			Title          string `json:"title"`
			NodeType       string `json:"nodeType"`
			AttachmentPath string `json:"attachmentPath,omitempty"`
		}{ID: node.ID, Title: node.Title, NodeType: node.NodeType}
		for _, file := range files {
			if file.CanvasNodeID == node.ID {
				value.AttachmentPath = file.Path
			}
		}
		encoded, _ := json.Marshal(value)
		parts = append(parts, "[画布节点] "+string(encoded))
	}
	return strings.Join(parts, "\n")
}

func strconvHex(value int) string {
	const digits = "0123456789abcdef"
	if value == 0 {
		return "0"
	}
	var out []byte
	for value > 0 {
		out = append([]byte{digits[value%16]}, out...)
		value /= 16
	}
	return string(out)
}

func leftPad(value string, width int) string {
	for len(value) < width {
		value = "0" + value
	}
	return value
}

// fileURLToPath 把 file:// 地址变成本机路径，按 Node 的 fileURLToPath 语义：Windows 上去掉盘符前的分隔符、接受 UNC，
// 别的主机名与编码过的分隔符拒绝。
func fileURLToPath(value string) (string, error) {
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "file" {
		return "", errors.New("not a file URL")
	}
	path, err := store.FileURLToPath(value)
	if err != nil {
		return "", err
	}
	return path, nil
}

// defaultWorkspaceID 给普通对话建独立工作区时的目录名。
func defaultWorkspaceID() string { return "chat-" + uuid.NewString() }
