package clientdist

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/designcatalog"
	"testing"
	"time"
)

func example(t *testing.T, change func(*Manifest), extra ...string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	m := Manifest{Publisher: "p", Release: "r", Sequence: 74, Generated: time.Now().UTC(), Dist: Distribution{Version: "26.1127.2", Schema: 1, Targets: []string{"desktop/win7/x64", "mobile/android"}}}
	for n, s := range map[string]string{"desktop/win7/x64/latest.yml": "files:\n - url: demo.exe\n", "desktop/win7/x64/demo.exe": "not an executable", "desktop/win7/x64/demo.exe.blockmap": "x", "mobile/release-android.json": `{"versions":{"26.1127.2":{"android":{"artifacts":[{"path":"apk/a.apk"}]}}}}`, "mobile/apk/a.apk": "x"} {
		name := objects + n
		f, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		f.Write([]byte(s))
		size := int64(0)
		m.Dist.Files = append(m.Dist.Files, File{name, &size, designcatalog.Hash([]byte(s))})
	}
	if change != nil {
		change(&m)
	}
	raw, _ := json.Marshal(m)
	sha, err := designcatalog.ManifestDigest(raw)
	if err != nil {
		t.Fatal(err)
	}
	m.SHA = sha
	raw, _ = json.Marshal(m)
	f, _ := w.Create("manifest.json")
	f.Write(raw)
	for _, n := range extra {
		w.Create(n)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
func TestPackageAndDownloads(t *testing.T) {
	b := example(t, nil)
	p, e := Parse(t.Context(), bytes.NewReader(b), int64(len(b)))
	if e != nil {
		t.Fatal(e)
	}
	links := p.Downloads("https://example.test/prefix/r/")
	if len(links) != 2 || links["windows7"] != "https://example.test/prefix/r/desktop/win7/x64/demo.exe" || links["android"] != "https://example.test/prefix/r/mobile/apk/a.apk" {
		t.Fatal(links)
	}
}
func TestRejectInvalidPackages(t *testing.T) {
	for _, tt := range []struct {
		name   string
		mutate func(*Manifest)
		extra  string
	}{
		{"hash", func(m *Manifest) { m.Dist.Files[0].SHA = designcatalog.Hash(nil) }, ""},
		{"missing", func(m *Manifest) { m.Dist.Targets = append(m.Dist.Targets, "desktop/mac/x64") }, ""},
		{"logo", func(m *Manifest) { m.Dist.OEM = &Profile{"id", "p", m.Dist.Files[0].Path} }, ""},
		{"version", func(m *Manifest) { m.Dist.Version = "1.0" }, ""},
		{"absolute", nil, "/x"}, {"backslash", nil, objects + `a\b`}, {"traversal", nil, objects + "../x"}, {"case", nil, objects + "DESKTOP/"}, {"directory", nil, objects + "desktop/win7/x64/demo.exe/x"}, {"duplicate", nil, "manifest.json"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var extras []string
			if tt.extra != "" {
				extras = []string{tt.extra}
			}
			b := example(t, tt.mutate, extras...)
			if _, e := Parse(t.Context(), bytes.NewReader(b), int64(len(b))); e == nil {
				t.Fatal("应拒绝无效包")
			}
		})
	}
}
