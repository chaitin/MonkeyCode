# 移动端扫码配对实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让手机 App 通过扫描桌面端二维码换取自己的登录凭据，全程不打开 webview。

**Architecture:** 服务端新增一次性配对记录表和四个端点，桌面 runtime 以 capability-only ACP 方法代理调用，App 用二维码里的 secret 加入、轮询换 token。token 由服务端签发，PC 的凭据不出 runtime。

**Tech Stack:** Go + pgx + sqlc（服务端）、Go runtime + Electron + React（桌面）、React Native + TurboModule（App）。

**涉及两个仓库：**

- 桌面/App：`/data/dev/projects/ct/inno/monkeyai-mobile-integration`
- 服务端：`/data/dev/projects/ct/inno/mcai-monorepo/mcai-gh/monkeyai`（下文 `$BACKEND`）

设计文档：`docs/superpowers/specs/2026-11-03-mobile-pairing-design.md`

---

## 文件结构

### 服务端（`$BACKEND`）

| 文件 | 职责 |
|---|---|
| `migrations/000037_oauth_pairing.up.sql` / `.down.sql` | 配对记录表 |
| `internal/identity/pairing.sql` | 六条查询 |
| `internal/identity/pairing.go` | 四个 HTTP handler + 兑换逻辑 |
| `internal/identity/pairing_test.go` | 状态机与安全约束 |
| `internal/identity/oauth.go` | 路由、token 分支、元数据 |
| `internal/identity/profile.sql` / `profile.go` | 改密撤销配对 |
| `api/agent.yaml` / `api/README.md` | 契约 |

### 桌面（本仓）

| 文件 | 职责 |
|---|---|
| `apps/runtime/internal/controlplane/pairing.go` | 控制面客户端三方法 |
| `apps/runtime/internal/app/pairing.go` | 四个 capability-only ACP 方法 |
| `apps/desktop/src/main/pairing.ts` | 四个 IPC 通道 |
| `packages/host-bridge/src/pairing.ts` | 类型与接口 |
| `apps/desktop/src/preload/bridge.ts` | 转发 |
| `apps/web/src/pages/settings/sections/PairingSection.tsx` | 配对界面 |
| `apps/web/src/pages/settings/sections/pairing-qr.ts` | 二维码 SVG 生成 |

### App（`mobile/`）

| 文件 | 职责 |
|---|---|
| `mobile/src/lib/qr-payload.ts` | 二维码内容解析 |
| `mobile/src/api/pairing.ts` | join 与换 token |
| `mobile/src/pairing/store.ts` | 配对流程状态 |
| `mobile/src/screens/PairingScreen.tsx` | 配对界面 |
| `mobile/src/native/qr-scanner.ts` | TurboModule 声明 |
| `mobile/src/lib/deep-link.ts` | 深链分流 |

---

## Task 1: 配对表迁移

**Files:**
- Create: `$BACKEND/migrations/000037_oauth_pairing.up.sql`
- Create: `$BACKEND/migrations/000037_oauth_pairing.down.sql`
- Modify: `$BACKEND/schema/schema.sql`（由工具生成，不手改）
- Modify: `$BACKEND/sqlc.yaml:90-92`

- [ ] **Step 1: 写迁移**

`migrations/000037_oauth_pairing.up.sql`：

```sql
CREATE TABLE IF NOT EXISTS oauth_pairing_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_user_id uuid NOT NULL REFERENCES users(id),
    secret_hash text NOT NULL,
    device_code_hash text,
    user_code_hash text,
    code_challenge text,
    code_challenge_method text CHECK (code_challenge_method IN ('S256')),
    machine_id uuid,
    display_name text CHECK (display_name IS NULL OR octet_length(display_name) BETWEEN 1 AND 128),
    platform text CHECK (platform IS NULL OR platform IN ('android','ios','harmonyos')),
    os_version text CHECK (os_version IS NULL OR octet_length(os_version) BETWEEN 1 AND 64),
    arch text CHECK (arch IS NULL OR octet_length(arch) BETWEEN 1 AND 32),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','joined','approved','consumed','denied','expired')),
    failed_attempts int NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    interval_ms bigint NOT NULL DEFAULT 5000 CHECK (interval_ms >= 5000),
    next_poll_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (expires_at > created_at),
    CHECK (status NOT IN ('joined','approved','consumed')
        OR (device_code_hash IS NOT NULL AND user_code_hash IS NOT NULL
            AND code_challenge IS NOT NULL AND machine_id IS NOT NULL
            AND display_name IS NOT NULL AND platform IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS oauth_pairing_requests_expiry ON oauth_pairing_requests(expires_at);
CREATE INDEX IF NOT EXISTS oauth_pairing_requests_creator ON oauth_pairing_requests(creator_user_id, status);
```

`migrations/000037_oauth_pairing.down.sql`：

```sql
DROP TABLE IF EXISTS oauth_pairing_requests;
```

- [ ] **Step 2: 生成 schema 与 sqlc**

```bash
cd $BACKEND && make generate
```

预期：`schema/schema.sql` 出现 `CREATE TABLE oauth_pairing_requests`，`git status` 显示 schema 与 identity/sqlc 有变更。

- [ ] **Step 3: 验证迁移配对与幂等**

```bash
cd $BACKEND && go test ./migrations -run 'TestMigrations|TestPairs' -v
```

预期：PASS（`migrations_test.go` 检查 up/down 配对）。

- [ ] **Step 4: 提交**

```bash
cd $BACKEND && git add migrations/000037_* schema/schema.sql sqlc.yaml && git commit -m "feat(identity): 新增手机配对记录表"
```

---

## Task 2: 配对查询

**Files:**
- Create: `$BACKEND/internal/identity/pairing.sql`
- Modify: `$BACKEND/sqlc.yaml`（identity 的 queries 列表）

- [ ] **Step 1: 写查询**

`internal/identity/pairing.sql`：

```sql
-- name: CreatePairingRequest :one
INSERT INTO oauth_pairing_requests(creator_user_id, secret_hash, expires_at)
VALUES($1,$2,$3) RETURNING *;

-- name: PairingBySecret :one
SELECT * FROM oauth_pairing_requests WHERE secret_hash=$1;

-- name: LockPairing :one
SELECT * FROM oauth_pairing_requests WHERE id=$1 FOR UPDATE;

-- name: JoinPairing :execrows
UPDATE oauth_pairing_requests SET
    device_code_hash=$2, user_code_hash=$3, code_challenge=$4, code_challenge_method='S256',
    machine_id=$5, display_name=$6, platform=$7, os_version=$8, arch=$9,
    status='joined', expires_at=least(now()+interval '60 seconds', created_at+interval '180 seconds')
WHERE id=$1 AND status='pending' AND expires_at>now();

-- name: ApprovePairing :execrows
UPDATE oauth_pairing_requests SET status='approved'
WHERE id=$1 AND status='joined' AND expires_at>now();

-- name: FailPairingAttempt :execrows
UPDATE oauth_pairing_requests SET failed_attempts=failed_attempts+1,
    status=CASE WHEN failed_attempts+1>=5 THEN 'denied' ELSE status END
WHERE id=$1 AND status='joined';

-- name: ConsumePairing :execrows
UPDATE oauth_pairing_requests SET status='consumed'
WHERE id=$1 AND status='approved' AND expires_at>now();

-- name: SetPairingPoll :exec
UPDATE oauth_pairing_requests SET interval_ms=$2, next_poll_at=$3 WHERE id=$1;

-- name: ResolvePairing :exec
UPDATE oauth_pairing_requests SET status=$2 WHERE id=$1;

-- name: RevokeProfilePairings :exec
UPDATE oauth_pairing_requests SET status='denied'
WHERE creator_user_id=$1 AND status IN ('pending','joined','approved');

-- name: CleanupPairingRequests :exec
DELETE FROM oauth_pairing_requests WHERE expires_at < now() - interval '1 day';
```

- [ ] **Step 2: 注册查询文件并生成**

`sqlc.yaml` 的 identity 条目改为：

```yaml
  queries:
  - internal/identity/query.sql
  - internal/identity/device.sql
  - internal/identity/profile.sql
  - internal/identity/pairing.sql
```

```bash
cd $BACKEND && make generate
```

预期：生成 `internal/identity/sqlc/pairing.sql.go`，无报错。

- [ ] **Step 3: 编译**

```bash
cd $BACKEND && go build ./...
```

预期：成功（新函数尚未被调用，允许未使用）。

- [ ] **Step 4: 提交**

```bash
cd $BACKEND && git add sqlc.yaml internal/identity/pairing.sql internal/identity/sqlc && git commit -m "feat(identity): 配对记录查询"
```

---

## Task 3: 创建配对端点

**Files:**
- Create: `$BACKEND/internal/identity/pairing.go`
- Modify: `$BACKEND/internal/identity/oauth.go:19-26`
- Test: `$BACKEND/internal/identity/pairing_test.go`

- [ ] **Step 1: 写失败测试**

`internal/identity/pairing_test.go`：

```go
package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCreatePairingReturnsPayload(t *testing.T) {
	s, _, _ := pairingService(t)
	// 直接造一条 agent token，与 PC 现状一致。
	raw := pairingAgentToken(t, s, "device:manage")
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer "+raw)
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("状态=%d body=%s", response.Code, response.Body.String())
	}
	var out struct {
		ID      string `json:"pairing_id"`
		Secret  string `json:"secret"`
		Payload string `json:"qr_payload"`
		Expires int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !deviceUUID(out.ID) || len(out.Secret) < 40 || out.Expires != 60 {
		t.Fatalf("响应不合规: %+v", out)
	}
	want := "monkeyai-mobile://pair/scan?v=1&server=" + s.publicURL + "&id=" + out.ID + "&secret=" + out.Secret
	if out.Payload != want {
		t.Fatalf("qr_payload=%q want=%q", out.Payload, want)
	}
	if response.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("必须 no-store")
	}
}

func TestCreatePairingRequiresManageScope(t *testing.T) {
	s, _, _ := pairingService(t)
	raw := pairingAgentToken(t, s, "device:connect")
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer "+raw)
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("状态=%d want=403", response.Code)
	}
}
```

同文件加辅助函数：

```go
func pairingService(t *testing.T) (*Service, User, *http.Cookie) {
	t.Helper()
	s, user, cookie, _ := deviceService(t)
	if err := sqlc.New(s.db).CleanupPairingRequests(t.Context()); err != nil {
		t.Fatal(err)
	}
	return s, user, cookie
}

func pairingAgentToken(t *testing.T, s *Service, scopes string) string {
	t.Helper()
	user := grantUser(t, s)
	raw, err := randomToken(32)
	if err != nil {
		t.Fatal(err)
	}
	grant, err := sqlc.New(s.db).CreateGrant(t.Context(), sqlc.CreateGrantParams{
		UserID: user.ID, ClientID: "monkeyai-desktop",
		Scopes: strings.Fields(scopes), Audience: Audience,
		ExpiresAt: time.Now().Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sqlc.New(s.db).CreateToken(t.Context(), sqlc.CreateTokenParams{
		UserID: user.ID, ClientID: "monkeyai-desktop", GrantID: grant.ID,
		AccessTokenHash: tokenHash(raw), RefreshTokenHash: tokenHash(raw + "r"),
		AccessExpiresAt: time.Now().Add(time.Hour), RefreshExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	return raw
}
```

