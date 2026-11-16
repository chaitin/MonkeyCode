// [INPUT]: 依赖控制面 HTTP 客户端、服务端地址归一与 uuid 校验。
// [OUTPUT]: 提供创建、查询、批准三个配对调用，并强校验响应形状。
// [POS]: 配对的控制面客户端；secret 与 user_code 只在本机内存流转，不落日志。
// 契约见服务端 api/agent.yaml 的 /oauth/pairing*；设计见 docs/PAIRING-SERVER.md。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var ErrPairing = errors.New("invalid_pairing_response")

// 配对状态是服务端状态机的一个快照，客户端只按它决定界面，不做本地推断。
type PairingStatusValue string

const (
	PairingPending  PairingStatusValue = "pending"
	PairingJoined   PairingStatusValue = "joined"
	PairingApproved PairingStatusValue = "approved"
	PairingConsumed PairingStatusValue = "consumed"
	PairingDenied   PairingStatusValue = "denied"
	PairingExpired  PairingStatusValue = "expired"
)

var pairingStatuses = []PairingStatusValue{PairingPending, PairingJoined, PairingApproved, PairingConsumed, PairingDenied, PairingExpired}

type Pairing struct {
	ID        string `json:"pairingId"`
	Secret    string `json:"secret"`
	Payload   string `json:"qrPayload"`
	ExpiresIn int64  `json:"expiresIn"`
}

type PairingDevice struct {
	DisplayName string `json:"displayName"`
	Platform    string `json:"platform"`
	OSVersion   string `json:"osVersion"`
}

type PairingStatus struct {
	ID        string             `json:"pairingId"`
	Status    PairingStatusValue `json:"status"`
	ExpiresAt string             `json:"expiresAt"`
	Device    *PairingDevice     `json:"device,omitempty"`
}

// CreatePairing 申请一条一次性配对记录。secret 只在这里出现，调用方不得写日志或落盘。
func (a *API) CreatePairing(ctx context.Context) (Pairing, error) {
	response, err := a.Fetch(ctx, "/oauth/pairing", RequestOptions{Method: http.MethodPost, Body: []byte("{}"), NoRedirect: true})
	if err != nil {
		return Pairing{}, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 8<<10))
	var raw struct {
		ID        string `json:"pairing_id"`
		Secret    string `json:"secret"`
		Payload   string `json:"qr_payload"`
		ExpiresIn int64  `json:"expires_in"`
	}
	if err != nil || json.Unmarshal(data, &raw) != nil || !tunnel.ValidUUID(raw.ID) ||
		!pairingSecretOK(raw.Secret) || raw.ExpiresIn <= 0 || raw.ExpiresIn > 60 {
		return Pairing{}, ErrPairing
	}
	// 二维码内容自己校验一遍：scheme 写错系统相机唤不起 App，
	// server 指错会把手机引到别的服务器，id/secret 与响应不一致则是服务端串了记录。
	if !pairingPayloadMatches(raw.Payload, a.ServerURL, raw.ID, raw.Secret) {
		return Pairing{}, ErrPairing
	}
	return Pairing{ID: raw.ID, Secret: raw.Secret, Payload: raw.Payload, ExpiresIn: raw.ExpiresIn}, nil
}

// pairingPayloadPrefixes 是服务端可能下发的二维码前缀：
// 自定义 scheme 供手机 App 直接扫，https 形式供系统相机/浏览器按 App Linking 打开。
// 官网统一使用带尾斜杠的路径，同时兼容早期不带斜杠的链接。
var pairingPayloadPrefixes = []string{
	"https://work.baizhi.cloud/app-link/scan/?",
	"monkeyai-mobile://pair/scan?",
	"https://work.baizhi.cloud/app-link/scan?",
}

// pairingPayloadMatches 校验二维码链接的三个关键字段。
func pairingPayloadMatches(payload, serverURL, id, secret string) bool {
	var queryString string
	for _, prefix := range pairingPayloadPrefixes {
		if strings.HasPrefix(payload, prefix) {
			queryString = payload[len(prefix):]
			break
		}
	}
	if queryString == "" {
		return false
	}
	query, err := url.ParseQuery(queryString)
	if err != nil || query.Get("v") != "1" {
		return false
	}
	server := strings.TrimRight(query.Get("server"), "/")
	expected := strings.TrimRight(serverURL, "/")
	if server == "" || server != expected || query.Get("id") != id || query.Get("secret") != secret {
		return false
	}
	return strings.HasPrefix(server, "http://") || strings.HasPrefix(server, "https://")
}

// PairingStatus 读一次配对状态。device 只在手机已经加入后出现。
func (a *API) PairingStatus(ctx context.Context, id string) (PairingStatus, error) {
	if !tunnel.ValidUUID(id) {
		return PairingStatus{}, ErrPairing
	}
	response, err := a.Fetch(ctx, "/oauth/pairing/"+id, RequestOptions{Method: http.MethodGet, NoRedirect: true})
	if err != nil {
		return PairingStatus{}, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 8<<10))
	var raw struct {
		ID        string `json:"pairing_id"`
		Status    string `json:"status"`
		ExpiresAt string `json:"expires_at"`
		Device    *struct {
			DisplayName string `json:"display_name"`
			Platform    string `json:"platform"`
			OSVersion   string `json:"os_version"`
		} `json:"device"`
	}
	if err != nil || json.Unmarshal(data, &raw) != nil || raw.ID != id || raw.ExpiresAt == "" {
		return PairingStatus{}, ErrPairing
	}
	status := PairingStatusValue(raw.Status)
	known := false
	for _, candidate := range pairingStatuses {
		if candidate == status {
			known = true
			break
		}
	}
	if !known {
		return PairingStatus{}, ErrPairing
	}
	out := PairingStatus{ID: raw.ID, Status: status, ExpiresAt: raw.ExpiresAt}
	if raw.Device != nil {
		out.Device = &PairingDevice{DisplayName: raw.Device.DisplayName, Platform: raw.Device.Platform, OSVersion: raw.Device.OSVersion}
	}
	return out, nil
}

// ApprovePairing 提交用户在手机上看到的配对码。
func (a *API) ApprovePairing(ctx context.Context, id, userCode string) error {
	if !tunnel.ValidUUID(id) || !pairingUserCodeOK(userCode) {
		return ErrPairing
	}
	body, _ := json.Marshal(map[string]string{"user_code": userCode})
	response, err := a.Fetch(ctx, "/oauth/pairing/"+id+"/approve", RequestOptions{Method: http.MethodPost, Body: body, NoRedirect: true})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 4<<10))
	var raw struct {
		Status string `json:"status"`
	}
	if err != nil || json.Unmarshal(data, &raw) != nil || raw.Status != "approved" {
		return ErrPairing
	}
	return nil
}

func pairingSecretOK(value string) bool {
	if len(value) < 43 || len(value) > 128 {
		return false
	}
	for _, r := range value {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

func pairingUserCodeOK(value string) bool {
	if len(value) != 9 || value[4] != '-' {
		return false
	}
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	for i, r := range value {
		if i == 4 {
			continue
		}
		if !strings.ContainsRune(alphabet, r) {
			return false
		}
	}
	return true
}
