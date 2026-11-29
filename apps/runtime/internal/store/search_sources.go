package store

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"net/url"
	"strings"
)

// SearchSource is a search hit, not a claim that the page was read or cited.
type SearchSource struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Favicon string `json:"favicon,omitempty"`
}

func validFavicon(value string) string {
	const prefix = "data:image/png;base64,"
	if len(value) > 2600 || !strings.HasPrefix(value, prefix) {
		return ""
	}
	raw, err := base64.StdEncoding.DecodeString(value[len(prefix):])
	if err != nil {
		return ""
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width > 32 || cfg.Height > 32 {
		return ""
	}
	return value
}

func sourceIconSite(value string) string {
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return ""
	}
	return strings.ToLower(u.Host)
}

// 正文阅读不新增搜索来源，只补齐该站点在本轮已有的搜索结果。
func openedSiteFavicon(tool *ToolCall) (string, string) {
	if tool.Output == nil || tool.Status != "completed" || (tool.IsError != nil && *tool.IsError) {
		return "", ""
	}
	switch tool.Name {
	case "browser_builtin_open", "mcp__monkey_browser__browser_builtin_open", "mcp__monkeyai_browser__browser_builtin_open":
	default:
		return "", ""
	}
	var result struct {
		Outcome string
		Data    struct {
			URL     string
			Favicon string
		}
	}
	if json.Unmarshal([]byte(*tool.Output), &result) != nil || result.Outcome != "succeeded" || result.Data.Favicon == "" {
		return "", ""
	}
	return sourceIconSite(result.Data.URL), validFavicon(result.Data.Favicon)
}

// SearchSourcePreview extracts only result titles and URLs before tool details are folded or truncated.
func SearchSourcePreview(tool *ToolCall) []SearchSource {
	if tool == nil || tool.Output == nil || tool.Status != "completed" || tool.IsError != nil && *tool.IsError {
		return nil
	}
	switch tool.Name {
	case "browser_research", "mcp__monkey_browser__browser_research", "mcp__monkeyai_browser__browser_research", "WebSearch":
	default:
		return nil
	}
	raw := json.RawMessage(strings.TrimSpace(*tool.Output))
	var hits []SearchSource
	if tool.Name == "WebSearch" {
		if json.Unmarshal(raw, &hits) != nil {
			var result struct {
				Results []SearchSource `json:"results"`
			}
			if json.Unmarshal(raw, &result) != nil {
				return nil
			}
			hits = result.Results
		}
	} else {
		if len(raw) > 0 && raw[0] == '{' {
			var envelope struct {
				Outcome string          `json:"outcome"`
				Data    json.RawMessage `json:"data"`
			}
			if json.Unmarshal(raw, &envelope) != nil || envelope.Outcome != "" && envelope.Outcome != "succeeded" {
				return nil
			}
			raw = envelope.Data
		}
		var groups []struct {
			Hits []SearchSource `json:"hits"`
		}
		if json.Unmarshal(raw, &groups) != nil {
			return nil
		}
		for _, group := range groups {
			hits = append(hits, group.Hits...)
		}
	}
	var sources []SearchSource
	seen := map[string]bool{}
	for _, hit := range hits {
		hit.URL = strings.TrimSpace(hit.URL)
		u, err := url.Parse(hit.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || seen[hit.URL] {
			continue
		}
		hit.Title = strings.TrimSpace(hit.Title)
		hit.Favicon = validFavicon(hit.Favicon)
		if hit.Title == "" {
			hit.Title = u.Hostname()
		}
		seen[hit.URL] = true
		sources = append(sources, hit)
	}
	return sources
}
