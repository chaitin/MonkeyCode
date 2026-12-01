// [INPUT]: 依赖账号 OAuth、已校验的库与文档 ID、原件地址和服务端导入上下文。
// [OUTPUT]: 读取最多 100 MiB 的原件，上传带独立标题的 multipart 文件，按库与上传键返回在途字节数，查询转换状态和保存结果。
// [POS]: 文档二进制的账号边界。凭证只发往配置的服务端，导入重试身份由客户端保留。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const knowledgeFileLimit = 100 << 20
const knowledgeFileReadTimeout = 2 * time.Minute

var importKeyPattern = regexp.MustCompile("^[a-fA-F0-9]{32}$")

type knowledgeUpload struct {
	sent  atomic.Int64
	total int64
}

func (c *ResourceClient) knowledgeOriginal(ctx context.Context, id, docID, rawURL string) (any, error) {
	target, err := url.Parse(rawURL)
	if err != nil || docID == "" || (target.Scheme != "https" && target.Scheme != "http") || target.Host == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		return nil, ErrKnowledgeInput
	}
	ext := path.Ext(target.Path)
	switch ext {
	case ".txt", ".md", ".html", ".svg", ".csv", ".docx", ".xls", ".xlsx", ".pptx", ".pdf", ".jpg", ".png", ".webp", ".bin":
	default:
		return nil, ErrKnowledgeInput
	}
	resource := "/api/kb/" + id + "/assets/" + docID + ext
	if !strings.HasSuffix(target.EscapedPath(), resource) {
		return nil, ErrKnowledgeInput
	}
	response, err := c.fetchDetail(ctx, resource, RequestOptions{Accept: "*/*", NoRedirect: true, Timeout: knowledgeFileReadTimeout})
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.ContentLength > knowledgeFileLimit {
		return nil, ErrKnowledgeInput
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, knowledgeFileLimit+1))
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || len(data) > knowledgeFileLimit {
		return nil, ErrKnowledgeInput
	}
	return map[string]string{"data_base64": base64.StdEncoding.EncodeToString(data)}, nil
}

func importUploadOptions(input map[string]any) (RequestOptions, error) {
	options := RequestOptions{Method: http.MethodPost, Timeout: 15 * time.Minute}
	fields := map[string]string{}
	for key, raw := range input {
		value, ok := raw.(string)
		if !ok || value == "" {
			return options, ErrKnowledgeInput
		}
		switch key {
		case "data_base64":
		case "title":
			value = strings.TrimSpace(value)
			if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > 200 || strings.ContainsAny(value, "\x00\r\n") {
				return options, ErrKnowledgeInput
			}
		case "import_context":
			if len(value) > 1<<20 {
				return options, ErrKnowledgeInput
			}
		case "file_name":
			if len(value) > 1024 || strings.ContainsAny(value, "/\\\x00\r\n") {
				return options, ErrKnowledgeInput
			}
		case "upload_key":
			if !importKeyPattern.MatchString(value) {
				return options, ErrKnowledgeInput
			}
		case "parent_id", "model_id":
			if _, err := store.ResourceID(value); err != nil {
				return options, ErrKnowledgeInput
			}
		default:
			return options, ErrKnowledgeInput
		}
		fields[key] = value
	}
	if fields["import_context"] != "" {
		if fields["data_base64"] != "" || fields["upload_key"] != "" || fields["file_name"] != "" {
			return options, ErrKnowledgeInput
		}
		options.Body, _ = json.Marshal(fields)
		return options, nil
	}
	encoded := fields["data_base64"]
	if encoded == "" || len(encoded) > base64.StdEncoding.EncodedLen(knowledgeFileLimit) || fields["upload_key"] == "" || fields["file_name"] == "" {
		return options, ErrKnowledgeInput
	}
	var body bytes.Buffer
	// 为文件和 multipart 字段一次分配空间，避免大原件扩容复制。
	body.Grow(base64.StdEncoding.DecodedLen(len(encoded)) + 4096)
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("file", fields["file_name"])
	if err != nil {
		return options, err
	}
	n, err := io.Copy(part, base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded)))
	if err != nil || n == 0 || n > knowledgeFileLimit {
		return options, ErrKnowledgeInput
	}
	for _, key := range []string{"upload_key", "parent_id", "model_id", "title"} {
		if value := fields[key]; value != "" {
			if err := form.WriteField(key, value); err != nil {
				return options, err
			}
		}
	}
	if err := form.Close(); err != nil {
		return options, err
	}
	options.Headers = http.Header{"Content-Type": {form.FormDataContentType()}}
	options.Body = body.Bytes()
	return options, nil
}

func (c *ResourceClient) knowledgeImport(ctx context.Context, kbPath, action string, p map[string]any) (any, error) {
	options := RequestOptions{}
	switch action {
	case "imports/models":
	case "imports/upload":
		input, _ := p["input"].(map[string]any)
		var err error
		options, err = importUploadOptions(input)
		if err != nil {
			return nil, err
		}
		if key, ok := input["upload_key"].(string); ok {
			id := [2]string{kbPath, key}
			upload := &knowledgeUpload{total: int64(len(options.Body))}
			c.importUploads.Store(id, upload)
			defer c.importUploads.CompareAndDelete(id, upload)
			options.onBodyRead = upload.sent.Store
		}
	case "imports/query":
		if p["kind"] == "progress" {
			key, _ := p["context"].(string)
			if !importKeyPattern.MatchString(key) {
				return nil, ErrKnowledgeInput
			}
			if entry, ok := c.importUploads.Load([2]string{kbPath, key}); ok {
				upload := entry.(*knowledgeUpload)
				return map[string]int64{"sent": upload.sent.Load(), "total": upload.total}, nil
			}
			return map[string]int64{"sent": 0, "total": 0}, nil
		}
		key := "task_context"
		if p["kind"] == "result" {
			action = "imports/result"
			key = "import_context"
		} else if p["kind"] != "task" {
			return nil, ErrKnowledgeInput
		}
		token, _ := p["context"].(string)
		if token == "" || len(token) > 1<<20 {
			return nil, ErrKnowledgeInput
		}
		options.Method = http.MethodPost
		options.Body, _ = json.Marshal(map[string]string{key: token})
	default:
		return nil, ErrKnowledgeInput
	}
	result, _, err := c.knowledgeJSON(ctx, kbPath+"/"+action, options)
	return result, err
}
