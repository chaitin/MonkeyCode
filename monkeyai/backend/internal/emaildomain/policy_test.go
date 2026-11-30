package emaildomain

import (
	"errors"
	"slices"
	"testing"
)

func TestRegistrationDomainPolicy(t *testing.T) {
	domains, e := Normalize([]string{" Example.COM ", "example.com", "bücher.example"})
	if e != nil || !slices.Equal(domains, []string{"example.com", "xn--bcher-kva.example"}) {
		t.Fatal(domains, e)
	}
	for email, want := range map[string]bool{"user@EXAMPLE.COM": true, "person@bücher.example": true, "x@sub.example.com": false, "x@notexample.com": false, "x@example.com.invalid": false} {
		if Allows(domains, email) != want {
			t.Errorf("%s：预期 %v", email, want)
		}
	}
	for _, s := range []string{"", "@example.com", "https://example.com", "*.example.com", "example.com/", "a..com", "a-.com", "127.0.0.1"} {
		_, err := Normalize([]string{"example.com", s})
		var bad InvalidDomain
		if !errors.As(err, &bad) || bad.Line != 2 {
			t.Errorf("%q: %v", s, err)
		}
	}
	if !Allows([]string{}, "a@other.com") {
		t.Fatal("空列表不应限制注册")
	}
}
