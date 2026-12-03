package kb

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
)

func TestMarkdownDataImageExamples(t *testing.T) {
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
	example := "~~~html\n<img src=\"" + source + "\">\n~~~"
	for _, input := range []string{"图片前缀是 data:image/", example} {
		got, err := describeDocumentImagesParallel(t.Context(), input, "md", 1, func(context.Context, []byte, string) (string, error) {
			t.Fatal("example invoked vision")
			return "", nil
		})
		if err != nil || got != input {
			t.Fatalf("example changed: %q, %v", got, err)
		}
	}
	input := "![pic][ref]\n\n[ref]: " + source + "\n\n" + example
	got, err := describeDocumentImagesParallel(t.Context(), input, "md", 1, func(context.Context, []byte, string) (string, error) { return "小狗", nil })
	if err != nil || !strings.Contains(got, "[ref]: #embedded-image") || !strings.HasSuffix(got, example) {
		t.Fatalf("mixed example changed: %s, %v", got, err)
	}
}

func TestMixedImagesWithFencedVisionDescription(t *testing.T) {
	// Match the Markdown shape returned by app.visionDescription, including its
	// final fence with no trailing newline.
	description := "## 画面描述\n\n```text\n小狗\n```\n\n## 图片内文字\n\n```text\n未见可辨识文字\n```"
	for _, embedded := range []bool{false, true} {
		name := "stored"
		source := assetURL("book", strings.Repeat("a", 64)+".png")
		if embedded {
			name = "embedded"
			source = "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
		}
		t.Run(name, func(t *testing.T) {
			for _, htmlFirst := range []bool{false, true} {
				markdown := "![one](" + source + ")"
				tag := "<img src=\"" + source + "\">"
				first, second := markdown, tag
				if htmlFirst {
					first, second = second, first
				}
				example := "\n\n```html\n<img src=\"example.png\">\n```"
				input := "前文\n\n" + first + "\n\n中间\n\n" + second + "\n\n后文" + example
				calls := 0
				var got string
				var err error
				if embedded {
					got, err = describeDocumentImagesParallel(t.Context(), input, "md", 2, func(context.Context, []byte, string) (string, error) {
						calls++
						return description, nil
					})
				} else {
					got, err = describeStoredImages(t.Context(), input, "book", 2, func(context.Context, string) (string, error) {
						calls++
						return description, nil
					})
				}
				if err != nil || calls != 1 || strings.Count(got, description) != 2 || strings.Contains(got, source) || !strings.HasSuffix(got, example) {
					t.Fatalf("htmlFirst=%v calls=%d err=%v output=%s", htmlFirst, calls, err, got)
				}
				if strings.Index(got, description) > strings.Index(got, "中间") || strings.LastIndex(got, description) < strings.Index(got, "中间") {
					t.Fatalf("image positions changed: %s", got)
				}
			}
		})
	}
}