补齐 import：`"time"`、`"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"`。

- [ ] **Step 2: 运行测试确认失败**

```bash
cd $BACKEND && go test ./internal/identity -run TestCreatePairing -v
```

预期：FAIL，`undefined: pairingService` 或 404。

- [ ] **Step 3: 实现 handler**

`internal/identity/pairing.go`：

```go
// [INPUT]: 依赖身份服务、配对记录查询与 OAuth 协议错误。
// [OUTPUT]: 提供创建、加入、状态、批准四个 handler 与 pairing_code 兑换。
// [POS]: 手机配对的服务端边界；token 只在这里签发，PC 不参与转发。
// [PROTOCOL]: 契约见 api/agent.yaml 的 /oauth/pairing*。
package identity

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const (
	PairingGrantType = "urn:monkeyai:params:oauth:grant-type:pairing_code"
	PairingTTL       = 60 * time.Second
	PairingMaxTTL    = 180 * time.Second
	PairingMaxFailed = 5
)

var mobilePairingScopes = []string{
	"device:connect", "files:read", "files:write", "session:control", "session:read",
}

type PairingResponse struct {
	ID      string `json:"pairing_id"`
	Secret  string `json:"secret"`
	Payload string `json:"qr_payload"`
	Expires int64  `json:"expires_in"`
}

func (s *Service) pairingPayload(id, secret string) string {
	query := url.Values{"v": {"1"}, "server": {s.publicURL}, "id": {id}, "secret": {secret}}
	return "monkeyai-mobile://pair/scan?" + query.Encode()
}

func (s *Service) createPairing(w http.ResponseWriter, r *http.Request) {
	if !s.deviceEnabled() {
		writeError(r.Context(), w, 404, "pairing_unavailable", "配对当前不可用")
		return
	}
	user, ok := UserFromContext(r.Context())
	if !ok {
		writeError(r.Context(), w, 401, "invalid_token", "缺少账号")
		return
	}
	secret, err := randomToken(32)
	if err != nil {
		s.writeOAuthError(r.Context(), w, err)
		return
	}
	row, err := sqlc.New(s.db).CreatePairingRequest(r.Context(), sqlc.CreatePairingRequestParams{
		CreatorUserID: user.ID, SecretHash: tokenHash(secret), ExpiresAt: s.now().Add(PairingTTL),
	})
	if err != nil {
		s.writeOAuthError(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(r.Context(), w, 200, PairingResponse{
		ID: row.ID, Secret: secret, Payload: s.pairingPayload(row.ID, secret), Expires: 60,
	})
}
```

在 `oauth.go` 的 `OAuthRouter` 里挂载：

```go
	router.With(s.RequireAgent, RequireScope("device:manage")).Post("/pairing", s.createPairing)
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd $BACKEND && go test ./internal/identity -run TestCreatePairing -v
```

预期：两条都 PASS。

- [ ] **Step 5: 提交**

```bash
cd $BACKEND && git add internal/identity/pairing.go internal/identity/pairing_test.go internal/identity/oauth.go && git commit -m "feat(identity): 创建配对端点"
```

---

## Task 4: 加入配对端点

**Files:**
- Modify: `$BACKEND/internal/identity/pairing.go`
- Modify: `$BACKEND/internal/identity/oauth.go`
- Test: `$BACKEND/internal/identity/pairing_test.go`

- [ ] **Step 1: 写失败测试**

追加到 `pairing_test.go`：

```go
func TestJoinPairingIssuesCodes(t *testing.T) {
	s, _, _ := pairingService(t)
	created := pairingCreate(t, s)
	body := `{"secret":"` + created.Secret + `","code_challenge":"` + strings.Repeat("a", 43) + `",` +
		`"code_challenge_method":"S256","machine_id":"` + uuid.New().String() + `",` +
		`"display_name":"HUAWEI Mate 60","platform":"harmonyos","os_version":"6.0.0","arch":"arm64-v8a"}`
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/join", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("状态=%d body=%s", response.Code, response.Body.String())
	}
	var out struct {
		UserCode   string `json:"user_code"`
		DeviceCode string `json:"device_code"`
		Expires    int64  `json:"expires_in"`
		Interval   int64  `json:"interval"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.UserCode) != 9 || out.UserCode[4] != '-' || out.Expires != 60 || out.Interval != 5 || len(out.DeviceCode) < 40 {
		t.Fatalf("响应不合规: %+v", out)
	}
	// 第二次加入必须冲突
	second := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/join", strings.NewReader(body))
	second.Header.Set("Content-Type", "application/json")
	again := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(again, second)
	if again.Code != http.StatusConflict {
		t.Fatalf("重复加入状态=%d want=409", again.Code)
	}
}

func TestJoinPairingRejectsWrongSecret(t *testing.T) {
	s, _, _ := pairingService(t)
	created := pairingCreate(t, s)
	body := `{"secret":"` + strings.Repeat("b", 43) + `","code_challenge":"` + strings.Repeat("a", 43) + `",` +
		`"code_challenge_method":"S256","machine_id":"` + uuid.New().String() + `",` +
		`"display_name":"X","platform":"android","os_version":"14","arch":"arm64-v8a"}`
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/join", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("状态=%d want=404", response.Code)
	}
}
```

辅助：

```go
func pairingCreate(t *testing.T, s *Service) PairingResponse {
	t.Helper()
	raw := pairingAgentTokenAs(t, s, grantUser(t, s), "device:manage")
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer "+raw)
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("创建状态=%d", response.Code)
	}
	var out PairingResponse
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}
```

- [ ] **Step 2: 运行确认失败**

```bash
cd $BACKEND && go test ./internal/identity -run TestJoinPairing -v
```

预期：FAIL（undefined: pairingCreate / 404）。

- [ ] **Step 3: 实现加入**

追加到 `pairing.go`：

```go
type pairingJoin struct {
	Secret        string `json:"secret"`
	Challenge     string `json:"code_challenge"`
	ChallengeType string `json:"code_challenge_method"`
	MachineID     string `json:"machine_id"`
	DisplayName   string `json:"display_name"`
	Platform      string `json:"platform"`
	OSVersion     string `json:"os_version"`
	Arch          string `json:"arch"`
}

func (s *Service) joinPairing(w http.ResponseWriter, r *http.Request) {
	if !s.deviceEnabled() {
		writeError(r.Context(), w, 404, "pairing_not_found", "配对不存在或已失效")
		return
	}
	var in pairingJoin
	// deviceText 与 deviceUUID 直接复用 device.go，口径与设备授权一致。
	if readDeviceJSON(w, r, &in) != nil || in.ChallengeType != "S256" || !validChallenge(in.Challenge) ||
		!deviceUUID(in.MachineID) || !deviceText(in.DisplayName, 128) || !deviceText(in.OSVersion, 64) ||
		!deviceText(in.Arch, 32) || !slices.Contains([]string{"android", "ios", "harmonyos"}, in.Platform) {
		writeError(r.Context(), w, 400, "invalid_request", "配对信息无效")
		return
	}
	request, err := sqlc.New(s.db).PairingBySecret(r.Context(), tokenHash(in.Secret))
	if errors.Is(err, pgx.ErrNoRows) || err == nil && request.ID != chi.URLParam(r, "pairingID") {
		writeError(r.Context(), w, 404, "pairing_not_found", "配对不存在或已失效")
		return
	}
	if err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "配对暂不可用")
		return
	}
	deviceCode, err := randomToken(32)
	if err != nil {
		s.writeOAuthError(r.Context(), w, err)
		return
	}
	userCode, err := randomUserCode()
	if err != nil {
		s.writeOAuthError(r.Context(), w, err)
		return
	}
	changed, err := sqlc.New(s.db).JoinPairing(r.Context(), sqlc.JoinPairingParams{
		ID: request.ID, DeviceCodeHash: new(tokenHash(deviceCode)), UserCodeHash: new(s.userCodeHash(userCode)),
		CodeChallenge: new(in.Challenge), MachineID: new(uuid.MustParse(in.MachineID)),
		DisplayName: new(in.DisplayName), Platform: new(in.Platform),
		OSVersion: new(in.OSVersion), Arch: new(in.Arch),
	})
	if err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "配对暂不可用")
		return
	}
	if changed != 1 {
		writeError(r.Context(), w, 409, "pairing_already_joined", "这次配对已经开始")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(r.Context(), w, 200, map[string]any{
		"user_code": userCode[:4] + "-" + userCode[4:], "device_code": deviceCode,
		"expires_in": 60, "interval": 5,
	})
}
```

补 import：`"slices"`、`"uuid"`、`"github.com/google/uuid"`（按 `device.go` 的既有写法，本项目直接 import `"uuid"`；若 go 工具报找不到，改用 `github.com/google/uuid`）。

路由：

```go
	router.Post("/pairing/{pairingID}/join", s.joinPairing)
```

- [ ] **Step 4: 运行测试**

```bash
cd $BACKEND && go test ./internal/identity -run TestJoinPairing -v
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
cd $BACKEND && git add -A internal/identity && git commit -m "feat(identity): 手机加入配对"
```

---

## Task 5: 配对状态与批准

**Files:**
- Modify: `$BACKEND/internal/identity/pairing.go`
- Modify: `$BACKEND/internal/identity/oauth.go`
- Test: `$BACKEND/internal/identity/pairing_test.go`

- [ ] **Step 1: 写失败测试**

```go
func TestApprovePairingRequiresCorrectCode(t *testing.T) {
	s, _, _ := pairingService(t)
	created := pairingCreate(t, s)
	joined := pairingJoin(t, s, created)
	raw := pairingAgentTokenAs(t, s, ownerOfPairing(t, s, created.ID), "device:manage")

	wrong := `{"user_code":"AAAA-AAAA"}`
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/approve", strings.NewReader(wrong))
	request.Header.Set("Authorization", "Bearer "+raw)
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("错码状态=%d want=400", response.Code)
	}

	right := `{"user_code":"` + joined.UserCode + `"}`
	request = httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/approve", strings.NewReader(right))
	request.Header.Set("Authorization", "Bearer "+raw)
	response = httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("对码状态=%d body=%s", response.Code, response.Body.String())
	}
}

