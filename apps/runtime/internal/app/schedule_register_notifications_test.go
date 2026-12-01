package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

func TestScheduleRegistrationNoticesOnLocalPage(t *testing.T) {
	a, _, _ := operationApp(t)
	db, err := schedule.Open(t.TempDir(), "isolated")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a.schedules = db
	a.identity = identity.New(identity.Options{ServerURL: "https://fixture.invalid", ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(string) {}})
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	check(a.identity.Adopt(&identity.Credentials{Server: "https://fixture.invalid", UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}))
	page, other := newRemoteTestTransport(), newRemoteTestTransport()
	pc, oc := a.Connect(t.Context(), page, true), a.Connect(t.Context(), other, false)
	defer pc.Close()
	defer oc.Close()
	now := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	setup := func(name, rule, notice string, block bool) {
		t.Helper()
		id := uuid.NewString()
		spec := schedule.Spec{Name: name, Prompt: "fixture", Rule: rule, Zone: "UTC", Clock: "09:00", Effort: "default", Notice: notice}
		check(db.Save(id, 0, spec, true, now))
		if block {
			check(db.Manual(id, uuid.NewString(), now))
		}
	}
	setup("block", "daily", "important", true)
	setup("silent", "daily", "none", true)
	setup("expiry", "5", "all", false)
	register := func(at time.Time) {
		t.Helper()
		check(db.RegisterWithResults(at, nil, func(r schedule.Run) {
			rows, e := db.Runs(r.Plan)
			check(e)
			found := false
			for _, v := range rows {
				if v.ID == r.ID && v.Status == r.Status {
					found = true
					break
				}
			}
			if !found {
				t.Fatal("not published after commit")
			}
			a.notifySchedule(r, a.logoutEpoch.Load())
		}))
	}
	due := now.Add(time.Hour)
	register(due)
	register(due)
	register(due.Add(25 * time.Hour))
	register(due.Add(25 * time.Hour))
	pc.Notify("test/end", nil)
	oc.Notify("test/end", nil)
	read := func(w *remoteTestTransport) map[string]int {
		t.Helper()
		seen := map[string]bool{}
		counts := map[string]int{}
		timer := time.NewTimer(3 * time.Second)
		defer timer.Stop()
		for {
			select {
			case b := <-w.out:
				var m struct {
					Method string
					Params struct{ ID, Plan, Name, Status string }
				}
				check(json.Unmarshal(b, &m))
				switch m.Method {
				case "test/end":
					return counts
				case "_monkeyai/schedules/finished":
					run, err := db.RunByID(m.Params.Plan, m.Params.ID)
					check(err)
					if run.Name != m.Params.Name || run.Status != m.Params.Status {
						t.Fatal("通知没有指向对应的执行记录", m.Params)
					}
					if seen[m.Params.ID] {
						t.Fatal("duplicate notice", m.Params.ID)
					}
					seen[m.Params.ID] = true
					counts[m.Params.Name+"/"+m.Params.Status]++
				}
			case <-timer.C:
				t.Fatal("missing notification fence")
			}
		}
	}
	got := read(page)
	if len(got) != 2 || got["block/skipped"] != 2 || got["expiry/missed"] != 1 {
		t.Fatalf("local page notices: %v", got)
	}
	if got := read(other); len(got) != 0 {
		t.Fatalf("non-page received notices: %v", got)
	}
}
