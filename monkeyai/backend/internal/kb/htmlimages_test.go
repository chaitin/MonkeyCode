package kb

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
)

func TestHTMLImageDescriptionsPreservePosition(t *testing.T) {
	data := avatarImage(t, "png")
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(data)
	input := `<p>前文</p><IMG SRC="` + source + `" alt="old"><p>中间</p><img src='` + source + `'/><p>后文</p>`
	calls := 0
	got, err := describeDocumentImages(input, "html", func(b []byte, mime string) (string, error) {
		calls++
		if !bytes.Equal(b, data) || mime != "image/png" {
			t.Fatal("incorrect image bytes")
		}
		return "狗 & <草地>", nil
	})
	expected := `<p>前文</p><span>[图片描述：狗 &amp; &lt;草地&gt;]</span><p>中间</p><span>[图片描述：狗 &amp; &lt;草地&gt;]</span><p>后文</p>`
	if err != nil || got != expected || calls != 1 {
		t.Fatalf("got=%q calls=%d err=%v", got, calls, err)
	}
}

func TestHTMLImageDescriptionFailures(t *testing.T) {
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
	for _, input := range []string{`<img src="data:image/png;base64,???">`, `<img src="data:image/png;base64,aGVsbG8=">`, `<img srcset="` + source + ` 1x">`, `<img src="` + source + `">`} {
		got, err := describeDocumentImages(input, "html", func([]byte, string) (string, error) { return "", errors.New("vision unavailable") })
		if err == nil || got != "" {
			t.Fatalf("accepted failed conversion: %q %v", got, err)
		}
	}
	input := `<p>正文</p><img src="https://example.test/a.png">`
	got, err := describeDocumentImages(input, "html", func([]byte, string) (string, error) { t.Fatal("unexpected image download"); return "", nil })
	if err != nil || got != input {
		t.Fatalf("changed ordinary HTML: %q %v", got, err)
	}
}

func TestLearningImagesPreservesOriginal(t *testing.T) {
	for _, kind := range []string{"html", "svg", "md"} {
		t.Run(kind, func(t *testing.T) {
			pool, actor := kbTestPool(t)
			s, kbID, docID := seedLearningKB(t, pool, actor, OperationRebuildParse, "pending")
			storage := &avatarStorage{files: map[string][]byte{}}
			vision := &visionStub{content: "一只棕色的狗坐在草地上"}
			s.WithStorage(storage).WithImageDescriber(vision)
			s.models = callbackEmbedder(func(_ context.Context, _, content string) (model.EmbeddingResult, error) {
				if strings.Contains(content, "base64") || !strings.Contains(content, "棕色") {
					t.Fatal("embedding received raw image")
				}
				if kind == "html" && (strings.Contains(content, "<p>") || strings.Contains(content, "<span>")) {
					t.Fatal("HTML markup reached embedding")
				}
				return model.EmbeddingResult{Vector: []float64{1, 2, 3}}, nil
			})
			source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
			input := imageDocument(kind, source)
			if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_documents SET file_type=$3,content=$2 WHERE id=$1`, docID, input, kind); err != nil {
				t.Fatal(err)
			}
			// Start with stale chunks to exercise the explicit restudy entry.
			if _, err := pool.Exec(t.Context(), `INSERT INTO knowledge_base_chunks(kb_id,document_id,chunk_index,content) VALUES($1,$2,0,'stale image chunk')`, kbID, docID); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_documents SET chunk_count=1 WHERE id=$1`, docID); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_learning_jobs SET document_id=$2 WHERE kb_id=$1`, kbID, docID); err != nil {
				t.Fatal(err)
			}
			pending, err := s.RestudyDocument(t.Context(), docID)
			if err != nil || pending.String("status") != "pending" || pending.String("content") != input {
				t.Fatalf("pending=%v err=%v", pending, err)
			}
			oldChunks, err := s.ListChunks(t.Context(), docID)
			if err != nil || len(oldChunks) != 0 {
				t.Fatalf("old chunks=%v err=%v", oldChunks, err)
			}
			if worked, err := s.runLearningJob(t.Context()); err != nil || !worked {
				t.Fatalf("worked=%v err=%v", worked, err)
			}
			doc, err := s.GetDocument(t.Context(), docID)
			if err != nil || doc.String("status") != "learned" || doc.String("content") != input {
				t.Fatalf("doc=%v err=%v", doc, err)
			}
			if vision.calls != 1 || len(storage.files) != 1 {
				t.Fatalf("calls=%d assets=%d kb=%s", vision.calls, len(storage.files), kbID)
			}
			chunks, err := s.ListChunks(t.Context(), docID)
			if err != nil || len(chunks) == 0 {
				t.Fatalf("chunks=%v err=%v", chunks, err)
			}
			for _, chunk := range chunks {
				if kind == "html" && strings.Contains(chunk.String("content"), "<span>") {
					t.Fatal("HTML markup in chunks")
				}
				if strings.Contains(chunk.String("content"), "base64") {
					t.Fatal("raw image in chunks")
				}
			}
		})
	}
}

func imageDocument(kind, source string) string {
	switch kind {
	case "svg":
		return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><text>前文</text><image xlink:href="` + source + `"></image><text>后文</text></svg>`
	case "md":
		return "前文\n\n![照片](" + source + ")\n\n后文"
	default:
		return `<p>前文</p><img src="` + source + `"><p>后文</p>`
	}
}

func TestLearningImageFormats(t *testing.T) {
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
	for _, tc := range []struct{ kind, input string }{
		{"html", imageDocument("html", source)},
		{"svg", imageDocument("svg", source)},
		{"svg", `<svg><image href="` + source + `"/></svg>`},
		{"md", imageDocument("md", source)},
		{"md", "前文\n\n![照片][pic]\n\n后文\n\n[pic]: " + source},
		{"md", imageDocument("html", source)},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			calls := 0
			got, err := describeDocumentImages(tc.input, tc.kind, func([]byte, string) (string, error) { calls++; return "棕色小狗", nil })
			if err != nil || calls != 1 || !strings.Contains(got, "棕色小狗") || strings.Contains(got, "base64") {
				t.Fatalf("got=%s calls=%d err=%v", got, calls, err)
			}
			if strings.Contains(tc.input, "前文") && !(strings.Index(got, "前文") < strings.Index(got, "棕色小狗") && strings.Index(got, "棕色小狗") < strings.Index(got, "后文")) {
				t.Fatal("image position changed")
			}
		})
	}
}

