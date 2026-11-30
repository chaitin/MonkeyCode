// Package emaildomain implements the domain policy for new email-code accounts only.
package emaildomain

import (
	"errors"
	"fmt"
	"golang.org/x/net/idna"
	"net"
	"slices"
	"strings"
)

const Key = "email_code_auto_registration_domains"

// ToASCII gives internationalized domains the same representation at both boundaries.
func canonical(raw string) (string, bool) {
	d, err := idna.Lookup.ToASCII(strings.ToLower(strings.TrimSpace(raw)))
	if err != nil || len(d) > 253 || net.ParseIP(d) != nil {
		return "", false
	}
	parts := strings.Split(d, ".")
	if len(parts) < 2 {
		return "", false
	}
	for _, part := range parts {
		if len(part) == 0 || len(part) > 63 || part[0] == '-' || part[len(part)-1] == '-' {
			return "", false
		}
		for _, c := range part {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return "", false
			}
		}
	}
	if strings.Trim(parts[len(parts)-1], "0123456789") == "" {
		return "", false
	}
	return d, true
}

type InvalidDomain struct{ Line int }

func (e InvalidDomain) Error() string {
	return fmt.Sprintf("第 %d 项不是有效的邮箱域名", e.Line)
}
func Normalize(input []string) ([]string, error) {
	if input == nil {
		return nil, errors.New("域名列表必须是数组")
	}
	out := make([]string, 0, len(input))
	seen := make(map[string]bool, len(input))
	for i, v := range input {
		domain, ok := canonical(v)
		if !ok {
			return nil, InvalidDomain{i + 1}
		}
		if !seen[domain] {
			out = append(out, domain)
			seen[domain] = true
		}
	}
	return out, nil
}
func Allows(domains []string, email string) bool {
	if len(domains) == 0 {
		return true
	}
	i := strings.LastIndexByte(email, '@')
	if i <= 0 {
		return false
	}
	domain, ok := canonical(email[i+1:])
	return ok && slices.Contains(domains, domain)
}
