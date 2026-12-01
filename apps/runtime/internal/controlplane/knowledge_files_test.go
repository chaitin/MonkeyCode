// [INPUT]: 依赖模拟账号 HTTP 服务、真实 multipart 和知识库文档接口。
// [OUTPUT]: 核对原件字节、路径隔离、命名与原件分离、发送进度隔离、重传键、转换上下文与账号凭证。
// [POS]: 账号文件导入和下载的传输回归，覆盖多格式服务端契约。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestKnowledgeFilesImportAndRead(t *testing.T) {
	id, doc, model := uuid.NewString(), uuid.NewString(), uuid.NewString()
	key := strings.Repeat("a", 32)
	file := []byte{0, 1, 255, 128}
	encoded := base64.StdEncoding.EncodeToString(file)
	var calls atomic.Int32
	apiPath := "/api/v1/kb/" + id + "/imports/"
	assetPath := "/api/kb/" + id + "/assets/" + doc + ".webp"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer account-oauth" {
			t.Error("wrong identity")
		}
		switch r.URL.Path {
		case assetPath:
			if r.Method != http.MethodGet {
				t.Error("original method", r.Method)
			}
			_, _ = w.Write(file)
		case apiPath + "models":
			if r.Method != http.MethodGet {
				t.Error("models method", r.Method)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{map[string]string{"id": model, "display_name": "Vision"}}})
		case apiPath + "upload":
			if r.Method != http.MethodPost {
				t.Error("upload method", r.Method)
			}
			if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
				f, h, err := r.FormFile("file")
				if err != nil {
					t.Error(err)
					return
				}
				defer f.Close()
				data, err := io.ReadAll(f)
				if err != nil || !bytes.Equal(data, file) || h.Filename != "资料.png" || r.FormValue("upload_key") != key || r.FormValue("model_id") != model || r.FormValue("parent_id") != doc || r.FormValue("title") != "封面" {
					t.Error("multipart changed")
				}
			} else {
				var input map[string]string
				if json.NewDecoder(r.Body).Decode(&input) != nil || input["import_context"] != "original" || input["title"] != "封面" {
					t.Error("retry lost context")
				}
			}
			_, _ = io.WriteString(w, `{"status":"pending","task_context":"task","import_context":"original"}`)
		case apiPath + "query", apiPath + "result":
			var input map[string]string
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&input) != nil || (r.URL.Path == apiPath+"query" && input["task_context"] != "task") || (r.URL.Path == apiPath+"result" && input["import_context"] != "original") {
				t.Error("wrong query", input)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "exists": true, "document_id": doc})
		default:
			t.Error("unexpected URI", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "account-oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, "owner")
	call := func(action string, p map[string]any) any {
		t.Helper()
		p["id"] = id
		result, err := client.Knowledge(t.Context(), action, p)
		if err != nil {
			t.Fatal(action, err)
		}
		return result
	}
	data := call("documents/original", map[string]any{"documentId": doc, "url": "https://public.example/prefix" + assetPath})
	if data.(map[string]string)["data_base64"] != encoded {
		t.Fatal("original bytes changed")
	}
	call("imports/models", map[string]any{})
	upload := map[string]any{"file_name": "资料.png", "title": "封面", "data_base64": encoded, "upload_key": key, "model_id": model, "parent_id": doc}
	call("imports/upload", map[string]any{"input": upload})
	call("imports/upload", map[string]any{"input": map[string]any{"import_context": "original", "title": "封面"}})
	call("imports/query", map[string]any{"kind": "task", "context": "task"})
	call("imports/query", map[string]any{"kind": "result", "context": "original"})
	for _, url := range []string{"", "https://public.example" + assetPath + "?extra", "https://public.example" + strings.Replace(assetPath, id, doc, 1), "https://public.example" + strings.Replace(assetPath, doc, id, 1)} {
		if _, err := client.Knowledge(t.Context(), "documents/original", map[string]any{"id": id, "documentId": doc, "url": url}); err == nil {
			t.Error("invalid original accepted", url)
		}
	}
	for _, invalid := range []map[string]any{
		{"file_name": "x.pdf", "upload_key": key, "data_base64": "Bad!"}, {"file_name": "x.pdf", "data_base64": encoded},
		{"file_name": "../../x", "upload_key": key, "data_base64": encoded}, {"data_base64": encoded, "import_context": "original"},
	} {
		if _, err := client.Knowledge(t.Context(), "imports/upload", map[string]any{"id": id, "input": invalid}); err == nil {
			t.Error("invalid upload accepted")
		}
	}
	if calls.Load() != 6 {
		t.Fatal("unexpected number of requests", calls.Load())
	}
}

func TestKnowledgeOriginalUploadLimit(t *testing.T) {
	const size = 100 << 20
	// 100 MiB 和超出一个字节的文件具有相同的 Base64 长度。
	encoded := strings.Repeat("A", base64.StdEncoding.EncodedLen(size)-4)
	input := map[string]any{"file_name": "大文件.pdf", "upload_key": strings.Repeat("1", 32), "data_base64": encoded + "AA=="}
	options, err := importUploadOptions(input)
	if err != nil || len(options.Body) <= size {
		t.Fatal("full-size multipart upload rejected or truncated", err)
	}
	input["data_base64"] = encoded + "AAA="
	if _, err := importUploadOptions(input); err == nil {
		t.Fatal("accepted oversized file with the same encoded length")
	}
}

func TestKnowledgeImportProgress(t *testing.T) {
	id, key := uuid.NewString(), strings.Repeat("a", 32)
	api := New("https://account.test", func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	client := NewResourceClient(api, "owner")
	read, resume := make(chan int64, 1), make(chan struct{})
	defer close(resume)
	api.client.Transport = lifecycleTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		if _, err := io.CopyN(io.Discard, r.Body, 128); err != nil {
			return nil, err
		}
		read <- r.ContentLength
		<-resume
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"status":"pending"}`))}, nil
	})
	done := make(chan error, 1)
	go func() {
		_, err := client.Knowledge(t.Context(), "imports/upload", map[string]any{"id": id, "input": map[string]any{
			"file_name": "报告.pdf", "data_base64": "cGRm", "upload_key": key,
		}})
		done <- err
	}()
	var total int64
	select {
	case total = <-read:
	case err := <-done:
		t.Fatal("upload never reached transport", err)
	}
	check := func(kb, uploadKey string, sent, size int64) {
		t.Helper()
		value, err := client.Knowledge(t.Context(), "imports/query", map[string]any{"id": kb, "context": uploadKey, "kind": "progress"})
		progress, ok := value.(map[string]int64)
		if !ok || err != nil {
			t.Fatalf("progress: %v %v", value, err)
		}
		if progress["sent"] != sent || progress["total"] != size {
			t.Fatalf("got %v, want %d/%d", progress, sent, size)
		}
	}
	check(id, key, 128, total)
	check(uuid.NewString(), key, 0, 0)
	check(id, strings.Repeat("b", 32), 0, 0)
	resume <- struct{}{}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	check(id, key, 0, 0)
}