func TestApprovePairingFiveFailuresDeny(t *testing.T) {
	s, _, _ := pairingService(t)
	created := pairingCreate(t, s)
	pairingJoin(t, s, created)
	raw := pairingAgentTokenAs(t, s, ownerOfPairing(t, s, created.ID), "device:manage")
	for i := 0; i < 5; i++ {
		request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/approve", strings.NewReader(`{"user_code":"AAAA-AAAA"}`))
		request.Header.Set("Authorization", "Bearer "+raw)
		s.OAuthRouter().ServeHTTP(httptest.NewRecorder(), request)
	}
	row, err := sqlc.New(s.db).LockPairing(t.Context(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if row.Status != "denied" {
		t.Fatalf("状态=%s want=denied", row.Status)
	}
}

func TestStatusHidesSecrets(t *testing.T) {
	s, _, _ := pairingService(t)
	created := pairingCreate(t, s)
	pairingJoin(t, s, created)
	raw := pairingAgentTokenAs(t, s, ownerOfPairing(t, s, created.ID), "device:manage")
	request := httptest.NewRequest(http.MethodGet, "/oauth/pairing/"+created.ID, nil)
	request.Header.Set("Authorization", "Bearer "+raw)
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("状态=%d", response.Code)
	}
	if strings.Contains(response.Body.String(), "device_code") || strings.Contains(response.Body.String(), "user_code") {
		t.Fatalf("响应泄露凭据: %s", response.Body.String())
	}
}
```

辅助：

```go
func pairingJoin(t *testing.T, s *Service, created PairingResponse) struct {
	UserCode   string `json:"user_code"`
	DeviceCode string `json:"device_code"`
} {
	t.Helper()
	body := `{"secret":"` + created.Secret + `","code_challenge":"` + strings.Repeat("a", 43) + `",` +
		`"code_challenge_method":"S256","machine_id":"` + uuid.New().String() + `",` +
		`"display_name":"Pixel","platform":"android","os_version":"14","arch":"arm64-v8a"}`
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/join", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("加入状态=%d body=%s", response.Code, response.Body.String())
	}
	var out struct {
		UserCode   string `json:"user_code"`
		DeviceCode string `json:"device_code"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func ownerOfPairing(t *testing.T, s *Service, id string) User {
	t.Helper()
	row, err := sqlc.New(s.db).LockPairing(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return User{ID: row.CreatorUserID}
}

func pairingAgentTokenAs(t *testing.T, s *Service, user User, scopes string) string {
	t.Helper()
	raw, err := randomToken(32)
	if err != nil {
		t.Fatal(err)
	}
	grant, err := sqlc.New(s.db).CreateGrant(t.Context(), sqlc.CreateGrantParams{
		UserID: user.ID, ClientID: "monkeyai-desktop",
		Scopes: strings.Fields(scopes), Audience: Audience, ExpiresAt: time.Now().Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sqlc.New(s.db).CreateToken(t.Context(), sqlc.CreateTokenParams{
		UserID: user.ID, ClientID: "monkeyai-desktop", GrantID: grant.ID,
		AccessTokenHash: tokenHash(raw), RefreshTokenHash: tokenHash(raw + "r"),
		AccessExpiresAt: time.Now().Add(time.Hour), RefreshExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	return raw
}
```

- [ ] **Step 2: 确认失败**

```bash
cd $BACKEND && go test ./internal/identity -run 'TestApprove|TestStatus' -v
```

预期：FAIL（undefined: pairingJoin）。

- [ ] **Step 3: 实现状态与批准**

追加到 `pairing.go`：

```go
func (s *Service) pairingStatus(w http.ResponseWriter, r *http.Request) {
	user, _ := UserFromContext(r.Context())
	row, err := sqlc.New(s.db).LockPairing(r.Context(), chi.URLParam(r, "pairingID"))
	if errors.Is(err, pgx.ErrNoRows) || err == nil && row.CreatorUserID != user.ID {
		writeError(r.Context(), w, 404, "pairing_not_found", "配对不存在")
		return
	}
	if err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "配对暂不可用")
		return
	}
	out := map[string]any{"pairing_id": row.ID, "status": row.Status, "expires_at": row.ExpiresAt}
	if row.Status != "pending" && row.DisplayName != nil {
		out["device"] = map[string]string{
			"display_name": *row.DisplayName, "platform": *row.Platform, "os_version": *row.OsVersion,
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(r.Context(), w, 200, out)
}

func (s *Service) approvePairing(w http.ResponseWriter, r *http.Request) {
	var in struct {
		UserCode string `json:"user_code"`
	}
	if readDeviceJSON(w, r, &in) != nil {
		writeError(r.Context(), w, 400, "invalid_request", "请输入配对码")
		return
	}
	code, ok := canonicalUserCode(in.UserCode)
	if !ok {
		writeError(r.Context(), w, 400, "invalid_user_code", "配对码格式不正确")
		return
	}
	user, _ := UserFromContext(r.Context())
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "配对暂不可用")
		return
	}
	defer func() {
		if err := tx.Rollback(context.WithoutCancel(r.Context())); err != nil && !errors.Is(err, pgx.ErrTxClosed) {
			slog.Error("回滚事务失败", "module", "identity", "operation", "approvePairing", "error", err)
		}
	}()
	q := sqlc.New(tx)
	row, err := q.LockPairing(r.Context(), chi.URLParam(r, "pairingID"))
	if errors.Is(err, pgx.ErrNoRows) || err == nil && row.CreatorUserID != user.ID {
		writeError(r.Context(), w, 404, "pairing_not_found", "配对不存在")
		return
	}
	if err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "配对暂不可用")
		return
	}
	if !s.now().Before(row.ExpiresAt) {
		_ = q.ResolvePairing(r.Context(), sqlc.ResolvePairingParams{ID: row.ID, Status: "expired"})
		_ = tx.Commit(r.Context())
		writeError(r.Context(), w, 409, "pairing_expired", "配对已过期")
		return
	}
	if row.Status != "joined" {
		writeError(r.Context(), w, 409, "pairing_resolved", "配对已处理")
		return
	}
	if row.UserCodeHash == nil || subtle.ConstantTimeCompare([]byte(*row.UserCodeHash), []byte(s.userCodeHash(code))) != 1 {
		_, _ = q.FailPairingAttempt(r.Context(), row.ID)
		_ = tx.Commit(r.Context())
		writeError(r.Context(), w, 400, "invalid_user_code", "配对码不正确")
		return
	}
	changed, err := q.ApprovePairing(r.Context(), row.ID)
	if err != nil || changed != 1 {
		writeError(r.Context(), w, 409, "pairing_resolved", "配对已处理")
		return
	}
	if err := audit.Write(r.Context(), tx, audit.Event{
		ActorID: user.ID, Action: "pairing.approved", Category: "security",
		TargetType: "user", TargetID: user.ID,
		Params: map[string]any{"pairing_id": row.ID, "platform": *row.Platform, "display_name": *row.DisplayName},
	}); err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "无法保存批准")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(r.Context(), w, 503, "authorization_state_unavailable", "无法保存批准")
		return
	}
	writeJSON(r.Context(), w, 200, map[string]string{"status": "approved"})
}
```

补 import：`"crypto/subtle"`、`"log/slog"`、`"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"`。

路由：

```go
	router.With(s.RequireAgent).Get("/pairing/{pairingID}", s.pairingStatus)
	router.With(s.RequireAgent, RequireScope("device:manage")).Post("/pairing/{pairingID}/approve", s.approvePairing)
```

- [ ] **Step 4: 运行测试**

```bash
cd $BACKEND && go test ./internal/identity -run 'TestApprove|TestStatus' -v
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
cd $BACKEND && git add -A internal/identity && git commit -m "feat(identity): 配对状态与批准"
```

---

## Task 6: 兑换 token

**Files:**
- Modify: `$BACKEND/internal/identity/pairing.go`
- Modify: `$BACKEND/internal/identity/oauth.go:71-78,133-147`
- Test: `$BACKEND/internal/identity/pairing_test.go`

- [ ] **Step 1: 写失败测试**

```go
func TestExchangePairingCodeIssuesToken(t *testing.T) {
	s, _, _ := pairingService(t)
	verifier := strings.Repeat("v", 43)
	challenge := base64.RawURLEncoding.EncodeToString(func() []byte {
		sum := sha256.Sum256([]byte(verifier))
		return sum[:]
	}())
	created, joined := pairingCreateWithChallenge(t, s, challenge)
	raw := pairingAgentTokenAs(t, s, ownerOfPairing(t, s, created.ID), "device:manage")
	pairingApprove(t, s, created.ID, joined.UserCode, raw)

	token, err := s.ExchangePairingCode(t.Context(), "monkeyai-mobile", joined.DeviceCode, verifier)
	if err != nil {
		t.Fatal(err)
	}
	if token.AccessToken == "" || token.RefreshToken == "" || token.GrantID == "" {
		t.Fatalf("token 不完整: %+v", token)
	}
	if token.Scope != "device:connect files:read files:write session:control session:read" {
		t.Fatalf("scope=%q", token.Scope)
	}
	// 第二次兑换必须失败
	if _, err := s.ExchangePairingCode(t.Context(), "monkeyai-mobile", joined.DeviceCode, verifier); err == nil {
		t.Fatal("重复兑换应当失败")
	}
}

func TestExchangePairingCodeRejectsWrongVerifier(t *testing.T) {
	s, _, _ := pairingService(t)
	challenge := base64.RawURLEncoding.EncodeToString(func() []byte { sum := sha256.Sum256([]byte(strings.Repeat("v", 43))); return sum[:] }())
	created, joined := pairingCreateWithChallenge(t, s, challenge)
	raw := pairingAgentTokenAs(t, s, ownerOfPairing(t, s, created.ID), "device:manage")
	pairingApprove(t, s, created.ID, joined.UserCode, raw)
	if _, err := s.ExchangePairingCode(t.Context(), "monkeyai-mobile", joined.DeviceCode, strings.Repeat("x", 43)); err == nil {
		t.Fatal("PKCE 不符必须失败")
	}
	if _, err := s.ExchangePairingCode(t.Context(), "monkeyai-desktop", joined.DeviceCode, strings.Repeat("v", 43)); err == nil {
		t.Fatal("非移动端 client 必须失败")
	}
}
```

辅助：

```go
func pairingCreateWithChallenge(t *testing.T, s *Service, challenge string) (PairingResponse, struct {
	UserCode   string `json:"user_code"`
	DeviceCode string `json:"device_code"`
}) {
	t.Helper()
	created := pairingCreate(t, s)
	body := `{"secret":"` + created.Secret + `","code_challenge":"` + challenge + `",` +
		`"code_challenge_method":"S256","machine_id":"` + uuid.New().String() + `",` +
		`"display_name":"Pixel","platform":"android","os_version":"14","arch":"arm64-v8a"}`
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+created.ID+"/join", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	var out struct {
		UserCode   string `json:"user_code"`
		DeviceCode string `json:"device_code"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return created, out
}

func pairingApprove(t *testing.T, s *Service, id, code, raw string) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/oauth/pairing/"+id+"/approve", strings.NewReader(`{"user_code":"`+code+`"}`))
	request.Header.Set("Authorization", "Bearer "+raw)
	response := httptest.NewRecorder()
	s.OAuthRouter().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("批准状态=%d body=%s", response.Code, response.Body.String())
	}
}
```

- [ ] **Step 2: 确认失败**

```bash
cd $BACKEND && go test ./internal/identity -run TestExchangePairing -v
```

预期：FAIL（undefined: ExchangePairingCode）。

- [ ] **Step 3: 实现兑换**

追加到 `pairing.go`：

```go
func (s *Service) ExchangePairingCode(ctx context.Context, clientID, deviceCode, verifier string) (Token, error) {
	if !s.deviceEnabled() || clientID != "monkeyai-mobile" {
		return Token{}, oauthError("invalid_client", "配对客户端无效")
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Token{}, err
	}
	defer func() {
		if err := tx.Rollback(context.WithoutCancel(ctx)); err != nil && !errors.Is(err, pgx.ErrTxClosed) {
			slog.Error("回滚事务失败", "module", "identity", "operation", "ExchangePairingCode", "error", err)
		}
	}()
	q := sqlc.New(tx)
	row, err := q.PairingByDeviceCode(ctx, tokenHash(deviceCode))
	if errors.Is(err, pgx.ErrNoRows) {
		return Token{}, oauthError("invalid_grant", "配对凭据无效")
	}
	if err != nil {
		return Token{}, err
	}
	now := s.now()
	if !now.Before(row.ExpiresAt) || row.Status == "expired" {
		_ = q.ResolvePairing(ctx, sqlc.ResolvePairingParams{ID: row.ID, Status: "expired"})
		_ = tx.Commit(ctx)
		return Token{}, oauthError("expired_token", "配对已过期")
	}
	switch row.Status {
	case "pending", "joined":
		return Token{}, oauthError("authorization_pending", "等待电脑确认")
	case "denied":
		return Token{}, oauthError("access_denied", "配对已被拒绝")
	case "consumed":
		return Token{}, oauthError("invalid_grant", "配对凭据已使用")
	}
	if now.Before(row.NextPollAt) {
		interval := row.IntervalMs + 5000
		_ = q.SetPairingPoll(ctx, sqlc.SetPairingPollParams{ID: row.ID, IntervalMs: interval, NextPollAt: now.Add(time.Duration(interval) * time.Millisecond)})
		_ = tx.Commit(ctx)
		return Token{}, oauthError("slow_down", "轮询过快")
	}
	digest := sha256.Sum256([]byte(verifier))
	if row.CodeChallenge == nil || subtle.ConstantTimeCompare(
		[]byte(base64.RawURLEncoding.EncodeToString(digest[:])), []byte(*row.CodeChallenge)) != 1 {
		return Token{}, oauthError("invalid_grant", "PKCE 校验失败")
	}
	// 与改密互斥：先锁 users 行，再消费配对。
	if _, err := q.LockProfileCredentials(ctx, row.CreatorUserID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Token{}, oauthError("invalid_grant", "账号不可用")
		}
		return Token{}, err
	}
	access, err := randomToken(32)
	if err != nil {
		return Token{}, err
	}
	refresh, err := randomToken(48)
	if err != nil {
		return Token{}, err
	}
	changed, err := q.ConsumePairing(ctx, row.ID)
	if err != nil || changed != 1 {
		return Token{}, oauthError("invalid_grant", "配对凭据已使用")
	}
	grant, err := q.CreateGrant(ctx, sqlc.CreateGrantParams{
		UserID: row.CreatorUserID, ClientID: "monkeyai-mobile",
		Scopes: mobilePairingScopes, Audience: Audience, ExpiresAt: now.Add(s.refreshTTL),
	})
	if err != nil {
		return Token{}, err
	}
	token := Token{
		AccessToken: access, RefreshToken: refresh, TokenType: "Bearer",
		ExpiresIn: int64(s.accessTTL.Seconds()), ExpiresAt: now.Add(s.accessTTL),
		GrantID: grant.ID, Scope: strings.Join(grant.Scopes, " "),
	}
	if _, err := q.CreateToken(ctx, sqlc.CreateTokenParams{
		UserID: row.CreatorUserID, ClientID: "monkeyai-mobile", GrantID: grant.ID,
		AccessTokenHash: tokenHash(access), RefreshTokenHash: tokenHash(refresh),
		AccessExpiresAt: token.ExpiresAt, RefreshExpiresAt: grant.ExpiresAt,
	}); err != nil {
		return Token{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Token{}, err
	}
	return token, nil
}
```

`pairing.sql` 追加：

```sql
-- name: PairingByDeviceCode :one
SELECT * FROM oauth_pairing_requests WHERE device_code_hash=$1;
```

`oauth.go` 的 token 分支加：

```go
	case PairingGrantType:
		token, err = s.ExchangePairingCode(r.Context(), r.PostForm.Get("client_id"), r.PostForm.Get("device_code"), r.PostForm.Get("code_verifier"))
