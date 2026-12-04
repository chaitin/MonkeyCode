package clientdist

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/designcatalog"
)

const objects = "client-dist-objects/"
const expandedLimit int64 = 5 << 30
const metadataLimit = 16 << 20

var versionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
var digestPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

type Profile struct {
	ID          string `json:"id"`
	ProductName string `json:"product_name"`
	Logo        string `json:"logo_file"`
}
type File struct {
	Path string `json:"path"`
	Size *int64 `json:"size"`
	SHA  string `json:"sha256"`
}
type Distribution struct {
	Schema  int      `json:"schema_version"`
	Version string   `json:"version"`
	Targets []string `json:"targets"`
	Files   []File   `json:"files"`
	OEM     *Profile `json:"oem_profile,omitempty"`
}
type Manifest struct {
	Publisher string       `json:"publisher_id"`
	Release   string       `json:"release_id"`
	Sequence  int64        `json:"version"`
	SHA       string       `json:"manifest_sha256"`
	Generated time.Time    `json:"generated_at"`
	Dist      Distribution `json:"client_dist"`
}
type Package struct {
	Manifest Manifest
	entries  map[string]*zip.File
}

func readMetadata(f *zip.File) ([]byte, error) {
	if f == nil || f.UncompressedSize64 > metadataLimit {
		return nil, errors.New("缺少清单或清单过大")
	}
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(r, metadataLimit+1))
	if len(b) > metadataLimit {
		return nil, errors.New("清单过大")
	}
	return b, err
}

func safeName(name string) bool {
	return fs.ValidPath(name) && name != "." && !strings.ContainsAny(name, "\\:\x00\r\n")
}

func Parse(ctx context.Context, reader io.ReaderAt, size int64) (*Package, error) {
	z, err := zip.NewReader(reader, size)
	if err != nil {
		return nil, err
	}
	p := &Package{entries: map[string]*zip.File{}}
	// 隐式父目录也参与冲突检测，ZIP 不必显式列出目录。
	names := map[string]string{}
	dirs := map[string]bool{}
	explicit := map[string]bool{}
	var total uint64
	for _, f := range z.File {
		name := strings.TrimSuffix(f.Name, "/")
		dir := f.FileInfo().IsDir()
		if !safeName(name) || (!dir && !f.Mode().IsRegular()) || (dir && f.Mode().Type() != fs.ModeDir) || (dir && f.UncompressedSize64 != 0) || explicit[name] {
			return nil, fmt.Errorf("非法或重复的 ZIP 路径 %q", f.Name)
		}
		if !(name == "manifest.json" && !dir || name == strings.TrimSuffix(objects, "/") && dir || strings.HasPrefix(name, objects)) {
			return nil, fmt.Errorf("非法的包目录 %q", name)
		}
		explicit[name] = true
		for n, d := name, dir; n != "."; n, d = path.Dir(n), true {
			key := strings.ToLower(n)
			if prev, ok := names[key]; ok && (prev != n || dirs[key] != d) {
				return nil, fmt.Errorf("ZIP 路径冲突 %q", n)
			}
			names[key] = n
			dirs[key] = d
		}
		if f.UncompressedSize64 > uint64(expandedLimit)-total {
			return nil, errors.New("展开总量超过 5 GiB")
		}
		total += f.UncompressedSize64
		if !dir {
			p.entries[name] = f
		}
	}
	raw, err := readMetadata(p.entries["manifest.json"])
	if err != nil {
		return nil, err
	}
	delete(p.entries, "manifest.json")
	digest, err := designcatalog.ManifestDigest(raw)
	if err != nil {
		return nil, err
	}
	m := &p.Manifest
	if err = json.Unmarshal(raw, m); err != nil {
		return nil, err
	}
	d := m.Dist
	if strings.TrimSpace(m.Publisher) == "" || strings.TrimSpace(m.Release) == "" || m.Sequence <= 0 || m.Generated.IsZero() || m.SHA != digest || d.Schema != 1 || !versionPattern.MatchString(d.Version) || len(d.Targets) == 0 {
		return nil, errors.New("资源包清单字段或摘要无效")
	}
	if len(d.Files) != len(p.entries) {
		return nil, errors.New("清单文件集合不一致")
	}
	seen := map[string]bool{}
	var remaining = expandedLimit - int64(len(raw))
	for _, f := range d.Files {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entry := p.entries[f.Path]
		if entry == nil || seen[f.Path] || f.Size == nil || *f.Size < 0 || !digestPattern.MatchString(f.SHA) {
			return nil, fmt.Errorf("清单文件无效 %q", f.Path)
		}
		seen[f.Path] = true
		r, err := entry.Open()
		if err != nil {
			return nil, err
		}
		h := sha256.New()
		n, err := io.Copy(h, io.LimitReader(r, remaining+1))
		r.Close()
		if err != nil {
			return nil, err
		}
		remaining -= n
		if remaining < 0 || "sha256:"+hex.EncodeToString(h.Sum(nil)) != f.SHA {
			return nil, fmt.Errorf("文件校验失败 %q", f.Path)
		}
	}
	if o := d.OEM; o != nil && (strings.TrimSpace(o.ID) == "" || strings.TrimSpace(o.ProductName) == "" || !strings.HasPrefix(o.Logo, objects+".assets/") || !seen[o.Logo]) {
		return nil, errors.New("OEM 品牌声明无效")
	}
	targets := map[string]bool{}
	for _, t := range d.Targets {
		if targets[t] {
			return nil, fmt.Errorf("重复平台 %q", t)
		}
		targets[t] = true
		if err := p.required(t); err != nil {
			return nil, err
		}
	}
	return p, nil
}

