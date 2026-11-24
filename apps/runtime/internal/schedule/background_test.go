package schedule

import (
	"context"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBackgroundProbePreservesActiveRunsAndOwner(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "账号 #1")
	owner := "owner"
	now := time.Now()
	probe := func(id string, want bool) {
		t.Helper()
		got, err := BackgroundNeeded(dir, id)
		if err != nil || got != want {
			t.Fatalf("probe(%q)=%v, %v; want %v", id, got, err, want)
		}
	}
	probe(owner, false)
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("探测创建了目录", err)
	}
	s, err := Open(dir, owner)
	mustOK(t, err)
	defer s.Close()
	probe(owner, false)
	plan, run := uuid.NewString(), uuid.NewString()
	mustOK(t, s.Save(plan, 0, testSpec(), true, now))
	probe(owner, true)
	probe("another", false)
	mustOK(t, s.Save(plan, 1, testSpec(), false, now))
	probe(owner, false)
	mustOK(t, s.Manual(plan, run, now))
	probe(owner, true)
	_, err = s.Claim(context.Background(), now)
	mustOK(t, err)
	probe(owner, true)
	rows, err := s.Runs(plan)
	mustOK(t, err)
	if len(rows) != 1 || rows[0].Status != "running" {
		t.Fatal(rows)
	}
	mustOK(t, s.Finish(run, "completed", ""))
	probe(owner, false)
}
