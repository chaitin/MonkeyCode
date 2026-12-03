package clientdist

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProbeFailureIdentifiesTLSAndRange(t *testing.T) {
	sample := []byte("probe")
	up := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Header().Set("Content-Length", "5"); w.Write(sample) }))
	up.Config.ErrorLog = slog.NewLogLogger(slog.NewTextHandler(io.Discard, nil), slog.LevelError)
	up.StartTLS()
	defer up.Close()
	tr := up.Client().Transport.(*http.Transport).Clone()
	if tr.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("测试必须校验证书")
	}
	tr.Proxy = nil
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, up.Listener.Addr().String())
	}
	old := http.DefaultTransport
	http.DefaultTransport = tr
	defer func() { http.DefaultTransport = old; tr.CloseIdleConnections() }()
	for _, tc := range []struct {
		origin, code, phase, locale, want string
		status                            float64
	}{
		{"https://wrong.example.invalid", "client_storage_tls_name", "download_head", "zh-CN", "不匹配", 0},
		{"https://wrong.example.invalid", "client_storage_tls_name", "download_head", "en-US", "does not match", 0},
		{"https://192.0.2.17", "client_storage_range", "download_range", "zh-CN", "Range", 200},
		{"https://[fe80::1%25eth0]", "client_storage_range", "download_range", "zh-CN", "Range", 200},
		{up.URL, "client_storage_range", "download_range", "zh-CN", "Range", 200},
	} {
		t.Run(tc.code+tc.locale, func(t *testing.T) {
			var logs bytes.Buffer
			h := web.New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				logging.Bind(r.Context(), slog.String("phase", "lock_upload"))
				e := probe(r.Context(), tc.origin+"/private-fixture/never-log-this", sample, "")
				respond(w, r, nil, e)
			}))
			r := httptest.NewRequest("POST", "/test", nil)
			r.Header.Set("Accept-Language", tc.locale)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			var event map[string]any
			if err := json.Unmarshal(logs.Bytes(), &event); err != nil {
				t.Fatal(err)
			}
			trace, _ := event["trace_id"].(string)
			if w.Code != 400 || !strings.Contains(w.Body.String(), tc.want) || trace == "" || !strings.Contains(w.Body.String(), trace) || event["code"] != tc.code || event["phase"] != tc.phase || event["module"] != "clientdist" {
				t.Fatal(w.Body.String(), event)
			}
			if tc.status != 0 && event["upstream_status"] != tc.status {
				t.Fatal(event)
			}
			if strings.Contains(w.Body.String()+logs.String(), "private-fixture") || strings.Contains(w.Body.String()+logs.String(), "never-log-this") {
				t.Fatal("不应回显 URL 的路径或查询参数")
			}
		})
	}
}