func TestImageFailureStillCompletesLearning(t *testing.T) {
	pool, actor := kbTestPool(t)
	s, kbID, docID := seedLearningKB(t, pool, actor, OperationRebuildParse, "pending")
	vision := &visionStub{content: ""}
	s.WithStorage(&avatarStorage{files: map[string][]byte{}}).WithImageDescriber(vision)
	s.models = callbackEmbedder(func(_ context.Context, _, content string) (model.EmbeddingResult, error) {
		if !strings.Contains(content, "图片识别失败") || strings.Contains(content, "base64") {
			t.Errorf("unexpected embedding input: %q", content)
		}
		return model.EmbeddingResult{Vector: []float64{1, 2, 3}}, nil
	})
	input := imageDocument("html", "data:image/png;base64,"+base64.StdEncoding.EncodeToString(avatarImage(t, "png")))
	if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_documents SET file_type='html',content=$2 WHERE id=$1`, docID, input); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_learning_jobs SET document_id=$2 WHERE kb_id=$1`, kbID, docID); err != nil {
		t.Fatal(err)
	}
	if worked, err := s.runLearningJob(t.Context()); err != nil || !worked {
		t.Fatalf("worked=%v err=%v", worked, err)
	}
	doc, err := s.GetDocument(t.Context(), docID)
	if err != nil || doc.String("status") != "learned" || doc.String("content") != input || objectInt64(doc["chunk_count"]) == 0 || vision.calls != 3 {
		t.Fatalf("doc=%v calls=%d err=%v", doc, vision.calls, err)
	}
	var attempts int
	var status string
	if err := pool.QueryRow(t.Context(), `SELECT attempts,status FROM knowledge_base_learning_jobs WHERE document_id=$1`, docID).Scan(&attempts, &status); err != nil || attempts != 1 || status != "succeeded" {
		t.Fatalf("attempts=%d status=%s err=%v", attempts, status, err)
	}
}

func TestMarkdownAndHTMLShareEmbeddedImage(t *testing.T) {
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
	calls := 0
	got, err := describeDocumentImagesParallel(t.Context(), "![x]("+source+")\n\n<img src=\""+source+"\">", "md", 2, func(context.Context, []byte, string) (string, error) { calls++; return "共同描述", nil })
	if err != nil || calls != 1 || strings.Count(got, "共同描述") != 2 || strings.Contains(got, "base64") {
		t.Fatalf("got=%s calls=%d err=%v", got, calls, err)
	}
}