```

`OAuthMetadata` 的 `grant_types_supported` 加入 `PairingGrantType`（仅当 `s.deviceEnabled()`）。

- [ ] **Step 4: 运行**

```bash
cd $BACKEND && make generate && go test ./internal/identity -run TestExchangePairing -v
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
cd $BACKEND && git add -A internal/identity && git commit -m "feat(identity): 配对码兑换 token"
```

---

## Task 7: 改密撤销与契约

**Files:**
- Modify: `$BACKEND/internal/identity/profile.go:138`
- Modify: `$BACKEND/api/agent.yaml`
- Modify: `$BACKEND/api/README.md`
- Test: `$BACKEND/internal/identity/pairing_test.go`

- [ ] **Step 1: 写失败测试**

```go
func TestPasswordChangeDeniesPendingPairing(t *testing.T) {
	s, user, _ := pairingService(t)
	created := pairingCreate(t, s)
	pairingJoin(t, s, created)
	// 直接调用撤销查询，等价于改密事务里的那一步。
	if err := sqlc.New(s.db).RevokeProfilePairings(t.Context(), user.ID); err != nil {
		t.Fatal(err)
	}
	row, err := sqlc.New(s.db).LockPairing(t.Context(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if row.Status != "denied" {
		t.Fatalf("状态=%s want=denied", row.Status)
	}
}
```

- [ ] **Step 2: 确认失败**

```bash
cd $BACKEND && go test ./internal/identity -run TestPasswordChangeDenies -v
```

预期：PASS（查询已在 Task 2 建好）。若 PASS，说明测试只是回归保护，继续。

- [ ] **Step 3: 接进改密事务**

`internal/identity/profile.go` 在 `RevokeProfileDeviceApprovals` 之后加：

```go
	if err = q.RevokeProfilePairings(ctx, user.ID); err != nil {
		profileFailure(ctx, w, err)
		return
	}
	reviewed, err := q.HasProfilePairings(ctx, user.ID)
	if err != nil {
		profileFailure(ctx, w, err)
		return
	}
	if reviewed {
		writeError(ctx, w, 409, "authorization_changed", "配对正在变化，请重新提交密码修改")
		return
	}
```

`profile.sql` 追加：

```sql
-- name: HasProfilePairings :one
SELECT EXISTS(SELECT 1 FROM oauth_pairing_requests WHERE creator_user_id=$1 AND status='approved')::boolean;
```

- [ ] **Step 4: 写契约**

`api/agent.yaml` 在 `/oauth/token` 前插入四个端点，逐个声明请求体、成功与错误响应。最小可接受形态：

```yaml
  /oauth/pairing:
    post:
      summary: 创建手机配对
      description: 需要 device:manage。二维码 60 秒可扫；secret 只返回一次，服务端只存摘要。
      security:
        - AgentBearer: []
      responses:
        '200':
          description: 不缓存的配对凭据
          content:
            application/json:
              schema:
                type: object
                required: [pairing_id, secret, qr_payload, expires_in]
                properties:
                  pairing_id: {type: string, format: uuid}
                  secret: {type: string}
                  qr_payload: {type: string, description: 'monkeyai-mobile://pair/scan?...'}
                  expires_in: {type: integer, const: 60}
        '403': {description: OAuth permission_denied}
        '404': {description: 远程中转未启用}
  /oauth/pairing/{pairing_id}/join:
    post:
      summary: 手机加入配对
      description: 匿名；secret 只接受一次。成功后返回 device_code 与 4-4 分组的 user_code，并把 expires_at 延到 now+60s（硬上限 created_at+180s）。
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              additionalProperties: false
              required: [secret, code_challenge, code_challenge_method, machine_id, display_name, platform, os_version, arch]
              properties:
                secret: {type: string}
                code_challenge: {type: string}
                code_challenge_method: {type: string, const: S256}
                machine_id: {type: string, format: uuid}
                display_name: {type: string, maxLength: 128}
                platform: {type: string, enum: [android, ios, harmonyos]}
                os_version: {type: string, maxLength: 64}
                arch: {type: string, maxLength: 32}
      responses:
        '200': {description: user_code、device_code、expires_in、interval}
        '400': {description: OAuth invalid_request}
        '404': {description: 配对不存在或 secret 不符}
        '409': {description: pairing_already_joined}
  /oauth/pairing/{pairing_id}:
    get:
      summary: 查询配对状态
      description: 仅创建者可查；不返回 secret、device_code、user_code。
      security:
        - AgentBearer: []
      parameters:
        - {name: pairing_id, in: path, required: true, schema: {type: string, format: uuid}}
      responses:
        '200': {description: status、expires_at、可选 device}
        '404': {description: 配对不存在}
  /oauth/pairing/{pairing_id}/approve:
    post:
      summary: 提交配对码
      description: 仅创建者可批准；错 5 次整条配对作废。
      security:
        - AgentBearer: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              additionalProperties: false
              required: [user_code]
              properties:
                user_code: {type: string}
      responses:
        '200': {description: approved}
        '400': {description: invalid_user_code}
        '404': {description: 配对不存在}
        '409': {description: pairing_expired 或 pairing_resolved}
```

`/oauth/token` 的 `grant_type` enum 加 `'urn:monkeyai:params:oauth:grant-type:pairing_code'`，`client_id` enum 已是三个客户端，无需改。

`api/README.md` 加一节：

```markdown
## 手机扫码配对

手机首次登录可用扫码配对替代浏览器授权：桌面端 `POST /oauth/pairing` 生成 60 秒有效的二维码，手机扫描后 `POST /oauth/pairing/{id}/join` 换取 8 位配对码，用户在桌面端输入后 `POST /oauth/pairing/{id}/approve` 批准，手机再以 `grant_type=urn:monkeyai:params:oauth:grant-type:pairing_code` 兑换 token。

四条安全约束：二维码 secret 只存摘要、只返回一次；PKCE S256 在 join 时绑定；配对码错 5 次整条作废；改密时同事务把未兑换的配对置为 `denied`。配对是一次性的，不形成长期设备绑定。
```

- [ ] **Step 5: 全量检查并提交**

```bash
cd $BACKEND && make generate && make check
```

预期：PASS。

```bash
cd $BACKEND && git add -A && git commit -m "feat(identity): 改密撤销配对并补齐契约"
```

---

## Task 8: runtime 控制面客户端

**Files:**
- Create: `apps/runtime/internal/controlplane/pairing.go`
- Test: `apps/runtime/internal/controlplane/pairing_test.go`

- [ ] **Step 1: 写失败测试**

`apps/runtime/internal/controlplane/pairing_test.go`：

```go
package controlplane

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCreatePairingRejectsBadPayload(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"not-a-uuid","secret":"s","qr_payload":"x","expires_in":60}`))
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	if _, err := api.CreatePairing(context.Background()); err == nil {
		t.Fatal("非法 pairing_id 必须拒绝")
	}
}

func TestCreatePairingAcceptsValidPayload(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"pairing_id":"00000000-0000-4000-8000-000000000001","secret":"` +
			"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + `","qr_payload":"monkeyai-mobile://pair/scan?v=1","expires_in":60}`))
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	result, err := api.CreatePairing(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if result.ExpiresIn != 60 {
		t.Fatalf("expires_in=%d", result.ExpiresIn)
	}
}
```

`controlplane.New` 的签名见 `api.go:155`；测试文件与 `devices_test.go` 同属 `package controlplane`，直接写 `New`。构造方式照抄 `devices_test.go:52-54`。

- [ ] **Step 2: 确认失败**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && go -C apps/runtime test ./internal/controlplane -run TestCreatePairing -v
```

预期：FAIL（undefined: CreatePairing）。

- [ ] **Step 3: 实现三方法**

`apps/runtime/internal/controlplane/pairing.go`：

```go
// [INPUT]: 依赖控制面 HTTP 客户端、服务端地址归一与 uuid 校验。
// [OUTPUT]: 提供创建、查询、批准三个配对调用，并强校验响应形状。
// [POS]: 配对的控制面客户端；secret 与 user_code 只在本机内存流转。
// [PROTOCOL]: 契约见服务端 api/agent.yaml 的 /oauth/pairing*。
package controlplane

import (
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

type Pairing struct {
	ID        string `json:"pairing_id"`
	Secret    string `json:"secret"`
	Payload   string `json:"qr_payload"`
	ExpiresIn int64  `json:"expires_in"`
}

type PairingStatus struct {
	Status    string `json:"status"`
	ExpiresAt string `json:"expires_at"`
	Device    *struct {
		DisplayName string `json:"display_name"`
		Platform    string `json:"platform"`
		OSVersion   string `json:"os_version"`
	} `json:"device,omitempty"`
}

func (a *API) CreatePairing(ctx context.Context) (Pairing, error) {
	body := []byte("{}")
	response, err := a.Fetch(ctx, "/oauth/pairing", RequestOptions{Method: http.MethodPost, Body: body, NoRedirect: true})
	if err != nil {
		return Pairing{}, err
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 16<<10))
	var out Pairing
	if json.Unmarshal(data, &out) != nil || !tunnel.ValidUUID(out.ID) || len(out.Secret) < 40 || out.ExpiresIn != 60 {
		return Pairing{}, ErrDeviceDirectory
	}
	return out, nil
}

func (a *API) PairingStatus(ctx context.Context, id string) (PairingStatus, error) {
	if !tunnel.ValidUUID(id) {
		return PairingStatus{}, ErrDeviceDirectory
	}
	response, err := a.Fetch(ctx, "/oauth/pairing/"+id, RequestOptions{Method: http.MethodGet, NoRedirect: true})
	if err != nil {
		return PairingStatus{}, err
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 16<<10))
	var out PairingStatus
	if json.Unmarshal(data, &out) != nil || out.Status == "" {
		return PairingStatus{}, ErrDeviceDirectory
	}
	return out, nil
}

