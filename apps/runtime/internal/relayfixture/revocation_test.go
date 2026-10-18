// [INPUT]: 依赖设备证明、撤销接口与登记版本。
// [OUTPUT]: 验证重复撤销幂等，迟到撤销不能关闭显式恢复后的连接。
// [POS]: 本机关闭与重新启用之间的服务端并发契约回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"net/http"
	"strconv"
	"testing"
	"time"
)

func TestConditionalRevokeCannotCloseRestoredRegistration(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	first := dial(t, cfg)
	waitOnline(t, f, cfg.Hello.MachineID)
	version := first.Ready().RegistrationVersion
	revoke := func() int {
		request, err := http.NewRequest("DELETE", f.http.URL+"/api/v1/endpoints/"+cfg.Hello.MachineID, nil)
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Authorization", "Bearer "+f.controller)
		request.Header.Set("If-Match", `"`+strconv.FormatUint(version, 10)+`"`)
		response, err := f.http.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		return response.StatusCode
	}
	if status := revoke(); status != 204 {
		t.Fatal(status)
	}
	if status := revoke(); status != 204 {
		t.Fatal("repeat revoke is not idempotent", status)
	}
	cfg.Hello.RestoreRevoked = true
	restored := dial(t, cfg)
	waitOnline(t, f, cfg.Hello.MachineID)
	if restored.Ready().RegistrationVersion <= version {
		t.Fatal("restore did not advance version")
	}
	if status := revoke(); status != 412 {
		t.Fatal("stale revoke was not rejected", status)
	}
	select {
	case <-restored.Streams.Done():
		t.Fatal("stale revoke closed restored tunnel")
	default:
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	stream, err := restored.Streams.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	stream.Close()
}
