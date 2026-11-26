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
	for _, lang := range []string{"zh", "en"} {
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
