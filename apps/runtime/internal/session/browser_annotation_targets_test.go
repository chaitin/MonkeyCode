// [INPUT]: 真实附件消息组装与两张带目标信息的标记截图。
// [OUTPUT]: 验证批注显式关联各自图片，不泄露底图、几何或 URL 登录信息。
// [POS]: 模型输入入口的独立回归，不调用模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestBrowserAnnotationTargetsIdentifyTheirMarkedImages(t *testing.T) {
	files := []store.QueuedAttachment{}
	for i, path := range []string{".monkeyai/uploads/attachment-one/marked.png", ".monkeyai/uploads/attachment-two/marked.png"} {
		name := []string{"创建项目", "000"}[i]
		annotation := &store.BrowserAnnotation{Version: 1, ID: "capture", URL: "https://user:private@example.com/?token=private#session", Title: "项目概览", BaseURI: "file:///private/base.png", Width: 100, Height: 80, Items: []store.BrowserAnnotationItem{
			{ID: "note", Number: 1, Text: "修改" + name, Rect: store.BrowserAnnotationRect{Width: .1, Height: .1}, Target: &store.BrowserAnnotationTarget{Kind: "element", Tag: "button", Name: name, Selector: "button"}},
		}}
		files = append(files, store.QueuedAttachment{Name: "批注.png", Path: path, IsImage: true, BrowserAnnotation: annotation})
	}
	prompt := attachmentMessage("按批注修改", files, nil)
	for _, file := range files {
		label := "以下批注对应标记截图：\"" + file.Path + "\""
		if !strings.Contains(prompt, label+"\n"+file.BrowserAnnotation.Prompt()) || !strings.Contains(prompt, "[图片] "+file.Path) {
			t.Fatalf("missing image association: %s", prompt)
		}
	}
	for _, secret := range []string{"user:private", "token=private", "#session", "baseUri", "\"rect\"", "file:///private/base.png"} {
		if strings.Contains(prompt, secret) {
			t.Fatalf("private metadata leaked: %s", secret)
		}
	}
	if !strings.HasPrefix(prompt, "按批注修改\n") || strings.Count(prompt, "用户批注：") != 2 {
		t.Fatal("lost user request or comments")
	}
}
