package identity

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"time"
)

func (s *Service) emailDeliveryIP(r *http.Request) string {
	peer := requestPeer(r)
	if !peer.IsValid() {
		return "unknown"
	}
	values := r.Header.Values("X-Real-IP")
	if len(values) != 1 {
		return peer.String()
	}
	client, err := netip.ParseAddr(values[0])
	if err == nil && client.Zone() == "" && s.trustedIngress(r.Context(), peer) {
		return client.Unmap().String()
	}
	return peer.String()
}

func requestPeer(r *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, _ := netip.ParseAddr(host)
	return peer.Unmap()
}

func (s *Service) trustedIngress(ctx context.Context, peer netip.Addr) bool {
	if !peer.IsValid() || s.emailIngress == "" {
		return false
	}
	// Nginx 会覆盖这个头。按入口服务名核对直连方，避免容器重建后信任旧 IP。
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", s.emailIngress)
	if err == nil {
		for _, address := range addresses {
			if address.Unmap() == peer {
				return true
			}
		}
	}
	return false
}
