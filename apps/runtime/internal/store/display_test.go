// [INPUT]: 依赖引擎报错原文到原因码的归一。
// [OUTPUT]: 验证网关把上游的请求被拒包成 5xx 时仍认成请求被拒，工具名被拒单独成码，上下文超长不受影响。
// [POS]: 用户反馈「模型服务暂时不可用，稍后重试」实为工具名超长的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import "testing"

func TestEngineErrorReasonSeesRejectedRequestsBehindGateway(t *testing.T) {
	reported := `API error 502 (Bad Gateway): {"error":{"message":"{\"error\":{\"message\":\"Invalid 'tools[38].name': string too long. Expected a string with maximum length 128, but got a string with length 130 instead. (request_id: 899ad593)\",\"type\":\"invalid_request_error\",\"param\":null,\"code\":\"invalid_request_error\"}}","type":"api_error"},"type":"error"}`
	cases := map[string]string{
		reported: "tool_name_rejected",
		`API error 400: {"error":{"message":"Invalid 'tools[0].function.name': string does not match pattern."}}`:                                              "tool_name_rejected",
		`API error 400: {"type":"error","error":{"type":"invalid_request_error","message":"tools.18.custom.name: String should have at most 128 characters"}}`: "tool_name_rejected",
		`API error 502 (Bad Gateway): {"error":{"type":"invalid_request_error","message":"Unsupported parameter"}}`:                                            "upstream_rejected",
		`API error 400: {"error":{"type":"invalid_request_error","code":"context_length_exceeded"}}`:                                                           "context_overflow",
		`API error 502 (Bad Gateway): upstream connect error`:                                                                                                  "upstream_unavailable",
		// OpenAI 的密钥错误与部分限流也带 invalid_request_error，仍按状态码归类
		`API error 401: {"error":{"message":"Incorrect API key provided","type":"invalid_request_error","code":"invalid_api_key"}}`: "upstream_unauthorized",
		`API error 429: {"error":{"message":"Rate limit reached","type":"invalid_request_error"}}`:                                  "upstream_rate_limited",
	}
	for message, want := range cases {
		if got := EngineErrorReason(message); got != want {
			t.Fatalf("%s: want %s, got %s", message, want, got)
		}
	}
}

func TestEngineErrorReasonKeepsPlainClientErrors(t *testing.T) {
	// 4xx 的原文本来就会显示给用户，不改写成笼统的「请求被拒」
	message := `API error 400: {"error":{"type":"invalid_request_error","message":"Unsupported parameter: temperature"}}`
	if got := EngineErrorReason(message); got != message {
		t.Fatalf("plain 400 must keep its text, got %s", got)
	}
}
