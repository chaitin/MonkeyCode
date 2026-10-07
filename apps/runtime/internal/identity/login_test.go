package identity

import (
	"net/url"
	"testing"
)

// RFC 7636 附录 B 的向量。
func TestPKCEChallenge(t *testing.T) {
	got := pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
	want := "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	if got != want {
		t.Fatalf("challenge = %q, want %q", got, want)
	}
}

func TestAuthorizeURL(t *testing.T) {
	got, err := authorizeURL("https://example.invalid/oauth/authorize", "http://127.0.0.1:4321/oauth/callback", "challenge", "state-1")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(got)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Scheme != "https" || parsed.Host != "example.invalid" || parsed.Path != "/oauth/authorize" {
		t.Fatalf("unexpected endpoint in %q", got)
	}
	query := parsed.Query()
	for key, want := range map[string]string{"response_type": "code", "client_id": ClientID, "redirect_uri": "http://127.0.0.1:4321/oauth/callback", "code_challenge": "challenge", "code_challenge_method": "S256", "state": "state-1"} {
		if query.Get(key) != want {
			t.Errorf("%s = %q, want %q", key, query.Get(key), want)
		}
	}
	if len(query) != 6 {
		t.Errorf("unexpected extra query parameters: %v", query)
	}
}

func TestRandomURLSafe(t *testing.T) {
	a, err := randomURLSafe(32)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := randomURLSafe(32)
	if a == b || len(a) != 43 {
		t.Fatalf("expected two distinct 43-char values, got %q and %q", a, b)
	}
}
