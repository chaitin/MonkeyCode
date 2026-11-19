// [INPUT]: 依赖地址覆盖表的解析与拨号改写。
// [OUTPUT]: 验证格式容错、大小写归一、按主机名替换与失败时的回退。
// [POS]: hostaddr 的回归；坏数据不能影响正常连接，非目标主机必须原样透传。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package hostaddr

import (
	"context"
	"errors"
	"net"
	"testing"
)

func TestParse(t *testing.T) {
	for _, test := range []struct {
		name  string
		value string
		want  map[string][]string
	}{
		{name: "empty", value: "", want: map[string][]string{}},
		{name: "single", value: "ai.example.com=10.0.0.5", want: map[string][]string{"ai.example.com": {"10.0.0.5"}}},
		{name: "multiple addresses", value: "ai.example.com=10.0.0.5,10.0.0.6", want: map[string][]string{"ai.example.com": {"10.0.0.5", "10.0.0.6"}}},
		{name: "multiple hosts", value: "a.test=10.0.0.5;b.test=10.0.0.6", want: map[string][]string{"a.test": {"10.0.0.5"}, "b.test": {"10.0.0.6"}}},
		{name: "lowercases host", value: "AI.Example.COM=10.0.0.5", want: map[string][]string{"ai.example.com": {"10.0.0.5"}}},
		{name: "ipv6", value: "a.test=fd00::1", want: map[string][]string{"a.test": {"fd00::1"}}},
		// 域名或空值会让兜底退化成又一次解析，直接丢掉。
		{name: "drops hostnames", value: "a.test=other.test", want: map[string][]string{}},
		{name: "drops empty host", value: "=10.0.0.5", want: map[string][]string{}},
		{name: "drops malformed", value: "a.test", want: map[string][]string{}},
		{name: "keeps valid among invalid", value: "a.test=bad,10.0.0.5;;b.test=", want: map[string][]string{"a.test": {"10.0.0.5"}}},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := Parse(test.value)
			if len(got) != len(test.want) {
				t.Fatalf("Parse(%q) = %v, want %v", test.value, got, test.want)
			}
			for host, addresses := range test.want {
				if len(got[host]) != len(addresses) {
					t.Fatalf("Parse(%q)[%q] = %v, want %v", test.value, host, got[host], addresses)
				}
				for index, address := range addresses {
					if got[host][index] != address {
						t.Fatalf("Parse(%q)[%q] = %v, want %v", test.value, host, got[host], addresses)
					}
				}
			}
		})
	}
}

func TestLookupReadsTheEnvironment(t *testing.T) {
	t.Setenv(Env, "AI.example.com=10.0.0.5,10.0.0.6")
	if got := Lookup("ai.example.com"); len(got) != 2 || got[0] != "10.0.0.5" {
		t.Fatalf("Lookup = %v", got)
	}
	if got := Lookup("other.example.com"); len(got) != 0 {
		t.Fatalf("Lookup of an unlisted host = %v", got)
	}
}

func TestDialReplacesOnlyTheListedHost(t *testing.T) {
	var dialled []string
	previous := func(_ context.Context, _, address string) (net.Conn, error) {
		dialled = append(dialled, address)
		return nil, nil
	}
	dial := Dial(previous, "AI.example.com", []string{"10.0.0.5"})
	if _, err := dial(context.Background(), "tcp", "ai.example.com:8080"); err != nil {
		t.Fatal(err)
	}
	// 端口必须保留，主机名换成宿主解析出的地址。
	if len(dialled) != 1 || dialled[0] != "10.0.0.5:8080" {
		t.Fatalf("dialled %v", dialled)
	}
	dialled = nil
	// 别的主机原样透传，兜底不能影响第三方与 MCP 的解析。
	if _, err := dial(context.Background(), "tcp", "other.example.com:443"); err != nil {
		t.Fatal(err)
	}
	if len(dialled) != 1 || dialled[0] != "other.example.com:443" {
		t.Fatalf("dialled %v", dialled)
	}
}

func TestDialFallsBackToTheNextAddress(t *testing.T) {
	var dialled []string
	previous := func(_ context.Context, _, address string) (net.Conn, error) {
		dialled = append(dialled, address)
		if address == "10.0.0.5:443" {
			return nil, errors.New("connection refused")
		}
		return nil, nil
	}
	dial := Dial(previous, "ai.example.com", []string{"10.0.0.5", "10.0.0.6"})
	if _, err := dial(context.Background(), "tcp", "ai.example.com:443"); err != nil {
		t.Fatal(err)
	}
	if len(dialled) != 2 || dialled[1] != "10.0.0.6:443" {
		t.Fatalf("dialled %v", dialled)
	}
	// 全部失败时把最后一个错误交给调用方。
	previous = func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("unreachable") }
	if _, err := Dial(previous, "ai.example.com", []string{"10.0.0.5"})(context.Background(), "tcp", "ai.example.com:443"); err == nil {
		t.Fatal("expected the dial failure to surface")
	}
}

func TestDialStopsAfterCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	calls := 0
	previous := func(context.Context, string, string) (net.Conn, error) {
		calls++
		return nil, context.Canceled
	}
	if _, err := Dial(previous, "ai.example.com", []string{"10.0.0.5", "10.0.0.6"})(ctx, "tcp", "ai.example.com:443"); err == nil {
		t.Fatal("expected the cancellation to surface")
	}
	if calls != 1 {
		t.Fatalf("dialled %d times after cancellation", calls)
	}
}
