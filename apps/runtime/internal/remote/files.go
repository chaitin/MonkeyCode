// [INPUT]: 依赖设备执行密钥、当前 endpoint、签名授时和文件授权契约。
// [OUTPUT]: 为文件业务签发短期链接并再次核对访问权限、范围与期限。
// [POS]: 执行设备的文件授权提供方；公开地址只来自握手及受信任发现。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"crypto/ed25519"
	"errors"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var ErrFileAddress = errors.New("files_unavailable")

func (e *Endpoint) fileBase() (string, error) {
	if e == nil || e.ctx.Err() != nil || e.control == nil || e.opts.Metadata.FilesOrigin == "" {
		return "", ErrFileAddress
	}
	ready := e.control.Ready()
	expected := strings.TrimRight(e.opts.Metadata.FilesOrigin, "/") + "/endpoints/" + e.opts.State.id.MachineID + "/files/"
	if ready.Addresses == nil || ready.Addresses.FilesBase != expected {
		return "", ErrFileAddress
	}
	return expected, nil
}

func (e *Endpoint) Available() bool { _, err := e.fileBase(); return err == nil }

func (e *Endpoint) Link(ctx context.Context, authorization *access.Context, ref device.FileRef, purpose string) (filegrant.Link, error) {
	base, err := e.fileBase()
	if err != nil {
		return filegrant.Link{}, err
	}
	if ref.Identity != e.opts.State.id || authorization == nil || authorization.Issuer() != e.opts.State.server {
		return filegrant.Link{}, access.ErrIdentity
	}
	ctx, cancel := context.WithTimeout(ctx, tunnel.ControlTimeout)
	defer cancel()
	fresh, err := e.leases.Fresh(ctx, authorization, access.FilesRead, e.client.exchange)
	if err != nil {
		return filegrant.Link{}, err
	}
	clock, issued, expires, err := fresh.IssueWindow(filegrant.MaxTTL)
	if err != nil {
		return filegrant.Link{}, err
	}
	remaining := expires.Sub(clock.Time.Add(time.Duration(clock.UncertaintyMS)*time.Millisecond)) / time.Second
	if remaining < 1 {
		return filegrant.Link{}, access.ErrClock
	}
	claims := filegrant.Claims{Auth: fresh.Authority(), SessionID: ref.SessionID, Path: ref.Path, Purpose: purpose, IssuedAt: uint64(issued.UnixMilli()), ExpiresAt: uint64(expires.UnixMilli())}
	token, err := e.opts.State.signFile(claims)
	if err != nil {
		return filegrant.Link{}, err
	}
	if ctx.Err() != nil || e.ctx.Err() != nil || !fresh.Allows(access.FilesRead) {
		return filegrant.Link{}, access.ErrRevoked
	}
	return filegrant.Link{FileRef: ref, URL: base + token + "/" + filegrant.EscapePath(ref.Path), ExpiresAt: expires.UTC().Format(time.RFC3339Nano), ExpiresIn: uint64(remaining)}, nil
}

func (e *Endpoint) Verify(ctx context.Context, authorization *access.Context, token, method, path string) (filegrant.Claims, error) {
	if _, err := e.fileBase(); err != nil {
		return filegrant.Claims{}, err
	}
	if ctx.Err() != nil || authorization == nil || !authorization.Allows(access.FilesRead) || authorization.Issuer() != e.opts.State.server {
		return filegrant.Claims{}, access.ErrPermission
	}
	claims, err := e.opts.State.verifyFile(token)
	if err != nil {
		return filegrant.Claims{}, err
	}
	if claims.Auth.Epoch != authorization.Authority().Epoch {
		return filegrant.Claims{}, filegrant.ErrExpired
	}
	if !claims.Allows(authorization.Authority(), method, path) {
		return filegrant.Claims{}, filegrant.ErrScope
	}
	clock, err := authorization.Clock()
	if err != nil {
		return filegrant.Claims{}, err
	}
	if err := claims.CheckTime(clock.Time); err != nil {
		return filegrant.Claims{}, err
	}
	return claims, nil
}

func (s *State) signFile(claims filegrant.Claims) (string, error) {
	value, err := s.transaction(nil)
	if err != nil {
		return "", err
	}
	if !value.Enabled || value.PendingRevoke {
		return "", ErrDisabled
	}
	if claims.Auth.Identity() != s.id || claims.Auth.GrantVersion != value.GrantVersion {
		return "", ErrIdentity
	}
	return filegrant.Sign(claims, value.privateKey())
}

func (s *State) verifyFile(token string) (filegrant.Claims, error) {
	value, err := s.transaction(nil)
	if err != nil {
		return filegrant.Claims{}, err
	}
	if !value.Enabled || value.PendingRevoke {
		return filegrant.Claims{}, ErrDisabled
	}
	claims, err := filegrant.Verify(token, value.privateKey().Public().(ed25519.PublicKey))
	if err != nil {
		return filegrant.Claims{}, err
	}
	if claims.Auth.Identity() != s.id || claims.Auth.GrantVersion != value.GrantVersion {
		return filegrant.Claims{}, ErrIdentity
	}
	return claims, nil
}
