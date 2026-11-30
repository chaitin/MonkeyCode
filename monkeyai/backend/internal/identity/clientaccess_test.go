package identity

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/google/uuid"
	"net/http"
	"net/url"
	"testing"
)

func setClientLogin(t *testing.T, s *Service, user, id string, on bool) {
	t.Helper()
	_, err := s.db.Exec(t.Context(), `INSERT INTO settings(key,value,schema_version,updated_by_user_id) VALUES('authentication',jsonb_build_object('client_access_policy',jsonb_build_object($1::text,$2::bool)),1,$3) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, id, on, user)
	if err != nil {
		t.Fatal(err)
	}
}
func TestClientLoginPolicyExchangeAndRefresh(t *testing.T) {
	s, user, _, _ := deviceService(t)
	ctx := t.Context()
	old := grantToken(t, s, user.ID, "device:manage")
	r, v := grantRequest(t, s, "device:manage")
	approved := []string{"device:manage"}
	redirect, err := s.completeAuthorization(ctx, r.ID, user.ID, &approved)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(redirect)
	if err != nil {
		t.Fatal(err)
	}
	setClientLogin(t, s, user.ID, r.ClientID, false)
	_, err = s.ExchangeCode(ctx, r.ClientID, r.RedirectURI, u.Query().Get("code"), v)
	oauthCode(t, err, "unauthorized_client")
	_, err = s.Refresh(ctx, r.ClientID, old.RefreshToken)
	oauthCode(t, err, "unauthorized_client")
	tokenPrincipal(t, s, old.AccessToken, http.StatusNoContent)
	setClientLogin(t, s, user.ID, r.ClientID, true)
	if _, err = s.Refresh(ctx, r.ClientID, old.RefreshToken); err != nil {
		t.Fatal("被策略拒绝不能消费刷新凭据", err)
	}
	if _, err = s.ExchangeCode(ctx, r.ClientID, r.RedirectURI, u.Query().Get("code"), v); err != nil {
		t.Fatal("有效授权码不应被消费", err)
	}
}
func TestClientLoginPolicyMobilePairing(t *testing.T) {
	s, user, _, _ := deviceService(t)
	ctx := t.Context()
	desktop := grantToken(t, s, user.ID, "device:manage")
	pair := pairingCreate(t, s, desktop.AccessToken)
	joined, v := pairingJoinRequest(t, s, pair)
	pairingApprove(t, s, desktop.AccessToken, pair.ID, joined.UserCode, 200)
	setClientLogin(t, s, user.ID, "monkeyai-mobile", false)
	_, err := s.ExchangePairingCode(ctx, "monkeyai-mobile", joined.DeviceCode, v)
	oauthCode(t, err, "unauthorized_client")
	if _, err = s.Refresh(ctx, "monkeyai-desktop", desktop.RefreshToken); err != nil {
		t.Fatal(err)
	}
}
func TestClientLoginPolicyRuntimeOwnership(t *testing.T) {
	s, user, cookie, _ := deviceService(t)
	ctx := t.Context()
	d := deviceApplication(t, s)
	view := deviceView(t, s, d, cookie)
	deviceDecide(t, s, view, cookie, "approve", nil, false, view["csrf_token"].(string), 200)
	setClientLogin(t, s, user.ID, RuntimeClientID, false)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE oauth_device_requests SET next_poll_at=now()-interval '1 second' WHERE id=$1", view["request_id"])
	_, err := s.ExchangeDeviceCode(ctx, RuntimeClientID, d.DeviceCode)
	oauthCode(t, err, "unauthorized_client")
	code, _ := canonicalUserCode(d.UserCode)
	request, err := sqlc.New(s.db).DeviceRequestByCode(ctx, s.userCodeHash(code))
	if err != nil {
		t.Fatal(err)
	}
	s.WithRuntimeAccess(&runtimeGate{allowed: true})
	env, host := uuid.NewString(), uuid.NewString()
	exec("INSERT INTO hosts(id,user_id,name,status,architecture,version) VALUES($1,$2,'host','active','amd64','test')", host, user.ID)
	exec("INSERT INTO environments(id,user_id,host_id,name,generation,instance_id,desired,spec,cpu_millis,memory_bytes) VALUES($1,$2,$3,'test',1,$1,'running','{}',1,1)", env, user.ID, host)
	exec("INSERT INTO environment_runtimes(environment_id,machine_id,public_key,instance_id,generation) VALUES($1,$2,$3,$1,1)", env, request.MachineID, make([]byte, 32))
	_, err = s.ExchangeDeviceCode(ctx, RuntimeClientID, d.DeviceCode)
	oauthCode(t, err, "unauthorized_client")
	exec("UPDATE environment_runtimes SET public_key=$2 WHERE environment_id=$1", env, request.ExecutionPublicKey)
	token, err := s.ExchangeDeviceCode(ctx, RuntimeClientID, d.DeviceCode)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Refresh(ctx, RuntimeClientID, token.RefreshToken); err != nil {
		t.Fatal("平台托管的运行端应能续期", err)
	}
}