func (a *API) ApprovePairing(ctx context.Context, id, userCode string) error {
	if !tunnel.ValidUUID(id) || len(userCode) != 9 || userCode[4] != '-' {
		return ErrDeviceDirectory
	}
	body, _ := json.Marshal(map[string]string{"user_code": userCode})
	response, err := a.Fetch(ctx, "/oauth/pairing/"+id+"/approve", RequestOptions{Method: http.MethodPost, Body: body, NoRedirect: true})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 4<<10))
	var out struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(data, &out) != nil || out.Status != "approved" {
		return ErrDeviceDirectory
	}
	return nil
}
```

- [ ] **Step 4: 运行**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && go -C apps/runtime test ./internal/controlplane -run TestCreatePairing -v
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/runtime/internal/controlplane/pairing*.go && git commit -m "feat(runtime): 配对控制面客户端"
```

---

## Task 9: runtime ACP 方法

**Files:**
- Create: `apps/runtime/internal/app/pairing.go`
- Modify: `apps/runtime/internal/app/app.go`（调用 `registerPairing`）
- Modify: `apps/runtime/internal/app/methods_table.go`
- Test: `apps/runtime/internal/app/pairing_test.go`

- [ ] **Step 1: 写失败测试**

```go
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestPairingRequiresCapability(t *testing.T) {
	pairingID := uuid.NewString()
	var requests int
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != http.MethodPost || r.URL.Path != "/oauth/pairing" || r.Header.Get("Authorization") != "Bearer oauth" {
			t.Errorf("unexpected pairing request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"pairing_id": pairingID,
			"secret":     "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			"qr_payload": "monkeyai-mobile://pair/scan?v=1",
			"expires_in": 60,
		})
	}))
	defer backend.Close()
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{router: jsonrpc.NewRouter(), api: api, clients: session.NewRegistry(nil)}
	a.registerPairing()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	if reply := wire.call(t, "_monkeyai/pairing/create", map[string]any{}); reply.Error == nil {
		t.Fatal("普通连接不能发起配对")
	}
	if requests != 0 {
		t.Fatal("未授权请求到达了控制面")
	}
	a.clients.SetCapability(conn, true)
	if reply := wire.call(t, "_monkeyai/pairing/create", map[string]any{}); reply.Error != nil {
		t.Fatalf("创建配对失败: %#v", reply.Error)
	}
}
```

构造方式与 `devices_test.go:52-60` 一致：`newRemoteTestTransport()`、`a.Connect(...)`、`a.clients.SetCapability(...)` 都是既有测试工具。

- [ ] **Step 2: 确认失败**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && go -C apps/runtime test ./internal/app -run TestPairingMethods -v
```

预期：FAIL（undefined）。

- [ ] **Step 3: 实现四个方法**

`apps/runtime/internal/app/pairing.go`：

```go
// [INPUT]: 依赖本机能力连接与控制面配对客户端。
// [OUTPUT]: 注册配对创建、状态、批准、取消四个 capability-only 方法。
// [POS]: 宿主到配对服务的边界；只有本机页面能发起配对。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (a *App) registerPairing() {
	a.withParams("_monkeyai/pairing/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		return a.api.CreatePairing(ctx)
	})
	a.withParams("_monkeyai/pairing/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		return a.api.PairingStatus(ctx, p["pairingId"].(string))
	})
	a.withParams("_monkeyai/pairing/approve", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		if err := a.api.ApprovePairing(ctx, p["pairingId"].(string), p["userCode"].(string)); err != nil {
			return nil, deviceAPIError(err)
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/pairing/cancel", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		return map[string]any{}, nil
	})
}
```

`methods_table.go` 加四条登记（与既有 `"_monkeyai/devices/list": {},` 同格式）。

`app.go` 在 `registerDeviceService()` 旁调用 `a.registerPairing()`。

- [ ] **Step 4: 运行**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && go -C apps/runtime test ./internal/app -run TestPairing -v
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/runtime/internal/app && git commit -m "feat(runtime): 注册配对 ACP 方法"
```

---

## Task 10: 主进程 IPC 与宿主桥

**Files:**
- Create: `apps/desktop/src/main/pairing.ts`
- Create: `packages/host-bridge/src/pairing.ts`
- Modify: `packages/host-bridge/src/index.ts`
- Modify: `apps/desktop/src/preload/bridge.ts`
- Modify: `apps/desktop/src/main/device-access.ts`（`setupDeviceAccess` 旁初始化）
- Test: `apps/desktop/test/pairing.test.ts`

- [ ] **Step 1: 写失败测试**

`apps/desktop/test/pairing.test.ts`：

```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validatePairingArgs } from '../src/main/pairing.ts'

test('拒绝非法 pairingId', () => {
  assert.throws(() => validatePairingArgs(['not-a-uuid']), /invalidRequest/)
})

test('接受规范 uuid 与配对码', () => {
  const [id, code] = validatePairingArgs(['00000000-0000-4000-8000-000000000001', 'ABCD-EFGH'])
  assert.equal(id, '00000000-0000-4000-8000-000000000001')
  assert.equal(code, 'ABCD-EFGH')
})
```

- [ ] **Step 2: 确认失败**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && pnpm --filter @monkeyai/desktop test -- pairing
```

预期：FAIL（模块不存在）。

- [ ] **Step 3: 实现**

`packages/host-bridge/src/pairing.ts`：

```ts
/** 配对会话。secret 与 qrPayload 只用于展示，不进日志。 */
export interface PairingSession {
  pairingId: string
  secret: string
  qrPayload: string
  expiresIn: number
}

export interface PairingDevice {
  displayName: string
  platform: 'android' | 'ios' | 'harmonyos' | string
  osVersion: string
}

export interface PairingStatus {
  pairingId: string
  status: 'pending' | 'joined' | 'approved' | 'consumed' | 'denied' | 'expired'
  expiresAt: string
  device?: PairingDevice
}