type platform struct {
	dir, manifest string
	required      []string
}

func layout(t, version string) (platform, bool) {
	switch t {
	case "desktop/win/x64", "desktop/win7/x64":
		return platform{t, "latest.yml", []string{"*.exe"}}, true
	case "desktop/mac/arm64", "desktop/mac/x64":
		return platform{t, "latest-mac.yml", []string{"*.dmg", "*.zip"}}, true
	case "desktop/linux/x64":
		return platform{t, "latest-linux.yml", []string{"*.AppImage", "*.deb"}}, true
	case "desktop/linux/arm64":
		return platform{t, "latest-linux-arm64.yml", []string{"*.AppImage", "*.deb"}}, true
	case "runtime/linux/x64", "runtime/linux/arm64":
		return platform{"desktop/" + t, "latest.json", []string{"release.json", "LICENSES-" + version + ".txt", "<binary>"}}, true
	case "mobile/android":
		return platform{"mobile", "release-android.json", []string{"apk/*.apk"}}, true
	case "mobile/ios":
		return platform{"mobile", "release-ios.json", nil}, true
	case "mobile/harmonyos":
		return platform{"mobile", "release-harmonyos.json", nil}, true
	}
	return platform{}, false
}
func (p *Package) required(t string) error {
	l, ok := layout(t, p.Manifest.Dist.Version)
	if !ok {
		return fmt.Errorf("未知平台 %q", t)
	}
	base := objects + l.dir + "/"
	if p.entries[base+l.manifest] == nil {
		return fmt.Errorf("%s 缺少 %s", t, l.manifest)
	}
	for _, pattern := range l.required {
		found := false
		for key := range p.entries {
			name, ok := strings.CutPrefix(key, base)
			if !ok {
				continue
			}
			matches, _ := path.Match(pattern, name)
			if pattern == "<binary>" {
				matches = !strings.Contains(name, "/") && name != "latest.json" && name != "release.json" && !strings.HasPrefix(name, "LICENSES-")
			}
			if !matches {
				continue
			}
			if (pattern == "*.exe" || pattern == "*.dmg" || pattern == "*.zip") && p.entries[key+".blockmap"] == nil {
				continue
			}
			found = true
			break
		}
		if !found {
			return fmt.Errorf("%s 缺少 %s 或对应 blockmap", t, pattern)
		}
	}
	return nil
}
