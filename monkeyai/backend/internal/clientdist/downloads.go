package clientdist

import (
	"encoding/json"
	"gopkg.in/yaml.v3"
	"net/url"
	"path"
	"strings"
)

// 相对路径以清单目录为基准，而不是下载域名根目录。
func downloadURL(base, ref string) string {
	u, err := url.Parse(ref)
	if err != nil || ref == "" || u.User != nil || u.Fragment != "" {
		return ""
	}
	if !u.IsAbs() {
		if !safeName(u.Path) || u.Host != "" || strings.HasPrefix(ref, "/") {
			return ""
		}
		b, e := url.Parse(base)
		if e != nil {
			return ""
		}
		u = b.ResolveReference(u)
	}
	if u.Scheme != "https" || u.Hostname() == "" {
		return ""
	}
	return u.String()
}
func (p *Package) Downloads(root string) map[string]string {
	out := map[string]string{}
	for _, t := range p.Manifest.Dist.Targets {
		l, _ := layout(t, p.Manifest.Dist.Version)
		b, err := readMetadata(p.entries[objects+l.dir+"/"+l.manifest])
		if err != nil {
			continue
		}
		base := root + l.dir + "/"
		switch {
		case strings.HasPrefix(t, "desktop/"):
			var m struct {
				Files []struct {
					URL string `yaml:"url"`
				} `yaml:"files"`
			}
			if yaml.Unmarshal(b, &m) != nil {
				continue
			}
			for _, f := range m.Files {
				link := downloadURL(base, f.URL)
				if link == "" {
					continue
				}
				u, _ := url.Parse(link)
				ext := strings.ToLower(path.Ext(u.Path))
				parts := strings.Split(t, "/")
				key := ""
				switch {
				case parts[1] == "win" && ext == ".exe":
					key = "windows"
				case parts[1] == "win7" && ext == ".exe":
					key = "windows7"
				case parts[1] == "mac" && ext == ".dmg":
					key = "macos_" + parts[2]
				case parts[1] == "linux" && ext == ".appimage":
					key = "linux_" + parts[2]
				case parts[1] == "linux" && ext == ".deb":
					key = "linux_" + parts[2] + "_deb"
				}
				if key != "" && out[key] == "" {
					out[key] = link
				}
			}
		case strings.HasPrefix(t, "mobile/"):
			var m struct {
				Versions map[string]struct {
					Android   struct{ Artifacts []struct{ Path, ABI string } }
					IOS       struct{ AppStoreURL, TestFlightURL, Channel string }
					HarmonyOS struct{ DownloadURL string }
				}
			}
			if json.Unmarshal(b, &m) != nil {
				continue
			}
			v := m.Versions[p.Manifest.Dist.Version]
			var key, ref string
			switch t {
			case "mobile/android":
				key = "android"
				for _, a := range v.Android.Artifacts {
					if len(v.Android.Artifacts) == 1 || a.ABI == "arm64-v8a" {
						ref = a.Path
						break
					}
				}
			case "mobile/ios":
				key = "ios"
				ref = v.IOS.AppStoreURL
				if ref == "" && v.IOS.Channel == "testflight" {
					ref = v.IOS.TestFlightURL
				}
			case "mobile/harmonyos":
				key = "harmony"
				ref = v.HarmonyOS.DownloadURL
			}
			if s := downloadURL(base, ref); s != "" {
				out[key] = s
			}
		}
	}
	return out
}
