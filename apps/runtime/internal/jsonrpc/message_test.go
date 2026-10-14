/**
 * [INPUT]: 依赖错误对象、原因码与包装错误。
 * [OUTPUT]: 验证自带原因码的错误转成界面认识的原因码，其余错误保留原文。
 * [POS]: JSON-RPC 错误边界回归；跨模块的原文不进界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package jsonrpc

import (
	"errors"
	"fmt"
	"testing"
)

type unresponsiveEngine struct{}

func (unresponsiveEngine) Error() string {
	return "engine did not answer session/generate_id within 30000ms"
}
func (unresponsiveEngine) WireReason() string { return "engine_no_response" }

func TestAsErrorReplacesWordingOnlyWhenTheErrorKnowsItsReason(t *testing.T) {
	plain := AsError(errors.New("Runtime is shutting down"))
	if plain.Code != CodeInternalError || plain.Message != "Runtime is shutting down" || plain.Data != nil {
		t.Fatalf("plain error became %#v", plain)
	}
	// 已经是协议错误的对象原样返回，不被原因码覆盖
	protocolError := InvalidParams("invalid_cwd")
	if AsError(protocolError) != protocolError {
		t.Fatal("a protocol error was rewritten")
	}
	// 包装过的原因码错误也要认出来：引擎超时会被包在创建链路的多层错误里
	reasoned := AsError(fmt.Errorf("session/new: %w", unresponsiveEngine{}))
	if reasoned.Code != CodeInternalError || reasoned.Message != "Internal error" {
		t.Fatalf("reasoned error became %#v", reasoned)
	}
	if reason, _ := reasoned.Data.(map[string]any)["reason"].(string); reason != "engine_no_response" {
		t.Fatalf("reasoned error lost its reason: %#v", reasoned.Data)
	}
}
