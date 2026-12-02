package kb

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestHTMLLearningText(t *testing.T) {
	input := `<!doctype html><html><head><title>metadata</title><style>.secret { color:red }</style></head><body><!--comment--><h1>部署文档</h1><p class="classsecret" style="background: red">前文<strong>强调</strong>&amp;后文</p><script>javascriptsecret()</script><template>templatesecret</template><div hidden>hiddensecret</div><div aria-hidden="true">ariasecret</div><p>下一段<br>换行</p><table><tr><td>甲</td><td>乙</td></tr></table><p>&lt;示例&gt;</p></body></html>`
	got, err := htmlLearningText(input)
	want := "部署文档\n前文强调&后文\n下一段\n换行\n甲 乙\n<示例>"
	if err != nil || got != want {
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestHTMLLearningImageDescriptionBecomesBodyText(t *testing.T) {
	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString(avatarImage(t, "png"))
	converted, err := describeDocumentImages(`<p>前文</p><img src="`+source+`"><p>后文</p>`, "html", func([]byte, string) (string, error) { return "图片包含 <标签> & 文字", nil })
	if err != nil {
		t.Fatal(err)
	}
	got, err := htmlLearningText(converted)
	if err != nil || got != "前文\n[图片描述：图片包含 <标签> & 文字]\n后文" {
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestHTMLLearningCSSDoesNotCreateChunks(t *testing.T) {
	got, err := htmlLearningText("<style>" + strings.Repeat(".css {color: red}", 10000) + "</style><p>正文</p>")
	if err != nil || got != "正文" || len(splitContent(got)) != 1 {
		t.Fatalf("got=%q err=%v", got, err)
	}
	got, err = htmlLearningText("<style>body{color:red}</style><script>alert(1)</script>")
	if err != nil || len(splitContent(got)) != 0 {
		t.Fatalf("non-body content created chunks: %q %v", got, err)
	}
}
