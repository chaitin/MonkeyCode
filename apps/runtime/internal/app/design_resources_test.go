// [INPUT]: 依赖设计资源桥接的路径白名单与 base 拼接。
// [OUTPUT]: 验证只代理 catalog JSON/ZIP、保留 base 前缀与查询参数，并区分签发或配置返回的 401 和 403。
// [POS]: 设计资源桥接的边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"net/http"
	"testing"
)

func TestDesignBridgeAllowsOnlyCatalogJSONAndZIP(t *testing.T) {
	allowed := []string{
		"/catalog/snapshot",
		"/catalog/templates",
		"/catalog/design-systems",
		"/catalog/styles",
		"/catalog/directions",
		"/catalog/taxonomy",
		"/catalog/templates/linear.app",
		"/catalog/design-systems/linear",
		"/catalog/styles/aurora",
		"/catalog/directions/bold",
		"/catalog/templates/linear.app/download",
		"/design-systems/linear/download",
	}
	for _, path := range allowed {
		if !isDesignBridgePath(path) {
			t.Errorf("expected %s to be allowed", path)
		}
	}
	rejected := []string{
		"/catalog/previews/linear.app/cover.png",
		"/catalog/style-assets/aurora/x.png",
		"/catalog/templates/linear.app/extra",
		"/config",
		"/token",
		"/openapi/v1/catalog/templates",
		"/catalog/unknown/x",
		"/design-systems/linear",
		"/catalog/snapshot/extra",
	}
	for _, path := range rejected {
		if isDesignBridgePath(path) {
			t.Errorf("expected %s to be rejected", path)
		}
	}
}

func TestDesignBridgeTargetKeepsBasePath(t *testing.T) {
	target, err := designBridgeTarget("https://demo.example.com/api/v1/design-resources", "/catalog/templates", "page=1&page_size=20")
	if err != nil {
		t.Fatal(err)
	}
	if want := "https://demo.example.com/api/v1/design-resources/catalog/templates?page=1&page_size=20"; target != want {
		t.Fatalf("got %s want %s", target, want)
	}
	trailing, err := designBridgeTarget("https://demo.example.com/api/v1/design-resources/", "/catalog/snapshot", "")
	if err != nil {
		t.Fatal(err)
	}
	if want := "https://demo.example.com/api/v1/design-resources/catalog/snapshot"; trailing != want {
		t.Fatalf("got %s want %s", trailing, want)
	}
	encoded, err := designBridgeTarget("https://demo.example.com/api/v1/design-resources", "/catalog/templates/linear%3Aapp", "snapshot=release%3A1")
	if err != nil {
		t.Fatal(err)
	}
	if want := "https://demo.example.com/api/v1/design-resources/catalog/templates/linear%3Aapp?snapshot=release%3A1"; encoded != want {
		t.Fatalf("got %s want %s", encoded, want)
	}
}

func TestDesignErrorCodesDoNotLeakUpstream(t *testing.T) {
	cases := map[int]string{400: "invalid_argument", 401: "unauthorized", 403: "forbidden", 404: "resource_not_found", 409: "resource_version_mismatch", 502: "unavailable"}
	for status, code := range cases {
		if got := designErrorCode(statusCode(status)); got != code {
			t.Errorf("status %d: got %s want %s", status, got, code)
		}
	}
}

func TestDesignRPCDistinguishesSignInAndPermission(t *testing.T) {
	for _, tc := range []struct {
		err    error
		reason string
	}{
		{controlplane.ErrDesignUnauthorized, "design_unauthorized"},
		{controlplane.ErrDesignForbidden, "design_forbidden"},
		{&controlplane.Error{Status: http.StatusForbidden}, "design_forbidden"},
		{&controlplane.Error{Status: http.StatusUnauthorized}, "design_unauthorized"},
	} {
		var rpc *jsonrpc.Error
		if !errors.As(designRPCError(tc.err), &rpc) || rpc.Data.(map[string]any)["reason"] != tc.reason {
			t.Errorf("expected %s, got %#v", tc.reason, rpc)
		}
	}
}
