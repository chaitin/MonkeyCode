// [INPUT]: 依赖当前日志信封、旧原生事件的毫秒时间与 JSON 原文。
// [OUTPUT]: 为历史重建、活动时间和标题查询统一解码两种事件；只转换内存视图，标记原生输入以恢复轮次边界。
// [POS]: store 的历史格式兼容边界；沿用现有投影器，不改写事件日志或实时写入格式。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"time"
)

// decodeEvent 兼容直接保存 event/stream 载荷的旧历史，允许同一日志继续追加新版信封。
func decodeEvent(raw []byte) (*Event, error) {
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil {
		return nil, err
	}
	if event.Version != 0 || event.Message != nil || event.At != "" || event.Direction != "" {
		return &event, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	// 新版信封即使缺字段或版本无效也不能降级成旧格式，以免掩盖损坏。
	for _, key := range []string{"version", "message", "at", "direction", "requestMethod", "queueMessageId"} {
		if _, present := fields[key]; present {
			return &event, nil
		}
	}
	var native struct {
		Type      string                     `json:"type"`
		SessionID string                     `json:"session_id"`
		Timestamp *int64                     `json:"timestamp"`
		Data      map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &native); err != nil {
		return nil, err
	}
	if native.Type == "" || !sessionID.MatchString(native.SessionID) || native.Timestamp == nil || *native.Timestamp < 0 || event.Seq <= 0 {
		return nil, errors.New("Invalid native session event")
	}
	event.Version = 1
	event.native = true
	event.At = formatISO(time.UnixMilli(*native.Timestamp))
	event.Direction = "in"
	method := "event/stream"
	params := json.RawMessage(raw)
	if native.Type == "turn_done" {
		// 旧日志没有单独的 turn/stopped；完成事件必须收尾，不能串到下一轮。
		method = "turn/stopped"
		var err error
		params, err = marshal(map[string]any{"session_id": native.SessionID, "stop_reason": "end_turn"})
		if err != nil {
			return nil, err
		}
	}
	message, err := marshal(struct {
		JSONRPC string          `json:"jsonrpc"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}{JSONRPC: "2.0", Method: method, Params: params})
	if err != nil {
		return nil, err
	}
	event.Message = message
	return &event, nil
}
