/**
 * [INPUT]: 依赖能力注册表构造能力管理器。
 * [OUTPUT]: 验证可选能力缺失不影响建会话，必需能力缺失仍然拒绝。
 * [POS]: 能力缺失判定的回归；普通任务点名 design 只为生图，设计能力挂了不能拖垮普通会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
)

func TestBuiltinToolNamespacesKeepStableServiceKeys(t *testing.T) {
	for server, want := range map[string]string{
		"monkeyai-canvas":  "monkey_canvas",
		"monkeyai_browser": "monkey_browser",
		"monkeyai-media":   "monkey_media",
		"external":         "",
	} {
		if got := builtinToolNamespace(server); got != want {
			t.Fatalf("namespace for %s = %q, want %q", server, got, want)
		}
	}
}

func TestMissingSkipsOptionalCapability(t *testing.T) {
	// 空注册表：点名的能力都不在线
	caps := NewCapabilities(CapabilityDeps{Registry: capability.NewRegistry(), Log: func(string) {}})

	optional := CapabilityScope{Cwd: t.TempDir(), Capabilities: map[string]map[string]any{
		"design": {"profile": "media", "required": false},
	}}
	if missing := caps.Missing(optional); len(missing) != 0 {
		t.Fatalf("optional capability should not block session: %v", missing)
	}

	required := CapabilityScope{Cwd: t.TempDir(), Capabilities: map[string]map[string]any{
		"design": {"profile": "media"},
	}}
	if missing := caps.Missing(required); len(missing) != 1 || missing[0] != "design" {
		t.Fatalf("named capability must still block session: %v", missing)
	}

	// 显式 required:true 与不写等价
	explicit := CapabilityScope{Cwd: t.TempDir(), Capabilities: map[string]map[string]any{
		"design": {"profile": "media", "required": true},
	}}
	if missing := caps.Missing(explicit); len(missing) != 1 {
		t.Fatalf("required:true must block session: %v", missing)
	}
}

func TestCapabilityPayloadDropsRoutingField(t *testing.T) {
	payload := map[string]any{"profile": "media", "required": false}
	stripped := capabilityPayload(payload)
	if _, ok := stripped["required"]; ok {
		t.Fatalf("required must not reach the capability: %v", stripped)
	}
	if stripped["profile"] != "media" {
		t.Fatalf("profile must survive: %v", stripped)
	}
	if _, ok := payload["required"]; !ok {
		t.Fatal("input payload must not be mutated")
	}
}

func TestSkippedReportsOptionalCapabilities(t *testing.T) {
	caps := NewCapabilities(CapabilityDeps{Registry: capability.NewRegistry(), Log: func(string) {}})
	scope := CapabilityScope{Cwd: t.TempDir(), Capabilities: map[string]map[string]any{
		"design":  {"profile": "media", "required": false},
		"browser": {"profile": "default"},
	}}
	skipped := caps.Skipped(scope)
	if len(skipped) != 1 || skipped[0] != "design" {
		t.Fatalf("only the optional capability should be reported: %v", skipped)
	}
}
