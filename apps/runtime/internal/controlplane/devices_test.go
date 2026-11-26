// [INPUT]: 依赖真实 HTTP/HTTPS 控制面与设备/票据响应。
// [OUTPUT]: 验证目录保留上报版本并兼容旧行、票据身份、别名 UTF-8 预算、请求和写入回执；拒绝跳转与错误成功响应。
// [POS]: 控制端票据发放前的数据边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestRenameDeviceValidatesAliasAndAcknowledgement(t *testing.T) {
	machineID := uuid.NewString()
	var requests atomic.Int32
	mode := "valid"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != http.MethodPatch || r.URL.Path != "/api/v1/endpoints/"+machineID || r.Header.Get("Authorization") != "Bearer oauth" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("unexpected rename request: %s %s", r.Method, r.URL.Path)
		}
		var body map[string]string
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 1 || body["alias"] == "" {
			t.Error("unexpected rename body")
		}
		result := map[string]string{"machine_id": machineID, "alias": body["alias"], "display_name": body["alias"]}
		switch mode {
		case "redirect":
			http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
			return
		case "rejected":
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":{"code":"permission_denied"}}`))
			return
		case "wrong device":
			result["machine_id"] = uuid.NewString()
		case "old name":
			result["display_name"] = "old name"
		case "login page":
			_, _ = w.Write([]byte("<html>Sign in</html>"))
			return
		}
		_ = json.NewEncoder(w).Encode(result)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	for _, alias := range []string{"工作电脑", strings.Repeat("中", 42) + "ab", strings.Repeat("a", 128), strings.Repeat("😀", 32)} {
		if err := api.RenameDevice(t.Context(), machineID, alias); err != nil {
			t.Fatal(alias, err)
		}
	}
	before := requests.Load()
	for _, alias := range []string{"", " \t", strings.Repeat("中", 43), strings.Repeat("a", 129), "a\n", "a\x7f", "a\u0085", "a\xff"} {
		if err := api.RenameDevice(t.Context(), machineID, alias); !errors.Is(err, ErrDeviceAlias) {
			t.Fatalf("invalid alias %q accepted: %v", alias, err)
		}
	}
	if err := api.RenameDevice(t.Context(), "../other", "工作电脑"); !errors.Is(err, ErrDeviceDirectory) {
		t.Fatal("invalid target accepted", err)
	}
	if requests.Load() != before {
		t.Fatal("invalid input reached server")
	}
	for _, invalid := range []string{"redirect", "rejected", "wrong device", "old name", "login page"} {
		mode = invalid
		if err := api.RenameDevice(t.Context(), machineID, "新名字"); err == nil {
			t.Fatal("invalid response accepted", mode)
		}
	}
	if requests.Load() != before+5 {
		t.Fatal("rename followed a redirect or retried a rejected write")
	}
}

func TestDeviceDirectoryValidatesPaginationAndOwner(t *testing.T) {
	owner, serverID := uuid.NewString(), uuid.NewString()
	rows := make([]map[string]any, 101)
	for i := range rows {
		rows[i] = map[string]any{"machine_id": uuid.NewString(), "display_name": "device", "platform": "windows", "arch": "amd64", "deployment_mode": "desktop_managed", "execution_supported": true, "status": "online", "remote_access_state": "enabled", "protocols": map[string][]int{"acp": {1}, "runtime_api": {1}}}
	}
	rows[0]["runtime_version"] = "26.1125.10"
	rows[1]["runtime_version"] = nil
	rows[3]["runtime_version"] = 1
	mode := "valid"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer oauth" {
			t.Error("missing user authorization")
		}
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		if r.URL.Query().Get("capability") != "execute" || r.URL.Query().Get("page_size") != "100" || r.Header.Get("X-MAI-Runtime-API") != "1" {
			t.Error("unexpected directory query")
		}
		start := (page - 1) * 100
		end := min(start+100, len(rows))
		version := 1
		if mode == "changed" && page == 2 {
			version = 2
		}
		total := len(rows)
		if mode == "total changed" && page == 2 {
			total++
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": rows[start:end], "total": total, "page": page, "page_size": 100, "version": version})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.client = server.Client()
	defer api.Stop()
	metadata := &RuntimeMetadata{ServerID: serverID, Features: map[string]bool{"runtime_relay": true}}
	list, err := api.ListDevices(context.Background(), metadata, owner)
	if err != nil || len(list.Devices) != 101 || list.Devices[0].Target.UserID != owner || !list.Devices[0].Compatible {
		t.Fatal(list, err)
	}
	if list.Devices[0].RuntimeVersion != "26.1125.10" || list.Devices[1].RuntimeVersion != "" || list.Devices[2].RuntimeVersion != "" || list.Devices[3].RuntimeVersion != "" {
		t.Fatal("unexpected directory runtime versions")
	}
	for _, invalid := range []string{"changed", "total changed"} {
		mode = invalid
		if _, err := api.ListDevices(context.Background(), metadata, owner); !errors.Is(err, ErrDeviceDirectory) {
			t.Fatal(invalid, err)
		}
	}
	mode = "valid"
	rows[0]["owner_user_id"] = uuid.NewString()
	if _, err := api.ListDevices(context.Background(), metadata, owner); !errors.Is(err, ErrDeviceDirectory) {
		t.Fatal("other owner accepted", err)
	}
	delete(rows[0], "owner_user_id")
	rows[100]["machine_id"] = rows[0]["machine_id"]
	if _, err := api.ListDevices(context.Background(), metadata, owner); !errors.Is(err, ErrDeviceDirectory) {
		t.Fatal("duplicate identity accepted", err)
	}
}

