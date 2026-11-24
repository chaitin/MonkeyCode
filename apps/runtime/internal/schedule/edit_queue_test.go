package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestEditPreservesDueAndAcceptedRuns(t *testing.T) {
	for _, phase := range []string{"due", "scheduled-queued", "manual-queued"} {
		t.Run(phase, func(t *testing.T) {
			s, err := Open(t.TempDir(), "device")
			mustOK(t, err)
			defer s.Close()
			at := time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC)
			spec, id, key := testSpec(), uuid.NewString(), uuid.NewString()
			mustOK(t, s.Save(id, 0, spec, true, at.Add(-time.Hour)))
			now := at.Add(time.Second)
			if phase == "scheduled-queued" {
				mustOK(t, s.Register(at))
			}
			if phase == "manual-queued" {
				now = at.Add(-time.Minute)
				mustOK(t, s.Manual(id, key, now))
			}
			oldPrompt := spec.Prompt
			spec.Name, spec.Color = "新名字", "mint"
			if phase == "manual-queued" {
				spec.Clock, spec.Prompt = "11:00", "新版指令"
			}
			mustOK(t, s.Save(id, 1, spec, true, now))
			mustOK(t, s.Register(now))
			r, err := s.Claim(t.Context(), now)
			mustOK(t, err)
			if phase == "manual-queued" {
				if !r.Manual || r.ID != key || r.Spec.Prompt != oldPrompt {
					t.Fatal(r)
				}
			} else if r.Manual || r.Due != at.UnixMilli() {
				t.Fatal(r)
			}
			rows, err := s.Runs(id)
			mustOK(t, err)
			if len(rows) != 1 {
				t.Fatal(rows)
			}
		})
	}
}
