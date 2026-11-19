// [INPUT]: 依赖环境变量解析、默认解析器替换与真实 DNS 服务。
// [OUTPUT]: 验证地址筛选、无配置时不改动、替换后确实向指定服务器发查询、恢复后回到原值。
// [POS]: netdns 的回归；兜底缺席时必须与之前完全一致。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package netdns

import (
	"context"
	"net"
	"testing"
)

func TestServersKeepsOnlyLiteralAddresses(t *testing.T) {
	for _, test := range []struct {
		name  string
		value string
		want  []string
	}{
		{name: "empty", value: "", want: nil},
		{name: "single", value: "10.1.254.1", want: []string{"10.1.254.1:53"}},
		{name: "multiple", value: "10.1.254.1, 8.8.4.4", want: []string{"10.1.254.1:53", "8.8.4.4:53"}},
		{name: "ipv6", value: "fd00::1", want: []string{"[fd00::1]:53"}},
		// 显式端口只给测试用：真实部署的 DNS 永远是 53。
		{name: "explicit port", value: "127.0.0.1:5353", want: []string{"127.0.0.1:5353"}},
		{name: "drops hostnames", value: "dns.example.com,10.1.254.1", want: []string{"10.1.254.1:53"}},
		{name: "drops blanks", value: " , 10.1.254.1 , ", want: []string{"10.1.254.1:53"}},
		{name: "drops port without ip", value: "dns.example.com:53", want: nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := Servers(test.value)
			if len(got) != len(test.want) {
				t.Fatalf("Servers(%q) = %v, want %v", test.value, got, test.want)
			}
			for index, value := range test.want {
				if got[index] != value {
					t.Fatalf("Servers(%q) = %v, want %v", test.value, got, test.want)
				}
			}
		})
	}
}

func TestInstallLeavesTheResolverAloneWithoutConfiguration(t *testing.T) {
	for _, value := range []string{"", "dns.example.com", " , "} {
		t.Setenv(Env, value)
		previous := net.DefaultResolver
		restore := Install()
		if net.DefaultResolver != previous {
			t.Fatalf("Env=%q 时不应替换默认解析器", value)
		}
		restore()
	}
}

// 起一个只回 NXDOMAIN 的假 DNS 服务器：只要能收到查询，就说明上游真的换过去了。
func TestInstallPointsTheResolverAtTheGivenServer(t *testing.T) {
	connection, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { connection.Close() })
	queries := make(chan string, 4)
	go func() {
		buffer := make([]byte, 512)
		for {
			length, from, err := connection.ReadFrom(buffer)
			if err != nil {
				return
			}
			queries <- from.String()
			response := append([]byte(nil), buffer[:length]...)
			response[2] |= 0x80 // QR：这是响应
			response[3] = 0x83  // RCODE：NXDOMAIN，具体的名字解析结果不重要
			_, _ = connection.WriteTo(response, from)
		}
	}()

	// 只连 127.0.0.1 生效：解析器会把查询发到这一个地址。
	t.Setenv(Env, connection.LocalAddr().String())
	previous := net.DefaultResolver
	restore := Install()
	if net.DefaultResolver == previous {
		t.Fatal("配置了 DNS 服务器时应替换默认解析器")
	}
	// NXDOMAIN 会以解析错误的形式回来，这不影响结论：假服务器收到了查询。
	_, _ = net.DefaultResolver.LookupHost(context.Background(), "monkeyai-dns-test.invalid")
	select {
	case <-queries:
	default:
		t.Fatal("替换后的解析器没有向指定的 DNS 服务器发查询")
	}
	restore()
	if net.DefaultResolver != previous {
		t.Fatal("恢复函数应把默认解析器还原")
	}
}
