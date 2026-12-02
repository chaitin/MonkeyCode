package kb

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
)

func TestStoredImageLearningReferencesAndFailures(t *testing.T) {
	name := strings.Repeat("a", 64) + ".png"
	url := assetURL("book", name)
	source := "前文\n\n![one](" + url + ")\n\n中间\n\n<img src=\"" + url + "\">\n\n![ref][pic]\n\n后文\n\n[pic]: " + url
	for _, fail := range []bool{false, true} {
		calls := 0
		got, err := describeStoredImages(t.Context(), source, "book", 3, func(_ context.Context, asset string) (string, error) {
			calls++
			if asset != name {
				t.Fatal(asset)
			}
			if fail {
				return "", errors.New("unavailable")
			}
			return "画面描述", nil
		})
		want, attempts := "画面描述", 1
		if fail {
			want, attempts = "图片识别失败", 3
		}
		if err != nil || calls != attempts || strings.Count(got, want) != 3 || !strings.Contains(got, "后文") {
			t.Fatalf("got=%s calls=%d err=%v", got, calls, err)
		}
		if strings.Index(got, want) < strings.Index(got, "前文") || strings.LastIndex(got, want) > strings.Index(got, "后文") {
			t.Fatal("wrong image position")
		}
	}
}

func TestStoredImagesRejectForeignReferencesAndIgnoreExamples(t *testing.T) {
	url := assetURL("book", strings.Repeat("a", 64)+".png")
	examples := "[link](" + url + ")\n\n```html\n<img src=\"" + url + "\">\n```\n\n`![example](" + url + ")`"
	got, err := describeStoredImages(t.Context(), examples, "book", 2, func(context.Context, string) (string, error) { t.Fatal("example fetched"); return "", nil })
	if err != nil || got != examples {
		t.Fatalf("got=%s err=%v", got, err)
	}
	for _, source := range []string{"https://127.0.0.1/a.png", assetURL("other", strings.Repeat("a", 64)+".png"), "/api/kb/book/assets/../a.png"} {
		got, err := describeStoredImages(t.Context(), "![x]("+source+")", "book", 2, func(context.Context, string) (string, error) { t.Fatal("unsafe reference fetched"); return "", nil })
		if err != nil || !strings.Contains(got, "图片解析失败") {
			t.Fatalf("got=%s err=%v", got, err)
		}
	}
}

func TestConvertedFormatsLearnStoredImages(t *testing.T) {
	for _, kind := range []string{"pdf", "docx", "pptx", "xls", "xlsx"} {
		t.Run(kind, func(t *testing.T) {
			pool, actor := kbTestPool(t)
			s, kbID, docID := seedLearningKB(t, pool, actor, OperationRebuildParse, "pending")
			data := avatarImage(t, "png")
			name, _, err := readContentImage(data)
			if err != nil {
				t.Fatal(err)
			}
			storage := &avatarStorage{files: map[string][]byte{assetObjectKey(kbID, name): data}}
			vision := &visionStub{content: "棕色小狗"}
			s.WithStorage(storage).WithImageDescriber(vision)
			var embedded atomic.Int32
			s.models = callbackEmbedder(func(_ context.Context, _, content string) (model.EmbeddingResult, error) {
				embedded.Add(1)
				if !strings.Contains(content, "棕色小狗") || strings.Contains(content, "/assets/") {
					t.Errorf("bad embedding text: %s", content)
				}
				return model.EmbeddingResult{Vector: []float64{1, 2, 3}}, nil
			})
			source := "前文\n\n![图片](" + assetURL(kbID, name) + ")\n\n后文"
			if _, err = pool.Exec(t.Context(), `UPDATE knowledge_base_documents SET file_type=$2,content=$3 WHERE id=$1`, docID, kind, source); err != nil {
				t.Fatal(err)
			}
			if _, err = pool.Exec(t.Context(), `UPDATE knowledge_base_learning_jobs SET document_id=$2 WHERE kb_id=$1`, kbID, docID); err != nil {
				t.Fatal(err)
			}
			if worked, err := s.runLearningJob(t.Context()); err != nil || !worked {
				t.Fatalf("worked=%v err=%v", worked, err)
			}
			doc, err := s.GetDocument(t.Context(), docID)
			if err != nil || doc.String("status") != "learned" || doc.String("content") != source || vision.calls != 1 || embedded.Load() == 0 {
				t.Fatalf("doc=%v calls=%d err=%v", doc, vision.calls, err)
			}
		})
	}
}
