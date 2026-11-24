package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestCustomLabelColorRoundTrip(t *testing.T) {
	s, err := Open(t.TempDir(), "custom-label-color")
	mustOK(t, err)
	defer s.Close()
	spec, id, now := testSpec(), uuid.NewString(), time.Now()
	spec.Color = "#4A90e2"
	mustOK(t, s.Save(id, 0, spec, true, now))
	p, err := s.Plan(id)
	mustOK(t, err)
	if p.Color != spec.Color {
		t.Fatalf("color changed: %q", p.Color)
	}
	mustOK(t, s.Manual(id, uuid.NewString(), now))
	spec.Color = "mint"
	mustOK(t, s.Save(id, p.Revision, spec, true, now))
	runs, err := s.Runs(id)
	mustOK(t, err)
	if len(runs) != 1 || runs[0].Color != "#4A90e2" {
		t.Fatalf("run lost original color: %+v", runs)
	}
	for _, invalid := range []string{"#abc", "#11223344", "#12345g", "rgba(0,0,0,1)"} {
		spec.Color = invalid
		if spec.Valid() {
			t.Errorf("unexpectedly accepted %q", invalid)
		}
	}
}