export interface PairingHost {
  create(): Promise<PairingSession>
  status(pairingId: string): Promise<PairingStatus>
  approve(pairingId: string, userCode: string): Promise<void>
  cancel(pairingId: string): Promise<void>
}
```

`apps/desktop/src/main/pairing.ts`：

```ts
/**
 * [INPUT]: 依赖可信 IPC、本机 runtime 能力连接与配对 ACP 方法名。
 * [OUTPUT]: 提供配对创建、状态、批准、取消四个 IPC 通道与参数校验。
 * [POS]: 主进程的配对入口；secret 只透传给本机页面，不落盘。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { handle, none, text } from './ipc'
import { localRuntimeRequest } from './runtime'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function validatePairingArgs(args: unknown[]): [string] | [string, string] {
  const id = text(args[0], ErrorCode.invalidRequest, 64)
  if (!UUID.test(id)) throw new Error(ErrorCode.invalidRequest)
  if (args.length === 1) return [id]
  const code = text(args[1], ErrorCode.invalidRequest, 9)
  if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) throw new Error(ErrorCode.invalidRequest)
  return [id, code]
}

export function setupPairing(): void {
  handle('pairing:create', none, event => localRuntimeRequest(event.sender, M.pairingCreate.name, {}))
  handle('pairing:status', args => validatePairingArgs(args) as [string], (event, id) => localRuntimeRequest(event.sender, M.pairingStatus.name, { pairingId: id }))
  handle('pairing:approve', args => validatePairingArgs(args) as [string, string], (event, id, code) => localRuntimeRequest(event.sender, M.pairingApprove.name, { pairingId: id, userCode: code }))
  handle('pairing:cancel', args => validatePairingArgs(args) as [string], (event, id) => localRuntimeRequest(event.sender, M.pairingCancel.name, { pairingId: id }))
}
```

`methods_table.go` 的名字需同步到 `packages/protocol/src/methods.ts`（TS 侧）。加四条并运行 `pnpm contract` 前的生成脚本。

`preload/bridge.ts` 的 `HostApi` 暴露：

```ts
pairing: {
  create: () => ipcRenderer.invoke('pairing:create'),
  status: (pairingId: string) => ipcRenderer.invoke('pairing:status', pairingId),
  approve: (pairingId: string, userCode: string) => ipcRenderer.invoke('pairing:approve', pairingId, userCode),
  cancel: (pairingId: string) => ipcRenderer.invoke('pairing:cancel', pairingId),
},
```

`packages/host-bridge/src/index.ts` 的 `HostApi` 加 `pairing: PairingHost`，并 `export type { ... } from './pairing'`。

`device-access.ts` 的 `setupDeviceAccess()`（或 `index.ts` 的初始化序列）调用 `setupPairing()`。

- [ ] **Step 4: 运行**

```bash
pnpm --filter @monkeyai/desktop test -- pairing && pnpm --filter @monkeyai/desktop typecheck
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/desktop packages/host-bridge packages/protocol && git commit -m "feat(desktop): 配对 IPC 与宿主桥"
```

---

## Task 11: 桌面配对界面

**Files:**
- Create: `apps/web/src/pages/settings/sections/pairing-qr.ts`
- Create: `apps/web/src/pages/settings/sections/PairingSection.tsx`
- Modify: `apps/web/src/features/settings/sections.ts`
- Modify: `apps/web/src/pages/settings/SettingsSection.tsx`
- Modify: `apps/web/src/shared/i18n/locales/settings-zh-CN.ts` 与 `settings-en-US.ts`
- Modify: `apps/web/package.json`
- Test: `apps/web/test/pairing-qr.test.ts`

- [ ] **Step 1: 写失败测试**

`apps/web/test/pairing-qr.test.ts`：

```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pairingQrSvg } from '../src/pages/settings/sections/pairing-qr.ts'

test('生成 svg 且包含模块数', () => {
  const svg = pairingQrSvg('monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fa.com&id=x&secret=y')
  assert.match(svg, /^<svg /)
  assert.ok(svg.includes('viewBox'))
})
```

- [ ] **Step 2: 确认失败**

```bash
pnpm --filter @monkeyai/web test -- pairing-qr
```

预期：FAIL。

- [ ] **Step 3: 实现**

```bash
pnpm --filter @monkeyai/web add qrcode-generator
```

`pairing-qr.ts`：

```ts
import qrcode from 'qrcode-generator'

/**
 * [INPUT]: 依赖 qrcode-generator 的纯 JS 实现。
 * [OUTPUT]: 把配对链接渲染成可直接插入 DOM 的 SVG 字符串。
 * [POS]: 设置页的二维码渲染；不依赖 canvas，win7 构建无需特殊处理。
 */
export function pairingQrSvg(text: string, size = 208): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  const cell = size / count
  const cells: string[] = []
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) cells.push(`M${col * cell} ${row * cell}h${cell}v${cell}h-${cell}z`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img"><rect width="${size}" height="${size}" fill="#fff"/><path d="${cells.join('')}" fill="#000"/></svg>`
}
```

`PairingSection.tsx` 的状态机与界面（关键实现）：

```tsx
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { pairingQrSvg } from './pairing-qr'

type Phase = 'idle' | 'waiting' | 'joined' | 'approved' | 'done' | 'error'

export function PairingSection() {
  const { t } = useTranslation()
  const [phase, setPhase] = useState<Phase>('idle')
  const [session, setSession] = useState<{ pairingId: string; qrPayload: string } | null>(null)
  const [device, setDevice] = useState<string>('')
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const [attempts, setAttempts] = useState(0)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)

  const stop = useCallback(() => {
    if (poll.current) clearInterval(poll.current)
    poll.current = null
  }, [])

  const reset = useCallback(() => {
    stop()
    setSession(null)
    setPhase('idle')
    setDevice('')
    setCode('')
    setMessage('')
  }, [stop])

  const create = useCallback(async () => {
    reset()
    try {
      const next = await host.pairing.create()
      setSession({ pairingId: next.pairingId, qrPayload: next.qrPayload })
      setPhase('waiting')
      poll.current = setInterval(async () => {
        try {
          const status = await host.pairing.status(next.pairingId)
          if (status.status === 'joined') {
            setDevice(`${status.device?.displayName ?? ''} · ${status.device?.platform ?? ''}`.trim())
            setPhase('joined')
          } else if (status.status === 'approved') {
            setPhase('approved')
          } else if (status.status === 'consumed') {
            stop()
            setPhase('done')
          } else if (status.status === 'expired') {
            stop()
            setPhase('error')
            setMessage(t('settings.pairing.expired'))
          } else if (status.status === 'denied') {
            stop()
            setPhase('error')
            setMessage(t('settings.pairing.denied'))
          }
        } catch {
          /* 单次失败不改状态，连续失败由用户手动重试 */
        }
      }, 1000)
    } catch (error) {
      setPhase('error')
      setMessage(errorMessage(error))
    }
  }, [reset, stop, t])

  const approve = useCallback(async () => {
    if (!session) return
    try {
      await host.pairing.approve(session.pairingId, code)
      // 批准不等于登录完成：继续轮询，直到服务端把配对置为 consumed。
      setPhase('approved')
    } catch (error) {
      setAttempts(value => value + 1)
      setCode('')
      setMessage(attempts + 1 >= 5 ? t('settings.pairing.tooMany') : t('settings.pairing.wrongCode', { left: 5 - attempts - 1 }))
    }
  }, [attempts, code, session, t])

  useEffect(() => () => {
    stop()
    if (session) host.pairing.cancel(session.pairingId).catch(() => undefined)
  }, [session, stop])

  const copy = useCallback(async () => {
    if (!session) return
    try {
      await navigator.clipboard.writeText(session.qrPayload)
      setMessage(t('settings.pairing.copied'))
    } catch {
      setMessage(session.qrPayload)
    }
  }, [session, t])

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <p className="text-sm leading-relaxed text-muted-foreground">{t('settings.pairing.hint')}</p>

      {phase === 'idle' || phase === 'error' ? (
        <>
          {phase === 'error' && <p className="text-sm text-destructive">{message}</p>}
          <Button onClick={create} className="self-start">{t('settings.pairing.start')}</Button>
        </>
      ) : null}

      {phase === 'waiting' && session ? (
        <div className="flex flex-col items-start gap-3">
          <div
            className="rounded-md bg-white p-3"
            dangerouslySetInnerHTML={{ __html: pairingQrSvg(session.qrPayload) }}
          />
          <p className="text-sm text-muted-foreground">{t('settings.pairing.scan')}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={copy}>{t('settings.pairing.copyLink')}</Button>
            <Button variant="ghost" size="sm" onClick={create}>{t('settings.pairing.refresh')}</Button>
          </div>
          {message && <p className="break-all text-xs text-muted-foreground">{message}</p>}
        </div>
      ) : null}

      {phase === 'joined' && session ? (
        <form
          className="flex max-w-sm flex-col gap-3"
          onSubmit={event => { event.preventDefault(); void approve() }}
        >
          <p className="text-sm">{t('settings.pairing.joined', { device })}</p>
          <Input
            value={code}
            onChangeText={() => undefined}
            onChange={event => {
              const raw = event.target.value.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8)
              setCode(raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw)
            }}
            placeholder="ABCD-EFGH"
            maxLength={9}
            autoFocus
            aria-label={t('settings.pairing.codeLabel')}
          />
          {message && <p className="text-sm text-destructive">{message}</p>}
          <Button type="submit" disabled={code.length !== 9}>{t('settings.pairing.confirm')}</Button>
        </form>
      ) : null}

      {phase === 'approved' && (
        <p className="text-sm">{t('settings.pairing.waitingPhone')}</p>
      )}

      {phase === 'done' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">{t('settings.pairing.done')}</p>
          <Button variant="outline" size="sm" className="self-start" onClick={create}>
            {t('settings.pairing.another')}
          </Button>
        </div>
      )}
    </div>
  )
}
```

注意 `@monkeyai/ui` 的 `Input` 是 DOM input 包装，直接传 `onChange`；若该组件只接受 `onChangeText`，改成受控的 `value` + `onChangeText`，逻辑不变。

`sections.ts` 加 `{ id: 'pairing', icon: Globe02Icon, group: 'general' }`；`SettingsSection.tsx` 的 `SECTIONS` 加 `pairing: PairingSection`。

两个 locale 文件的 `sections` 加 `pairing: '手机配对'` / `'Mobile pairing'`，并补齐 `pairing.*` 文案。

- [ ] **Step 4: 运行**

```bash
pnpm --filter @monkeyai/web test -- pairing && pnpm --filter @monkeyai/web typecheck
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web && git commit -m "feat(web): 设置页手机配对"
```

---

## Task 12: App 二维码解析

**Files:**
- Create: `mobile/src/lib/qr-payload.ts`
- Test: `mobile/tests/qr-payload.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import {
  parsePairPayload,
  PAIR_SCHEME,
} from '../src/lib/qr-payload';

function payload(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    v: '1',
    server: 'https://work.chaitin.net',
    id: '00000000-0000-4000-8000-000000000001',
    secret: 'a'.repeat(43),
    ...overrides,
  });
  return `${PAIR_SCHEME}?${params.toString()}`;
}

test('接受合法配对链接', () => {
  expect(parsePairPayload(payload())).toEqual({
    serverUrl: 'https://work.chaitin.net',
    pairingId: '00000000-0000-4000-8000-000000000001',
    secret: 'a'.repeat(43),
  });
});

test('拒绝未知 scheme', () => {
  expect(parsePairPayload(payload().replace(PAIR_SCHEME, 'monkeyai://pair/scan'))).toBeNull();
});

test('拒绝未知参数', () => {
  expect(parsePairPayload(`${payload()}&extra=1`)).toBeNull();
});

test('拒绝 http 以外的协议', () => {
  expect(parsePairPayload(payload({ server: 'file:///etc/passwd' }))).toBeNull();
});

