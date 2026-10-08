// Package host 是 runtime 与宿主（Electron main 或契约套件）之间的启动握手：
// stdin 的第一行是 init（启动参数、profile 数据密钥、本机 HTTP 面的 token），
// stdout 的状态行 {"event":"ready","version":…,"port":…} 只带端口。密钥与 token 不走环境变量、不落盘、不进日志。
package host

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

// Init 是宿主在 stdin 上给出的启动参数；字段名与 TS 阶段 HostLink 的 init 一致，Go 阶段多了 token。
type Init struct {
	ServerURL     string          `json:"serverUrl"`
	UserID        string          `json:"userId"`
	DeviceName    string          `json:"deviceName"`
	DataKey       string          `json:"dataKey"`
	Token         string          `json:"token"`
	ClientVersion string          `json:"clientVersion"`
	Platform      string          `json:"platform"`
	WebOrigin     string          `json:"webOrigin"`
	Credentials   json.RawMessage `json:"credentials"`
}

// DataKeyBytes 解出 32 字节的数据密钥。
func (i *Init) DataKeyBytes() ([]byte, error) {
	key, err := base64.StdEncoding.DecodeString(i.DataKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("missing profile data key")
	}
	return key, nil
}

// readInitLine 读 stdin 的第一行 init 消息，不校验字段。
func readInitLine(r io.Reader) (*Init, error) {
	reader := bufio.NewReaderSize(r, 1<<20)
	line, err := reader.ReadBytes('\n')
	if err != nil && (err != io.EOF || len(line) == 0) {
		return nil, fmt.Errorf("read init: %w", err)
	}
	var message struct {
		Type string `json:"type"`
		Init
	}
	if err := json.Unmarshal(line, &message); err != nil {
		return nil, fmt.Errorf("init is not JSON: %w", err)
	}
	if message.Type != "init" {
		return nil, fmt.Errorf("expected init, got %q", message.Type)
	}
	init := message.Init
	return &init, nil
}

// ReadKeyInit 是 login / logout 用的精简握手：stdin 第一行 {"type":"init","dataKey":…}，只要数据密钥；
// 密钥同样不走参数与环境变量。
func ReadKeyInit(r io.Reader) (*Init, error) {
	init, err := readInitLine(r)
	if err != nil {
		return nil, err
	}
	if _, err := init.DataKeyBytes(); err != nil {
		return nil, err
	}
	return init, nil
}

// ReadInit 读 stdin 的第一行；不是 init 消息时报错。
func ReadInit(r io.Reader) (*Init, error) {
	parsed, err := readInitLine(r)
	if err != nil {
		return nil, err
	}
	init := *parsed
	if init.ServerURL != "" {
		normalized, err := identity.NormalizeServerURL(init.ServerURL)
		if err != nil {
			return nil, fmt.Errorf("init serverUrl: %w", err)
		}
		init.ServerURL = normalized
	}
	if init.DeviceName == "" {
		init.DeviceName = "desktop"
	}
	if init.ClientVersion == "" {
		init.ClientVersion = "unknown"
	}
	if init.Platform == "" {
		init.Platform = "desktop"
	}
	if init.Token == "" {
		return nil, errors.New("init has no token")
	}
	return &init, nil
}

// WriteReady 在 stdout 上报出本机 HTTP 面的端口。
func WriteReady(w io.Writer, version string, port int) error {
	line, err := json.Marshal(map[string]any{"event": "ready", "version": version, "port": port})
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, "%s\n", line)
	return err
}