func TestDeviceDirectoryFlatPageRequiresExplicitMetadata(t *testing.T) {
	var document map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(document)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	metadata := &RuntimeMetadata{ServerID: uuid.NewString(), Features: map[string]bool{"runtime_relay": true}}
	owner := uuid.NewString()
	valid := func() map[string]any {
		return map[string]any{"items": []any{}, "total": 0, "page": 1, "page_size": 100, "version": "snapshot-1"}
	}
	document = valid()
	list, err := api.ListDevices(context.Background(), metadata, owner)
	if err != nil || !list.Supported || list.ServerID != metadata.ServerID || list.Devices == nil || len(list.Devices) != 0 {
		t.Fatalf("empty directory rejected: %+v, %v", list, err)
	}
	for name, mutate := range map[string]func(map[string]any){
		"missing items":   func(d map[string]any) { delete(d, "items") },
		"null items":      func(d map[string]any) { d["items"] = nil },
		"missing total":   func(d map[string]any) { delete(d, "total") },
		"null total":      func(d map[string]any) { d["total"] = nil },
		"negative total":  func(d map[string]any) { d["total"] = -1 },
		"incomplete page": func(d map[string]any) { d["total"] = 1 },
		"wrong page":      func(d map[string]any) { d["page"] = 2 },
		"wrong page size": func(d map[string]any) { d["page_size"] = 20 },
		"missing version": func(d map[string]any) { delete(d, "version") },
		"null version":    func(d map[string]any) { d["version"] = nil },
	} {
		t.Run(name, func(t *testing.T) {
			document = valid()
			mutate(document)
			if _, err := api.ListDevices(context.Background(), metadata, owner); !errors.Is(err, ErrDeviceDirectory) {
				t.Fatal("incomplete directory accepted", err)
			}
		})
	}
}

func TestDeviceTicketRejectsRetargetingAndRedirects(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testDeviceTicket(t, scheme) })
	}
}

func testDeviceTicket(t *testing.T, scheme string) {
	machine, connection := uuid.NewString(), uuid.NewString()
	mode := "valid"
	var server *httptest.Server
	server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/endpoints/"+machine+"/connections" {
			t.Error("unexpected ticket endpoint")
		}
		if mode == "redirect" {
			http.Redirect(w, r, "/unexpected", 302)
			return
		}
		value := map[string]any{"connection_id": connection, "machine_id": machine, "http_base": server.URL + "/api/v1/endpoints/" + machine + "/proxy/", "ticket": strings.Repeat("t", 43), "ticket_version": 2, "expires_in": 900, "scopes": []string{"session:read", "session:control"}, "protocol": map[string]int{"acp": 1, "runtime_api": 1}}
		switch mode {
		case "host":
			value["http_base"] = scheme + "://elsewhere.test/api/v1/endpoints/" + machine + "/proxy/"
		case "scheme":
			otherScheme := "http"
			if scheme == "http" {
				otherScheme = "https"
			}
			value["http_base"] = strings.Replace(value["http_base"].(string), scheme, otherScheme, 1)
		case "machine":
			value["machine_id"] = uuid.NewString()
		case "connection":
			value["connection_id"] = uuid.NewString()
		case "privilege":
			value["scopes"] = []string{"session:read", "device:publish"}
		case "expired":
			value["expires_in"] = 0
		}
		_ = json.NewEncoder(w).Encode(value)
	}))
	if scheme == "https" {
		server.StartTLS()
	} else {
		server.Start()
	}
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.client = server.Client()
	defer api.Stop()
	value, err := api.ConnectDevice(context.Background(), machine, connection)
	if err != nil || value.ConnectionID != connection || value.HTTPBase != server.URL+"/api/v1/endpoints/"+machine+"/proxy/" || value.RemainingMS <= 0 || value.RemainingMS > 900000 {
		t.Fatal(value, err)
	}
	for _, invalid := range []string{"host", "scheme", "machine", "connection", "privilege", "expired"} {
		mode = invalid
		if _, err := api.ConnectDevice(context.Background(), machine, connection); !errors.Is(err, ErrDeviceTicket) {
			t.Fatal(invalid, err)
		}
	}
	mode = "redirect"
	if _, err := api.ConnectDevice(context.Background(), machine, connection); !IsStatus(err, 302) {
		t.Fatal("ticket request followed redirect", err)
	}
}
