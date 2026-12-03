package session

import (
	"context"
	"fmt"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestChildRegistrationAndPurgeSerialize(t *testing.T) {
	for _, first := range []string{"登记先", "清除先"} {
		t.Run(first, func(t *testing.T) {
			s, auth, user, token := sessionDBFixture(t)
			s.WithPurgeAuthorizer(func(context.Context) bool { return true })
			root, child, machine := resource.ID(), resource.ID(), resource.ID()
			turnSeedTime := time.Now().UTC().Truncate(time.Second)
			root = turnSeedSession(t, s, user, turnSeedTime)
			router := chi.NewRouter()
			router.Use(auth.RequireAgent)
			s.RegisterAgent(router)
			s.RegisterAdmin(router)
			call := func(put bool) int {
				method, path, body := "DELETE", "/sessions/"+root, ""
				if put {
					method, path, body = "PUT", "/sessions/"+child, fmt.Sprintf(`{"state_seq":1,"session_type":"conversation","parent_session_id":%q,"started_at":%q,"client":{"type":"desktop","machine_id":%q}}`, root, turnSeedTime.Format(time.RFC3339), machine)
				}
				r := httptest.NewRequest(method, path, strings.NewReader(body))
				r.Header.Set("Authorization", "Bearer "+token)
				r.Header.Set("X-MAI-Machine-ID", machine)
				r.Header.Set("X-Confirm-Session-ID", root)
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				return w.Code
			}
			held, err := s.pool.Begin(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer held.Rollback(context.Background())
			if _, err := readSession(t.Context(), held, root, true); err != nil {
				t.Fatal(err)
			}
			pid := held.Conn().PgConn().PID()
			send := func(put bool) <-chan int { ch := make(chan int, 1); go func() { ch <- call(put) }(); return ch }
			childFirst := first == "登记先"
			one := send(childFirst)
			deadline := time.Now().Add(5 * time.Second)
			for {
				var waiting bool
				if err := s.pool.QueryRow(t.Context(), "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)))", pid).Scan(&waiting); err != nil {
					t.Fatal(err)
				}
				if waiting {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("首个 HTTP 请求未到达父行锁")
				}
				time.Sleep(time.Millisecond * 5)
			}
			two := send(!childFirst)
			if err := held.Commit(t.Context()); err != nil {
				t.Fatal(err)
			}
			a, b := <-one, <-two
			if (childFirst && (a != 200 || b != 204)) || (!childFirst && (a != 204 || b != http.StatusGone)) {
				t.Fatalf("请求顺序 %s：%d,%d", first, a, b)
			}
			if got := call(true); got != 410 {
				t.Fatalf("清除后重新登记返回 %d", got)
			}
			var live int
			if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM sessions WHERE id=$1 AND purged_at IS NULL", child).Scan(&live); err != nil || live != 0 {
				t.Fatalf("清除后仍有活动子会话 %d: %v", live, err)
			}
		})
	}
}
