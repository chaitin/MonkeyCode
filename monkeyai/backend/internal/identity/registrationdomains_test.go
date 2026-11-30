package identity

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmailRegistrationPolicyAndPublicMethods(t *testing.T) {
	const head = `{"email_code_enabled":true,"email_code_auto_registration_enabled":true`
	for _, tc := range []struct {
		tail, email    string
		allow, invalid bool
	}{{"}", "u@other.com", true, false}, {`,"email_code_auto_registration_domains":[]}`, "u@other.com", true, false}, {`,"email_code_auto_registration_domains":["example.com"]}`, "u@x.example.com", false, false}, {`,"email_code_auto_registration_domains":["EXAMPLE.com"]}`, "u@example.com", true, false}, {`,"email_code_auto_registration_domains":null}`, "u@example.com", false, true}, {`,"email_code_auto_registration_domains":["*"]}`, "u@example.com", false, true}} {
		s := NewService(nil, authenticationStub{json.RawMessage(head + tc.tail)}, "")
		m, err := s.loginMethods(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		allowed, err := m.mayRegister(tc.email)
		if allowed != tc.allow || (err != nil) != tc.invalid {
			t.Fatalf("%s: %v %v", tc.tail, allowed, err)
		}
		r := httptest.NewRecorder()
		s.methods(r, httptest.NewRequest("GET", "/methods", nil))
		if r.Code != 200 || strings.Contains(r.Body.String(), "domains") || strings.Contains(r.Body.String(), "example.com") {
			t.Fatal(r.Body.String())
		}
	}
}
func TestRegistrationDomainChangesBetweenCodeAndLogin(t *testing.T) {
	pool := emailDatabase(t)
	sender := &mailStub{}
	const prefix = `{"email_code_enabled":true,"email_code_auto_registration_enabled":true,"email_code_auto_registration_domains":[`
	s := newTestService(pool, authenticationStub{json.RawMessage(prefix + `"example.com"]}`)}, "").WithEmailSender(sender)
	authCall(t, s, "/email/code", emailInput{Email: "user@sub.example.com", Purpose: "login"}, 200)
	if sender.calls != 0 {
		t.Fatal("子域不应收到验证码")
	}
	authCall(t, s, "/email/code", emailInput{Email: "new@example.com", Purpose: "login"}, 200)
	if sender.calls != 1 {
		t.Fatal("允许的域名未收到验证码")
	}
	s.settings = authenticationStub{json.RawMessage(prefix + `"other.com"]}`)}
	authCall(t, s, "/email/login", emailInput{Email: "new@example.com", Code: sender.code}, 401)
	var count int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM users WHERE email='new@example.com'").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	if _, err := s.insertUser(t.Context(), "已有用户", "member@outside.com", "user", ""); err != nil {
		t.Fatal(err)
	}
	authCall(t, s, "/email/code", emailInput{Email: "member@outside.com", Purpose: "login"}, 200)
	authCall(t, s, "/email/login", emailInput{Email: "member@outside.com", Code: sender.code}, 200)
}
