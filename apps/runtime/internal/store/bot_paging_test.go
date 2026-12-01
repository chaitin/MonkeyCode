package store

import "testing"

func TestBotSteerAndSingleMessagePaging(t *testing.T) {
	for _, mode := range []string{"live", "committed", "commit-between-pages"} {
		t.Run(mode, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("previous")
			f.start("first")
			_, err := f.store.Record("session", EventInput{Direction: "in", RequestMethod: "session/sendMessage", Message: []byte(`{"jsonrpc":"2.0","id":1,"result":{"execution_id":"execution-1"}}`)})
			if err != nil {
				t.Fatal(err)
			}
			f.event("model_delta", map[string]any{"text": "partial"})
			f.event("user_message", map[string]any{"source": "steer", "message": "follow-up"})
			f.event("model_delta", map[string]any{"text": "final"})
			if mode == "committed" {
				f.finish()
			}
			all := f.page(f.store, PageOptions{}).Messages
			if len(all) != 6 {
				t.Fatalf("unexpected history size %d", len(all))
			}
			for _, m := range all[2:] {
				if m.ExecutionID != "execution-1" {
					t.Fatalf("missing execution on %s", m.ID)
				}
			}
			one := float64(1)
			opts := PageOptions{Limit: &one, StrictOlderLimit: true}
			for i := len(all) - 1; i >= 0; i-- {
				p := f.page(f.store, opts)
				if len(p.Messages) != 1 || p.Messages[0].ID != all[i].ID {
					t.Fatalf("unexpected page at %d: %+v", i, p.Messages)
				}
				if i == 0 {
					if p.OlderCursor != nil {
						t.Fatal("unexpected final cursor")
					}
					break
				}
				if p.OlderCursor == nil {
					t.Fatal("early end")
				}
				opts.Cursor = *p.OlderCursor
				if mode == "commit-between-pages" && i == len(all)-1 {
					f.finish()
					f.turn("newer")
				}
			}
		})
	}
}
