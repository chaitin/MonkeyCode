/**
 * [INPUT]: 依赖 JSON 原始消息和错误原因。
 * [OUTPUT]: 提供消息结构、协议错误码及错误构造函数。
 * [POS]: JSON-RPC 的共享协议边界；连接与应用路由共用同一错误格式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package jsonrpc 是 ACP 用的 JSON-RPC 2.0 核心：消息、错误、按方法分发、给对端发请求。
// 传输层（WebSocket、stdio）只负责一帧一条消息，这里不关心它是什么。
package jsonrpc

import (
	"encoding/json"
	"errors"
	"fmt"
)

// Message 是一条请求、通知或应答；id 保留原始 JSON，应答时原样回写。
type Message struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *Error          `json:"error,omitempty"`
}

// Error 是 JSON-RPC 错误对象；runtime 自己的拒绝原因放在 data.reason。
type Error struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *Error) Error() string { return fmt.Sprintf("jsonrpc %d: %s", e.Code, e.Message) }

const (
	CodeParseError     = -32700
	CodeInvalidRequest = -32600
	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternalError  = -32603
	// CodeResourceNotFound 与 ACP SDK 的 RequestError.resourceNotFound 一致
	CodeResourceNotFound = -32002
	// CodeAuthRequired 与 ACP SDK 的 RequestError.authRequired 一致
	CodeAuthRequired = -32000
)

func MethodNotFound(method string) *Error {
	return &Error{Code: CodeMethodNotFound, Message: "Method not found", Data: map[string]any{"method": method}}
}

// InvalidParams 以原因码拒绝；原因是契约的一部分（missing_<字段>、invalid_<字段>、model_unavailable…）。
func InvalidParams(reason string) *Error {
	return &Error{Code: CodeInvalidParams, Message: "Invalid params", Data: map[string]any{"reason": reason}}
}

// InvalidParamsData 带任意 data 的参数错误（原因之外还有补充字段时用）。
func InvalidParamsData(data map[string]any) *Error {
	return &Error{Code: CodeInvalidParams, Message: "Invalid params", Data: data}
}

// InvalidRequest 以原因码拒绝整个请求（如 capability_only、files_unavailable）。
func InvalidRequest(reason string) *Error {
	return &Error{Code: CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": reason}}
}

func Internal(message string) *Error {
	return &Error{Code: CodeInternalError, Message: message}
}

func ResourceNotFound(uri string) *Error {
	return &Error{Code: CodeResourceNotFound, Message: "Resource not found", Data: map[string]any{"uri": uri}}
}

// Reasoned 是自带界面原因码的错误。模块边界上的内部原文（引擎没回复、上游拒绝之类）不该
// 原样摆给用户看，由错误自己交出原因码，界面按 packages/protocol 的错误码翻译。
type Reasoned interface {
	error
	WireReason() string
}

// AsError 把 handler 返回的任意错误变成要回给对端的错误对象。
func AsError(err error) *Error {
	if rpc, ok := err.(*Error); ok {
		return rpc
	}
	var reasoned Reasoned
	if errors.As(err, &reasoned) {
		// 只给原因码：界面的 errorMessage 先认 data.details，再认 reason，带上原文反而会把原文显示出来
		return &Error{Code: CodeInternalError, Message: "Internal error", Data: map[string]any{"reason": reasoned.WireReason()}}
	}
	return Internal(err.Error())
}
