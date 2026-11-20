// [INPUT]: 使用个人连接器的创建与更新参数调用 inputFor。
// [OUTPUT]: 验证写入请求保留 TLS 布尔值、区分缺省并拒绝非法类型。
// [POS]: 控制面资源字段白名单的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import "testing"

func TestConnectorTLSInput(t *testing.T) {
	for _, creating := range []bool{true, false} {
		input := map[string]any{"name": "Private", "url": "https://mcp.invalid", "authorization_mode": "none"}
		body, err := inputFor("connector", input, creating)
		if err != nil {
			t.Fatal(err)
		}
		if _, present := body["skip_tls_verify"]; present {
			t.Fatal("absent TLS setting included in request")
		}
		for _, value := range []bool{true, false} {
			input["skip_tls_verify"] = value
			body, err := inputFor("connector", input, creating)
			if err != nil || body["skip_tls_verify"] != value {
				t.Errorf("creating=%t, TLS=%v: body=%v, err=%v", creating, value, body, err)
			}
		}
		for _, value := range []any{nil, "true"} {
			input["skip_tls_verify"] = value
			if _, err := inputFor("connector", input, creating); err == nil {
				t.Errorf("creating=%t: invalid TLS value %#v accepted", creating, value)
			}
		}
	}
}
