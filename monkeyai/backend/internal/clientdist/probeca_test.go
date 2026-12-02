package clientdist

import (
	"bytes"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestInstanceProbeCA(t *testing.T) {
	sample := []byte("probe")
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "probe", time.Time{}, bytes.NewReader(sample))
	}))
	defer srv.Close()
	file := filepath.Join(t.TempDir(), "test.crt")
	if e := os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}), 0600); e != nil {
		t.Fatal(e)
	}
	t.Setenv("MONKEYAI_S3_ENDPOINT", "http://rustfs:9000")
	t.Setenv("MONKEYAI_S3_ACCESS_KEY", "test")
	t.Setenv("MONKEYAI_S3_SECRET_KEY", "test")
	t.Setenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT", "")
	t.Setenv("MONKEYAI_INSTANCE_DOWNLOAD_CA", file)
	s, e := newStore(Destination{Kind: "instance"}, "", srv.URL)
	if e != nil {
		t.Fatal(e)
	}
	if e = probe(t.Context(), s.root+"probe", sample, s.probeCA); e != nil {
		t.Fatal(e)
	}
	t.Setenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT", "https://other.example/")
	s, e = newStore(Destination{Kind: "instance"}, "", srv.URL)
	if e != nil || s.probeCA != "" {
		t.Fatal("外部下载根不能使用实例专用信任")
	}
	s, e = newStore(Destination{Kind: "oss", Endpoint: "https://storage.example", Root: srv.URL + "/client-objects/", Region: "us-east-1", Bucket: "test", Access: "test"}, "test", srv.URL)
	if e != nil || s.probeCA != "" {
		t.Fatal("第三方 OSS 不能使用实例专用信任")
	}
	if e = probe(t.Context(), srv.URL+"/probe", sample, s.probeCA); e == nil {
		t.Fatal("未信任的证书不得通过 TLS 探测")
	}
}
