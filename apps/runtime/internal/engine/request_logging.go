// [INPUT]: 依赖引擎能力、stdio RPC 和 OhMyAgent 的会话日志命名约定。
// [OUTPUT]: SetRequestLogging 切换整个引擎进程的模型请求记录并核对布尔回执；RequestLogPath 定位该会话现存的日志文件。
// [POS]: 本机诊断的引擎适配层，未启动时由 App 保存偏好供启动后恢复。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func (e *OhMyAgent) SetRequestLogging(ctx context.Context, enabled bool) error {
	const method = "system/setRequestLogging"
	e.mu.Lock()
	current, info := e.rpc, e.info
	e.mu.Unlock()
	if current == nil || info == nil {
		return nil
	}
	if !info.Has(method) {
		if !enabled {
			return nil
		}
		return errors.New("引擎不支持模型请求日志，请更新引擎")
	}
	raw, err := current.call(ctx, method, map[string]bool{"enabled": enabled}, "", callOptions{timeout: quickTimeout})
	if err != nil {
		return err
	}
	var reply struct {
		Enabled *bool `json:"enabled"`
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Enabled == nil || *reply.Enabled != enabled {
		return errors.New("引擎未确认模型请求日志开关状态")
	}
	return nil
}

// RequestLogPath 仅定位当前会话的常规文件。引擎会对长 ID 或命中凭据脱敏的 ID 使用摘要名称。
func (e *OhMyAgent) RequestLogPath(sessionID string) (string, error) {
	dir := filepath.Join(e.EngineDir, "logs", "requests")
	info, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("请求日志目录不可用")
	}

	var encoded strings.Builder
	for _, b := range []byte(sessionID) {
		if b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '-' || b == '_' {
			encoded.WriteByte(b)
		} else {
			fmt.Fprintf(&encoded, "%%%02X", b)
		}
	}
	names := []string{fmt.Sprintf("hashed-session-%x.log", sha256.Sum256([]byte(sessionID)))}
	if encoded.Len() <= 160 {
		names = append(names, "session-"+encoded.String()+".log")
	}
	// 凭据变化可能让同一 ID 先后使用两种名称，选择最近记录的文件。
	var latest os.FileInfo
	var path string
	for _, name := range names {
		candidate := filepath.Join(dir, name)
		info, err := os.Lstat(candidate)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		if info.Mode().IsRegular() && (latest == nil || info.ModTime().After(latest.ModTime())) {
			path, latest = candidate, info
		}
	}
	return path, nil
}
