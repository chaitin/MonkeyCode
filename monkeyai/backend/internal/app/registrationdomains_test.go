package app

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/emaildomain"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/setting"
)

// The old form omits the list (or echoes a stale list). Neither write order
// may roll back a domain change or lose a concurrently saved login setting.
func TestAuthenticationPatchesPreserveOtherSettings(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	actor := resource.ID()
	if _, err := pool.Exec(ctx, "INSERT INTO users(id,name,email,role) VALUES($1,'admin','domains@example.com','admin')", actor); err != nil {
		t.Fatal(err)
	}
	repo := setting.NewPostgres(pool)
	svc := setting.NewService(repo)
	put := func(enabled, pass bool, stale []string) error {
		o := map[string]any{"email_code_auto_registration_enabled": enabled, "email_code_enabled": true, "password_enabled": pass}
		if stale != nil {
			o[emaildomain.Key] = stale
		}
		b, err := json.Marshal(o)
		if err != nil {
			return err
		}
		_, err = svc.Put(ctx, "authentication", b, 1, actor)
		return err
	}
	verify := func(pass bool, expected []string) {
		t.Helper()
		r, err := repo.Get(ctx, "authentication")
		if err != nil {
			t.Fatal(err)
		}
		var v struct {
			Password bool     `json:"password_enabled"`
			Domains  []string `json:"email_code_auto_registration_domains"`
		}
		if err = json.Unmarshal(r.Value, &v); err != nil || v.Password != pass || !slices.Equal(v.Domains, expected) {
			t.Fatal(v, err)
		}
	}
	if err := put(true, true, nil); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	errs := make(chan error, 2)
	go func() { <-start; errs <- repo.PatchRegistrationDomains(ctx, []string{"example.com"}, actor) }()
	go func() { <-start; errs <- put(true, false, []string{"stale.example"}) }()
	close(start)
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	verify(false, []string{"example.com"})
	if err := put(false, true, nil); err != nil {
		t.Fatal(err)
	}
	if err := repo.PatchRegistrationDomains(ctx, []string{}, actor); err == nil {
		t.Fatal("关闭后仍可清空白名单")
	}
	verify(true, []string{"example.com"})
}
