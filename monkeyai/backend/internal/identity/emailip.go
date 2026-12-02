package identity

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"time"
)

func (s *Service) emailDeliveryIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return "unknown"
	}
	peer = peer.Unmap()
	values := r.Header.Values("X-Real-IP")
	if len(values) != 1 || s.emailIngress == "" {
		return peer.String()
	}
	client, err := netip.ParseAddr(values[0])
	if err != nil || client.Zone() != "" {
		return peer.String()
	}
	// Nginx 会覆盖这个头。按入口服务名核对直连方，避免容器重建后信任旧 IP。
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", s.emailIngress)
	if err == nil {
		for _, address := range addresses {
			if address.Unmap() == peer {
				return client.Unmap().String()
			}
		}
	}
	return peer.String()
}