test('拒绝非规范 UUID 与过短 secret', () => {
  expect(parsePairPayload(payload({ id: 'x' }))).toBeNull();
  expect(parsePairPayload(payload({ secret: 'short' }))).toBeNull();
});
```

- [ ] **Step 2: 确认失败**

```bash
cd mobile && npx jest tests/qr-payload --silent
```

预期：FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```ts
/**
 * [INPUT]: 依赖无。纯字符串解析。
 * [OUTPUT]: 解析 monkeyai-mobile://pair/scan 配对链接，失败返回 null。
 * [POS]: 二维码 / 深链 / 手工粘贴三种输入的统一入口。
 * [PROTOCOL]: 自定义 scheme 不能用 RN 的 URL polyfill（host 只认 http/https），
 *             这里按字符串拆分，规则与 src/lib/oauth-url.ts 一致。
 */

export const PAIR_SCHEME = 'monkeyai-mobile://pair/scan';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[A-Za-z0-9_-]{43,64}$/;
const ALLOWED = ['v', 'server', 'id', 'secret'] as const;

export interface PairPayload {
  serverUrl: string;
  pairingId: string;
  secret: string;
}

export function parsePairPayload(value: string): PairPayload | null {
  const raw = value.trim();
  if (!raw.startsWith(`${PAIR_SCHEME}?`)) return null;
  const params = new Map<string, string>();
  for (const pair of raw.slice(PAIR_SCHEME.length + 1).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq < 0) return null;
    let key: string;
    let item: string;
    try {
      key = decodeURIComponent(pair.slice(0, eq));
      item = decodeURIComponent(pair.slice(eq + 1));
    } catch {
      return null;
    }
    if (!(ALLOWED as readonly string[]).includes(key) || params.has(key)) return null;
    params.set(key, item);
  }
  if (params.get('v') !== '1') return null;
  const server = params.get('server') ?? '';
  const id = params.get('id') ?? '';
  const secret = params.get('secret') ?? '';
  if (!/^https?:\/\/[^\s/?#]+/.test(server)) return null;
  if (server.includes('@') || /[?#]/.test(server)) return null;
  if (!UUID.test(id) || !SECRET.test(secret)) return null;
  return { serverUrl: server.replace(/\/+$/, ''), pairingId: id, secret };
}
```

- [ ] **Step 4: 运行**

```bash
cd mobile && npx jest tests/qr-payload --silent
```

预期：5 条全 PASS。

- [ ] **Step 5: 提交**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && git add mobile/src/lib/qr-payload.ts mobile/tests/qr-payload.test.ts && git commit -m "feat(mobile): 配对链接解析"
```

---

## Task 13: App 配对 API 与流程

**Files:**
- Create: `mobile/src/api/pairing.ts`
- Create: `mobile/src/pairing/store.ts`
- Test: `mobile/tests/pairing-api.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import { joinPairing, pollPairingToken } from '../src/api/pairing';

test('join 归一 user_code 与 device_code', async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({ user_code: 'ABCD-EFGH', device_code: 'd'.repeat(43), expires_in: 60, interval: 5 }),
    } as Response;
  };
  const result = await joinPairing({
    serverUrl: 'https://work.chaitin.net',
    pairingId: '00000000-0000-4000-8000-000000000001',
    secret: 'a'.repeat(43),
    challenge: 'c'.repeat(43),
    device: { machineId: '00000000-0000-4000-8000-000000000002', displayName: 'Pixel', platform: 'android', osVersion: '14', arch: 'arm64-v8a' },
    fetchImpl: fetchImpl as typeof fetch,
  });
  expect(result.userCode).toBe('ABCD-EFGH');
  expect(calls[0]).toBe('https://work.chaitin.net/oauth/pairing/00000000-0000-4000-8000-000000000001/join');
});

test('未批准映射为 pending', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: 'authorization_pending' }),
  } as Response);
  const result = await pollPairingToken({
    serverUrl: 'https://work.chaitin.net',
    deviceCode: 'd'.repeat(43),
    verifier: 'v'.repeat(43),
    fetchImpl: fetchImpl as typeof fetch,
  });
  expect(result.kind).toBe('pending');
});
```

- [ ] **Step 2: 确认失败**

```bash
cd mobile && npx jest tests/pairing-api --silent
```

预期：FAIL。

- [ ] **Step 3: 实现**

`mobile/src/api/pairing.ts` 提供两个函数，返回判别联合而不是抛异常，便于 UI 分支：

```ts
export type PollResult =
  | { kind: 'token'; accessToken: string; refreshToken: string; expiresIn: number; scopes: string[] }
  | { kind: 'pending' }
  | { kind: 'slow_down' }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'error'; code: string };
```

`joinPairing()` 校验 `user_code` 形如 `^[A-Z2-9]{4}-[A-Z2-9]{4}$`、`device_code` 长度 ≥40，否则抛 `invalid_pairing_response`。

`pollPairingToken()` 走 `POST {server}/oauth/token`，`grant_type=urn:monkeyai:params:oauth:grant-type:pairing_code`，按上表映射错误码。

复用 `mobile/src/api/http.ts` 的 `joinUrl` 与超时约定（15 秒）。

- [ ] **Step 4: 运行**

```bash
cd mobile && npx jest tests/pairing-api --silent
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add mobile/src/api/pairing.ts mobile/tests/pairing-api.test.ts && git commit -m "feat(mobile): 配对 API"
```

---

## Task 14: 深链分流

**Files:**
- Create: `mobile/src/lib/deep-link.ts`
- Modify: `mobile/src/auth/session.ts:264-290`
- Modify: `mobile/App.tsx`
- Modify: `mobile/android/app/src/main/AndroidManifest.xml`
- Modify: `mobile/harmony/entry/src/main/module.json5`
- Test: `mobile/tests/deep-link.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import { classifyDeepLink } from '../src/lib/deep-link';

test('区分 OAuth 回调与配对链接', () => {
  expect(classifyDeepLink('monkeyai-mobile://oauth/callback?code=x&state=y').kind).toBe('oauth');
  expect(classifyDeepLink('monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fa.com&id=' + '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12) + '&secret=' + 'a'.repeat(43)).kind).toBe('pair');
});

test('未知链接被忽略', () => {
  expect(classifyDeepLink('https://example.com').kind).toBe('ignore');
  expect(classifyDeepLink('monkeyai-mobile://pair/other?v=1').kind).toBe('ignore');
});
```

- [ ] **Step 2: 确认失败**

```bash
cd mobile && npx jest tests/deep-link --silent
```

预期：FAIL。

- [ ] **Step 3: 实现**

`mobile/src/lib/deep-link.ts`：

```ts
export type DeepLink =
  | { kind: 'oauth'; url: string }
  | { kind: 'pair'; payload: PairPayload }
  | { kind: 'ignore' };

export function classifyDeepLink(url: string): DeepLink {
  if (url.startsWith('monkeyai-mobile://oauth/callback')) return { kind: 'oauth', url };
  const payload = parsePairPayload(url);
  return payload ? { kind: 'pair', payload } : { kind: 'ignore' };
}
```

`AuthService` 的 `handleCallback` 改为先 `classifyDeepLink`：`oauth` 走原逻辑，`pair` 交给注册的配对处理器，`ignore` 记 warn 后返回 false。配对处理器由 `App.tsx` 注册：

```ts
auth.setPairingHandler(payload => {
  void openPairing(payload);
});
```

`session.ts` 增加：

```ts
setPairingHandler(handler: (payload: PairPayload) => void): void {
  this.pairingHandler = handler;
}
```

冷启动时 `ensureInitialUrl` 已经调用 `handleCallback`，因此深链会在 `restore()` 之后、首屏渲染时处理。

三端清单：

`AndroidManifest.xml` 在现有 `intent-filter` 后追加：

```xml
        <intent-filter android:autoVerify="false">
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data
                android:scheme="monkeyai-mobile"
                android:host="pair"
                android:pathPrefix="/scan" />
        </intent-filter>
```

`module.json5` 的 `uris` 数组追加：

```json
              {
                "scheme": "monkeyai-mobile",
                "host": "pair",
                "pathStartWith": "/scan"
              }
```

iOS 的 `CFBundleURLSchemes` 已覆盖 `monkeyai-mobile`，无需改动。

- [ ] **Step 4: 运行**

```bash
cd mobile && npx jest tests/deep-link tests/session --silent
```

预期：PASS（含既有登录测试回归）。

- [ ] **Step 5: 提交**

```bash
git add mobile/src mobile/App.tsx mobile/android mobile/harmony mobile/tests && git commit -m "feat(mobile): 配对深链分流"
```

---

## Task 15: 配对页与登录入口

**Files:**
- Create: `mobile/src/screens/PairingScreen.tsx`
- Modify: `mobile/src/screens/LoginScreen.tsx:598-700`
- Modify: `mobile/src/screens/NoDeviceScreen.tsx`
- Modify: `mobile/src/ui/IconGlyph.tsx`（新增 `qr`、`clipboard` 字形，若缺）
- Test: `mobile/tests/pairing-screen.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
import { render } from 'react-test-renderer';
import { LoginScreen } from '../src/screens/LoginScreen';

test('添加账号处同时提供扫码与浏览器登录，扫码在前且为主按钮', () => {
  const tree = render(<LoginScreen {...loginProps} />);
  const pairing = tree.root.findByProps({ testID: 'login-pairing' });
  const submit = tree.root.findByProps({ testID: 'login-submit' });
  expect(pairing).toBeTruthy();
  expect(submit).toBeTruthy();
});
```

- [ ] **Step 2: 确认失败**

```bash
cd mobile && npx jest tests/pairing-screen --silent
```

预期：FAIL（找不到 `login-pairing`）。

- [ ] **Step 3: 改登录表单**

`renderAddForm` 的最前面插入扫码按钮块（两处容器共用，改一处即可）：

```tsx
<HapticPressable
  accessibilityRole="button"
  accessibilityLabel="扫码配对，扫描电脑上的二维码"
  testID="login-pairing"
  onPress={onScanPairing}
  style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
  <Text style={styles.buttonText}>扫码配对</Text>
</HapticPressable>
<Text style={styles.hint}>用手机扫描电脑上的二维码</Text>
<HapticPressable
  accessibilityRole="button"
  testID="login-pairing-paste"
  onPress={onPastePairing}
  style={({ pressed }) => [styles.buttonLink, pressed && styles.pressed]}>
  <Text style={styles.buttonLinkText}>无法扫码？粘贴链接</Text>
</HapticPressable>
<View style={styles.divider}><Text style={styles.dividerText}>或</Text></View>
```

「继续登录」按钮的样式从 `styles.button` 改为 `styles.buttonGhost` / `styles.buttonGhostText`，`testID` 保持 `login-submit`。

`PairingScreen` 接收 `payload: PairPayload`，按以下状态渲染：

- `joining`：正在加入
- `waiting`：大字显示 `userCode`（如 `ABCD-EFGH`）+ 倒计时 + 「请在电脑上输入这个配对码」
- `approved`：正在完成登录
- `error`：原因 + 重新扫码 / 粘贴 / 改用浏览器登录

轮询按服务端 `interval` 起，`slow_down` 时 +5 秒；`AppState` 变化时暂停/恢复。

- [ ] **Step 4: 运行**

```bash
cd mobile && npx jest tests/pairing-screen tests/login --silent && npx tsc --noEmit
```

预期：PASS。

- [ ] **Step 5: 提交**

```bash
git add mobile/src mobile/tests && git commit -m "feat(mobile): 配对页与登录双入口"
```

---

## Task 16: Android 扫码模块

**Files:**
- Create: `mobile/android/app/src/main/java/com/chaitin/monkeyai/QrScannerModule.kt`
- Create: `mobile/android/app/src/main/java/com/chaitin/monkeyai/QrScannerPackage.kt`
- Create: `mobile/src/native/qr-scanner.ts`
- Modify: `mobile/android/app/build.gradle`
- Modify: `mobile/android/app/src/main/AndroidManifest.xml`
- Modify: `mobile/android/app/src/main/java/com/chaitin/monkeyai/MainApplication.kt`

- [ ] **Step 1: 声明 JS 侧**

`mobile/src/native/qr-scanner.ts`：

```ts
/**
 * [INPUT]: 依赖三端各自的 MonkeyQrScanner TurboModule。
 * [OUTPUT]: 提供 scan(): Promise<string | null>，null 表示用户取消。
 * [POS]: 扫码的平台边界；配对流程只消费字符串。
 */
import { NativeModules, Platform } from 'react-native';

interface QrScannerModule {
  scan(): Promise<string | null>;
}

function module(): QrScannerModule | null {
  const found = (NativeModules as Record<string, unknown>).MonkeyQrScanner;
  return found && typeof (found as QrScannerModule).scan === 'function'
    ? (found as QrScannerModule)
    : null;
}

export function qrScannerAvailable(): boolean {
  return module() !== null;
}

export async function scanQr(): Promise<string | null> {
  const found = module();
  if (!found) throw new Error(`qr_scanner_unavailable:${Platform.OS}`);
  return found.scan();
}
```

- [ ] **Step 2: 加依赖**

`mobile/android/app/build.gradle` 的 `dependencies`：

```gradle
    implementation "androidx.camera:camera-camera2:1.4.2"
    implementation "androidx.camera:camera-lifecycle:1.4.2"
    implementation "androidx.camera:camera-view:1.4.2"
    implementation "com.google.mlkit:barcode-scanning:17.3.0"
```

`AndroidManifest.xml` 在 `<application>` 外：

```xml
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
```

- [ ] **Step 3: 实现原生模块**

`QrScannerModule.kt`：用 CameraX `PreviewView` + `ImageAnalysis`，ML Kit `BarcodeScanning.getClient()`，只认 `FORMAT_QR_CODE`；结果回传原始字符串，取消回传 `null`。权限用 `ActivityCompat.requestPermissions`，被拒时 `promise.reject("camera_denied", ...)`。

`QrScannerPackage.kt` 照 `SystemBarsPackage.kt` 的写法，`createNativeModules` 返回 `listOf(QrScannerModule(context))`。

`MainApplication.kt` 的 `packages` 列表加 `add(QrScannerPackage())`。

- [ ] **Step 4: 验证构建**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && pnpm --filter @monkeyai/mobile typecheck
cd mobile/android && ./gradlew :app:assembleDebug
```

预期：typecheck 通过，APK 构建成功。

- [ ] **Step 5: 提交**

```bash
git add mobile/android mobile/src/native && git commit -m "feat(mobile): Android 二维码扫描"
```

---

## Task 17: iOS 扫码模块

**Files:**
- Create: `mobile/ios/MonkeyQrScanner/MonkeyQrScanner.swift`
- Create: `mobile/ios/MonkeyQrScanner/MonkeyQrScanner.m`
- Modify: `mobile/ios/MonkeyAiChat/Info.plist`
- Modify: `mobile/ios/MonkeyAiChat.xcodeproj/project.pbxproj`（加本地 pod / 编译源）

- [ ] **Step 1: 加权限说明**

`Info.plist`：

```xml
	<key>NSCameraUsageDescription</key>
	<string>用于扫描电脑上的配对二维码</string>
```

- [ ] **Step 2: 实现**

`MonkeyQrScanner.swift`：`AVCaptureSession` + `AVCaptureMetadataOutput`（`[.qr]`），识别后停止并回传 `stringValue`；取消回传 `nil`；`AVCaptureDevice.authorizationStatus` 为 `denied` 时 reject `camera_denied`。

`MonkeyQrScanner.m`：

```objc
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(MonkeyQrScanner, NSObject)
RCT_EXTERN_METHOD(scan:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end
```

- [ ] **Step 3: 构建**

```bash
cd mobile/ios && xcodebuild -workspace MonkeyAiChat.xcworkspace -scheme MonkeyAiChat -sdk iphonesimulator -configuration Debug build 2>&1 | tail -20
```

预期：BUILD SUCCEEDED（模拟器无相机时只走权限分支，不崩）。

- [ ] **Step 4: 提交**

```bash
git add mobile/ios && git commit -m "feat(mobile): iOS 二维码扫描"
```

---

## Task 18: 鸿蒙扫码模块

**Files:**
- Create: `mobile/harmony/entry/src/main/ets/qrscanner/MonkeyQrScannerTurboModule.ets`
- Create: `mobile/harmony/entry/src/main/ets/qrscanner/MonkeyQrScannerPackage.ets`
- Modify: `mobile/harmony/entry/src/main/ets/PackageProvider.ets`
- Modify: `mobile/harmony/entry/src/main/module.json5`
- Modify: `mobile/harmony/entry/src/main/cpp/MonkeyNativePackage.h`（按现有模块登记方式）

- [ ] **Step 1: 声明权限**

`module.json5` 的 `requestPermissions`：

```json5
              { "name": "ohos.permission.CAMERA" }
```

- [ ] **Step 2: 实现**

```ts
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { common } from '@kit.AbilityKit';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';

export class MonkeyQrScannerTurboModule extends AnyThreadTurboModule {
  static readonly NAME = 'MonkeyQrScanner';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  scan(): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const context = this.ctx.uiAbilityContext as common.UIAbilityContext;
      const options: scanBarcode.ScanOptions = {
        scanTypes: [scanCore.ScanType.ALL],
        enableMultiMode: false,
        enableAlbum: true,
      };
      scanBarcode.startScanForResult(context, options)
        .then((result: scanBarcode.ScanResult) => resolve(result.originalValue ?? null))
        .catch((error: BusinessError) => {
          if (error.code === 1000500002) { // 用户取消
            resolve(null);
            return;
          }
          reject(new Error(`qr_scan_failed:${error.code}`));
        });
    });
  }
}
```

`MonkeyQrScannerPackage.ets` 照 `MonkeyDeviceInfoPackage.ets`：`createAnyThreadTurboModuleFactory` 返回工厂，`hasTurboModule(name)` 判定 `NAME`。**不要**用 `getAnyThreadTurboModuleFactoryByNameMap`。

`PackageProvider.ets` 加 `new MonkeyQrScannerPackage(ctx)`。

- [ ] **Step 3: 构建**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && pnpm --filter @monkeyai/mobile bundle:harmony:dev
cd mobile/harmony && hvigorw assembleHap --mode module -p product=default 2>&1 | tail -20
```

预期：构建成功（真机验证见 Task 19）。

- [ ] **Step 4: 提交**

```bash
git add mobile/harmony && git commit -m "feat(mobile): 鸿蒙扫码（系统扫码页）"
```

---

## Task 19: 三端真机联调与笔记

**Files:**
- Modify: `mobile/docs/IMPLEMENTATION-NOTES.md`
- Modify: `docs/superpowers/specs/2026-11-03-mobile-pairing-design.md`（仅在实测与设计不符时）

- [ ] **Step 1: 服务端部署到测试环境**

```bash
cd $BACKEND && make generate && make check
# 按仓库既有方式迁移并重启
migrate -path migrations -database "$MONKEYAI_DATABASE_URL" up
```

预期：`schema_migrations` 为 `version=37, dirty=false`。

- [ ] **Step 2: 桌面端跑通**

```bash
cd /data/dev/projects/ct/inno/monkeyai-mobile-integration && pnpm dev
```

打开 设置 → 手机配对，记录：二维码生成耗时、60 秒倒计时是否准确、复制链接是否可用、过期后是否自动换新。

- [ ] **Step 3: App 三种输入各跑一遍**

| 用例 | 预期 |
|---|---|
| App 内扫码 | 显示 8 位码，PC 输入后 App 进入首页 |
| 系统相机扫同一张码 | 唤起 App（冷启动与已运行各一次）并进入配对页 |
| 拒绝相机权限后手工粘贴 | 仍能完成配对 |
| 浏览器登录 | 与改造前一致 |

- [ ] **Step 4: 安全回归**

- 配对码连错 5 次 → 二维码作废，PC 显示明确原因
- 二维码放置 60 秒 → 自动失效并换新
- 配对中途在 PC 改密 → App 换 token 得到 `access_denied`
- 用另一账号的 Bearer 调 approve → 404

- [ ] **Step 5: 记录实测差异并提交**

把与设计不符的地方写进 `mobile/docs/IMPLEMENTATION-NOTES.md` 的新章节「扫码配对实测」，格式沿用该文件既有的编号列表。

```bash
git add mobile/docs docs && git commit -m "docs(mobile): 扫码配对实测记录"
```

---

## 自检

**规格覆盖检查：**

| 设计章节 | 对应任务 |
|---|---|
| 3.3 四个端点 | Task 3-5 |
| 3.3 新 grant type | Task 6 |
| 3.4 数据模型 | Task 1-2 |
| 3.5 安全约束（含改密撤销） | Task 3-7 |
| 4.1 服务端改动 | Task 1-7 |
| 4.2 桌面端 | Task 8-11 |
| 4.3 App 协议层 | Task 12-13 |
| 4.3.0 三种输入来源 | Task 12、15 |
| 4.3.1 两种登录入口 | Task 15 |
| 4.3.2 深链注册与分流 | Task 14 |
| 4.4 扫码实现 | Task 16-18 |
| 5 错误处理 | Task 6、13、15 |
| 6 测试 | 各任务的测试步骤 + Task 19 |
| 9 验收标准 | Task 19 |

**数量与命名一致性：** `PairingSession` / `PairingStatus` / `PairingHost`（TS）、`PairingResponse` / `PairingStatus`（Go）、`ParsePairPayload` 返回 `PairPayload`（RN），三处命名在各自语言内一致；跨语言的字段名以服务端 JSON 为准（`pairing_id` / `qr_payload` / `expires_in` / `device_code` / `user_code`）。
