// [INPUT]: 假管道、可信交付请求与宿主能力协商。
// [OUTPUT]: 验证能力合并、参数身份分离及成功和失败回执。
// [POS]: stdio 适配回归；不连接模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"testing"
)

func TestPresentFilesCapabilityNegotiatesWithoutDroppingGoal(t *testing.T) {
	for _, supported := range []bool{false, true} {
		e, connection, requests, _ := fakeEngine(t)
		e.info.Capabilities = append(e.info.Capabilities, "sessionResources", "goalMode")
		if supported {
			e.info.Capabilities = append(e.info.Capabilities, "presentFiles")
		}
		done := make(chan error, 1)
		go func() {
			_, err := e.CreateSession(context.Background(), CreateSessionParams{GoalMode: true})
			done <- err
		}()
		request := readEngineRequest(t, requests)
		var params struct {
			Capabilities []string `json:"host_capabilities"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		want := []string{"goalMode"}
		if supported {
			want = []string{"presentFiles", "goalMode"}
		}
		if !reflect.DeepEqual(params.Capabilities, want) {
			t.Fatalf("能力被覆盖: %+v", params)
		}
		connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"session_id":"s"}}`, request.ID)))
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}
func TestPresentFilesDispatchKeepsTrustedIdentityOutsideArguments(t *testing.T) {
	e := &OhMyAgent{}
	var request *DeliveryRequest
	e.handlers.Delivery = append(e.handlers.Delivery, func(value *DeliveryRequest) { request = value })
	e.dispatch("delivery/request", json.RawMessage(`{"request_id":"request","session_id":"child","parent_session_id":"parent","tool_call_id":"call","arguments":{"items":[{"target":"/report.pdf"}]}}`))
	if request == nil || request.RequestID != "request" || request.SessionID != "child" || request.ParentSessionID != "parent" || request.ToolCallID != "call" || string(request.Input) != `{"items":[{"target":"/report.pdf"}]}` {
		t.Fatalf("身份或参数丢失: %+v", request)
	}
}
func TestPresentFilesRespondsWithRealResultOrError(t *testing.T) {
	for _, failed := range []bool{false, true} {
		e, connection, requests, _ := fakeEngine(t)
		var failure error
		if failed {
			failure = errors.New("写盘失败")
		}
		done := make(chan error, 1)
		go func() {
			done <- e.RespondDelivery(context.Background(), &DeliveryRequest{RequestID: "request", SessionID: "s"}, map[string]any{"items": []string{"report.pdf"}}, failure)
		}()
		request := readEngineRequest(t, requests)
		var params map[string]any
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		if request.Method != "delivery/respond" || params["request_id"] != "request" || params["session_id"] != "s" {
			t.Fatal(request)
		}
		if failed && (params["error"] != "写盘失败" || params["result"] != nil) || !failed && (params["result"] == nil || params["error"] != nil) {
			t.Fatal(params)
		}
		connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"status":"ok"}}`, request.ID)))
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}
