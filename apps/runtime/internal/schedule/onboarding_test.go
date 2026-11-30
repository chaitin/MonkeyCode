// [INPUT]: 依赖随包样例、计划写入事务与附件快照读取。
// [OUTPUT]: 验证每种语言的三类附件可保存，并拒绝未登记的样例和文件名。
// [POS]: 入职样例文件清单与运行时读取契约回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package schedule

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestOnboardingSampleAttachments(t *testing.T) {
	s, err := Open(t.TempDir(), "user")
	mustOK(t, err)
	defer s.Close()
	for _, lang := range []string{"zh", "en", "zh-TW", "ja-JP", "ko-KR", "es-419", "fr-FR", "de-DE", "ru-RU", "ar"} {
		spec := testSpec()
		for _, key := range []string{"checklist", "accounts", "training"} {
			id := lang + "/" + key
			spec.Attachments = append(spec.Attachments, Attachment{Name: onboardingNames[id], URI: "schedule-sample:" + id})
		}
		id := uuid.NewString()
		mustOK(t, s.Save(id, 0, spec, true, time.Now()))
		plan, err := s.Plan(id)
		mustOK(t, err)
		if len(plan.Attachments) != 3 {
			t.Fatal("示例附件不完整")
		}
		for _, ref := range plan.Attachments {
			data, _, err := s.AttachmentContent(id, ref)
			mustOK(t, err)
			if len(data) == 0 || !strings.HasPrefix(ref.URI, attachmentPrefix) {
				t.Fatal("示例资料未保存", ref.Name)
			}
		}
	}
	for _, key := range []string{"zh/unknown", "../attachments.go", "zh/accounts"} {
		_, err := attachmentSource(Attachment{Name: "other.md", URI: "schedule-sample:" + key}, maxAttachmentBytes)
		if !errors.Is(err, ErrAttachment) {
			t.Fatal("不应读取非清单文件", key, err)
		}
	}
}
