package identity

import (
	"net/http/httptest"
	"testing"
)

func TestEmailDeliveryIP(t *testing.T) {
	if got := NewService(nil, nil, "").emailIngress; got != "nginx" {
		t.Fatalf("默认入口 = %q，期望 nginx", got)
	}
	const proxy = "192.0.2.10"
	const peer = "192.0.2.10:443"
	const client = "198.51.100.9"
	for _, tc := range []struct {
		name, proxy, peer string
		header            []string
		want              string
	}{
		{"入口转发", proxy, peer, []string{client}, client},
		{"同一入口另一客户端", proxy, peer, []string{"2001:db8::4"}, "2001:db8::4"},
		{"入口服务名", "localhost", "127.0.0.1:8080", []string{client}, client},
		{"映射地址使用同一额度", proxy, "[::ffff:192.0.2.10]:443", []string{"::ffff:198.51.100.9"}, client},
		{"不同内网直连方", proxy, "172.18.0.3:443", []string{client}, "172.18.0.3"},
		{"入口无法解析", "invalid host", peer, []string{client}, proxy},
		{"没有真实地址", proxy, peer, nil, proxy},
		{"重复地址头", proxy, peer, []string{client, client}, proxy},
		{"无效地址", proxy, peer, []string{"not-an-ip"}, proxy},
		{"地址列表", proxy, peer, []string{"198.51.100.1, 198.51.100.2"}, proxy},
		{"带作用域地址", proxy, peer, []string{"fe80::1%zone"}, proxy},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &Service{emailIngress: tc.proxy}
			r := httptest.NewRequest("POST", "/email/code", nil)
			r.RemoteAddr = tc.peer
			r.Header.Set("X-Forwarded-For", "203.0.113.100")
			for _, value := range tc.header {
				r.Header.Add("X-Real-IP", value)
			}
			if got := s.emailDeliveryIP(r); got != tc.want {
				t.Fatalf("来源 IP = %q，期望 %q", got, tc.want)
			}
		})
	}
}
