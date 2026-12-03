package kb

import (
	"bytes"
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type originalTestStorage struct{ *avatarStorage }

func TestMultipartRetryIdentity(t *testing.T) {
	key := strings.Repeat("ab", 16)
	id := func(actor, payload string) string {
		v, err := multipartDocumentID(importContext{KB: "book", Actor: actor}, key, "image.png", []byte(payload))
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	first := id("owner", "image")
	if first == "" || first != id("owner", "image") || first == id("other", "image") || first == id("owner", "other bytes") {
		t.Fatal("retry identity is unstable or insufficiently scoped")
	}
}

func (s *originalTestStorage) PutOriginal(ctx context.Context, key string, data []byte, mime, name string) error {
	return s.Put(ctx, key, data, mime)
}
func (s *originalTestStorage) OriginalInfo(ctx context.Context, key string) (string, string, int64, error) {
	r, e := s.Get(ctx, key)
	if e != nil {
		return "", "", 0, e
	}
	r.Close()
	return "original", "application/octet-stream", 1, nil
}
func (s *originalTestStorage) PresignGet(context.Context, string, time.Duration) (string, error) {
	return "http://storage/original", nil
}

func TestImportCommitDedupAndReadonly(t *testing.T) {
	pool, actor := kbTestPool(t)
	ctx := t.Context()
	storage := &originalTestStorage{&avatarStorage{files: map[string][]byte{}}}
	s := NewService(resource.NewStore(pool), nil).WithStorage(storage).WithAnyDoc(AnyDocConfig{SigningKey: strings.Repeat("k", 32)})
	book, e := s.CreateUserKB(ctx, actor, resource.Object{"name": "imports"})
	if e != nil {
		t.Fatal(e)
	}
	direct, e := s.CreateUserDocument(ctx, actor, DocumentInput{KbID: book.String("id"), Title: "direct", Content: "# text"})
	if e != nil || direct.String("file_type") != "md" {
		t.Fatalf("direct %v %v", direct, e)
	}
	c := importContext{Purpose: "import", ID: resource.ID(), DocumentID: resource.ID(), Actor: actor, KB: book.String("id"), Type: "pdf", Key: "original.pdf", Name: "original.pdf", Expires: time.Now().Add(time.Hour).Unix()}
	storage.Put(ctx, c.Key, []byte("pdf"), "application/pdf")
	proof := c
	proof.Purpose = "result"
	proof.Hash = convertedHash("# converted")
	token, _ := s.signImport(proof)
	if _, _, e = s.commitFileImport(ctx, c, token, "pdf", nil, "forged"); e == nil {
		t.Fatal("accepted changed conversion")
	}
	doc, created, e := s.commitFileImport(ctx, c, token, "pdf", nil, "# converted")
	if e != nil || !created || doc.String("source_type") != "file" {
		t.Fatalf("commit %v %v", created, e)
	}
	again, created, e := s.commitFileImport(ctx, c, token, "changed title", nil, "changed body")
	if e != nil || created || again.String("id") != doc.String("id") || again.String("content") != "# converted" {
		t.Fatalf("dedup %v %v", again, e)
	}
	if _, e = s.UpdateUserDocument(ctx, actor, doc.String("id"), DocumentInput{Content: "edit", ExpectedRevision: objectInt64(doc["revision"])}); e == nil {
		t.Fatal("edited converted PDF")
	}
	if _, e = s.UpdateUserDocument(ctx, actor, doc.String("id"), DocumentInput{ClearContent: true, ExpectedRevision: objectInt64(doc["revision"])}); e == nil {
		t.Fatal("cleared converted PDF")
	}
	// Uploaded text remains editable and learnable even though its source is file.
	textImport := c
	textImport.ID, textImport.DocumentID, textImport.Type = resource.ID(), resource.ID(), "txt"
	textImport.Key, textImport.Name = "editable.txt", "editable.txt"
	if e = storage.Put(ctx, textImport.Key, []byte("text source"), "text/plain"); e != nil {
		t.Fatal(e)
	}
	textDoc, _, e := s.commitFileImport(ctx, textImport, "", "text upload", nil, "text source")
	if e != nil || textDoc.String("source_type") != "file" || textDoc.String("file_type") != "txt" {
		t.Fatalf("text import %v %v", textDoc, e)
	}
	updatedText, e := s.UpdateUserDocument(ctx, actor, textDoc.String("id"), DocumentInput{Content: "edited text", ExpectedRevision: objectInt64(textDoc["revision"])})
	if e != nil || objectInt64(updatedText["size_bytes"]) != int64(len("edited text")) {
		t.Fatalf("uploaded text edit: %v %v", updatedText, e)
	}
	if _, e = pool.Exec(ctx, "UPDATE users SET status='disabled' WHERE id=$1", actor); e != nil {
		t.Fatal(e)
	}
	if _, _, e = s.commitFileImport(ctx, c, token, "pdf", nil, "# converted"); e == nil {
		t.Fatal("disabled actor reused context")
	}
}

func TestCSVImportIsDirectAndEditable(t *testing.T) {
	pool, actor := kbTestPool(t)
	ctx := t.Context()
	storage := &originalTestStorage{&avatarStorage{files: map[string][]byte{}}}
	s := NewService(resource.NewStore(pool), nil).WithStorage(storage).WithAnyDoc(AnyDocConfig{SigningKey: strings.Repeat("k", 32)})
	book, err := s.CreateUserKB(ctx, actor, resource.Object{"name": "CSV"})
	if err != nil {
		t.Fatal(err)
	}
	content := "name,value\nhello,42\n"
	out, err := s.uploadFileImport(ctx, importContext{Actor: actor, KB: book.String("id")}, "table.CSV", []byte("\xef\xbb\xbf"+content), true)
	if err != nil {
		t.Fatal(err)
	}
	if out.String("content") != content || out.String("file_type") != "csv" {
		t.Fatalf("upload %v", out)
	}
	c, err := s.verifyImport(out.String("import_context"), "import")
	if err != nil {
		t.Fatal(err)
	}

	doc, _, err := s.commitFileImport(ctx, c, "", "CSV", nil, content)
	if err != nil {
		t.Fatal(err)
	}
	if !publicDocument(doc).Bool("content_editable") || doc.String("mime_type") != "text/csv" {
		t.Fatalf("CSV capability %v", doc)
	}
	for _, input := range []DocumentInput{{Content: " \t\n"}, {Title: "renamed"}} {
		input.ExpectedRevision = objectInt64(doc["revision"])
		doc, err = s.UpdateUserDocument(ctx, actor, doc.String("id"), input)
		if err != nil || doc.String("content") != " \t\n" {
			t.Fatalf("whitespace not preserved: %v %v", doc, err)
		}
	}
	for _, input := range []DocumentInput{{Content: "name,value\nhello,43\n"}, {edits: []textEdit{{"hello", "updated"}}}, {ClearContent: true}} {
		input.ExpectedRevision = objectInt64(doc["revision"])
		doc, err = s.UpdateUserDocument(ctx, actor, doc.String("id"), input)
		if err != nil {
			t.Fatal(err)
		}
	}
	if doc.String("content") != "" {
		t.Fatal("CSV clear did not persist")
	}

	if _, _, err = s.fileImportOperation(ctx, c, "list", fileImportInput{}); err == nil {
		t.Fatal("CSV sent to conversion")
	}
}

func TestImportMultipartSizeBoundary(t *testing.T) {
	for _, size := range []int{0, 1024, 1025} {
		body, kind := mcpFileBody(t, "source.pdf", bytes.Repeat([]byte("x"), size))
		request := httptest.NewRequest("POST", "/", body)
		request.Header.Set("Content-Type", kind)
		_, data, err := readImportMultipartLimit(httptest.NewRecorder(), request, 1024)
		if size == 1024 {
			if err != nil || len(data) != size {
				t.Fatalf("boundary rejected: %v", err)
			}
		} else if err == nil {
			t.Fatalf("invalid size %d accepted", size)
		}
	}
	// An over-limit chunked request must be bounded by actual bytes, not its header.
	body, kind := mcpFileBody(t, "source.pdf", bytes.Repeat([]byte("x"), (64<<10)+1025))
	request := httptest.NewRequest("POST", "/", body)
	request.ContentLength = -1
	request.Header.Set("Content-Type", kind)
	if _, _, err := readImportMultipartLimit(httptest.NewRecorder(), request, 1024); err == nil {
		t.Fatal("oversized chunked upload accepted")
	}
	request = httptest.NewRequest("POST", "/", nil)
	request.ContentLength = importFileLimit + (64 << 10) + 1
	if _, _, err := readImportMultipart(httptest.NewRecorder(), request); err == nil {
		t.Fatal("over-limit Content-Length accepted")
	}
}

func TestImportMultipartAbovePreviousLimit(t *testing.T) {
	// Exercise the real spill-to-disk path above the previous 32 MiB ceiling.
	original := bytes.Repeat([]byte("x"), 33<<20)
	body, kind := mcpFileBody(t, "large.pdf", original)
	request := httptest.NewRequest("POST", "/", body)
	request.Header.Set("Content-Type", kind)
	_, got, err := readImportMultipart(httptest.NewRecorder(), request)
	if err != nil || !bytes.Equal(got, original) {
		t.Fatalf("large upload changed or rejected: %v", err)
	}
	if importFileLimit != 100<<20 {
		t.Fatal("unexpected original size limit")
	}
	// Parsing temp files must have been removed even after the bytes were returned.
	if f, err := request.MultipartForm.File["file"][0].Open(); err == nil {
		f.Close()
		t.Fatal("multipart temporary file was not removed")
	}
}

func TestLargeImageUploadAndReadback(t *testing.T) {
	data := make([]byte, imageUploadLimit+1)
	copy(data, avatarImage(t, "png"))
	name, _, err := readContentImage(data[:imageUploadLimit])
	if err != nil {
		t.Fatalf("100 MiB image rejected: %v", err)
	}
	service := NewService(nil, nil).WithStorage(&avatarStorage{files: map[string][]byte{assetObjectKey("book", name): data[:imageUploadLimit]}})
	got, _, err := service.readAsset(t.Context(), "book", name)
	if err != nil || !bytes.Equal(got, data[:imageUploadLimit]) {
		t.Fatalf("image readback: %v", err)
	}
	if _, _, err := readContentImage(data); err == nil {
		t.Fatal("oversized image accepted")
	}
}
