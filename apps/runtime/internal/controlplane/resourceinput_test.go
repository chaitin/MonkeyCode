// [INPUT]: 使用个人规则与连接器的创建、更新参数调用 inputFor。
// [OUTPUT]: 验证空白规则正文被拒绝、有效正文按原文写入，以及 TLS 布尔值的缺省与类型校验。
// [POS]: 控制面资源字段白名单的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import "testing"

func TestRuleContentInput(t *testing.T) {
	for _, creating := range []bool{true, false} {
		for _, blank := range []string{"", " \t\r\n", "\u0085\u3000"} {
			if _, err := inputFor("rule", map[string]any{"name": "32", "content": blank}, creating); err == nil {
				t.Errorf("creating=%t: blank rule content %q accepted", creating, blank)
			}
		}
		const markdown = "    keep indentation\n\n- second line\n"
		body, err := inputFor("rule", map[string]any{"name": "32", "content": markdown}, creating)
		if err != nil || body["content"] != markdown {
			t.Errorf("creating=%t: content=%q, err=%v", creating, body["content"], err)
		}
	}
}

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
