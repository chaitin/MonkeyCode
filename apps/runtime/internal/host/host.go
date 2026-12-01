/**
 * [INPUT]: 依赖stdin JSON 与凭据、设备数据类型。
 * [OUTPUT]: 提供宿主启动握手与 ready 消息。
 * [POS]: 桌面宿主到 runtime 的启动边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
	"sync/atomic"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
)

// Init 是宿主在 stdin 上给出的启动参数；字段名与 TS 阶段 HostLink 的 init 一致，Go 阶段多了 token。
type Init struct {
	BotToken       string           `json:"botToken,omitempty"`
	BotProjectRoot string           `json:"botProjectRoot,omitempty"`
	MachineID      string           `json:"machineId"`
	Device         reporting.Device `json:"device"`
	ServerURL      string           `json:"serverUrl"`
	UserID         string           `json:"userId"`
	DeviceName     string           `json:"deviceName"`
	DataKey        string           `json:"dataKey"`
	Token          string           `json:"token"`
	ClientVersion  string           `json:"clientVersion"`
	Platform       string           `json:"platform"`
	WebOrigin      string           `json:"webOrigin"`
	Credentials    json.RawMessage  `json:"credentials"`
}

// DataKeyBytes 解出 32 字节的数据密钥。
func (i *Init) DataKeyBytes() ([]byte, error) {
	key, err := base64.StdEncoding.DecodeString(i.DataKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("missing profile data key")
	}
	return key, nil
}

// NewReader 给 stdin 套一个行读取器：init 之后还要读别的行（login 的 save）时，所有行都得经同一个缓冲，
// 否则第一次读把后面的行一起吞进缓冲就丢了。
func NewReader(r io.Reader) *bufio.Reader {
	return bufio.NewReaderSize(r, 1<<20)
}

// ReadLine 读一行 JSON 消息；EOF 时返回 io.EOF。
func ReadLine(reader *bufio.Reader) ([]byte, error) {
	line, err := reader.ReadBytes('\n')
	if err != nil && (err != io.EOF || len(line) == 0) {
		return nil, err
	}
	return line, nil
}

// readInitLine 读 stdin 的第一行 init 消息，不校验字段。
func readInitLine(reader *bufio.Reader) (*Init, error) {
	line, err := ReadLine(reader)
	if err != nil {
		return nil, fmt.Errorf("read init: %w", err)
	}
	var message struct {
		Type               string `json:"type"`
		ScheduleBackground bool   `json:"scheduleBackground"`
		Init
	}
	if err := json.Unmarshal(line, &message); err != nil {
		// 解析错误会带上出错位置附近的字符，而这一行里有密钥：只说不是 JSON
		return nil, errors.New("init is not JSON")
	}
	if message.Type != "init" {
		return nil, fmt.Errorf("expected init, got %q", message.Type)
	}
	// 不把旧宿主的后台启动请求误当成有窗口权限的前台进程。
	if message.ScheduleBackground {
		return nil, errors.New("background account startup is not supported")
	}
	init := message.Init
	return &init, nil
}

// ReadKeyInit 是 logout 用的精简握手：stdin 第一行 {"type":"init","dataKey":…}，只要数据密钥；
// 密钥同样不走参数与环境变量。
func ReadKeyInit(r io.Reader) (*Init, error) {
	init, err := readInitLine(NewReader(r))
	if err != nil {
		return nil, err
	}
	if _, err := init.DataKeyBytes(); err != nil {
		return nil, err
	}
	return init, nil
}

// ReadLoginInit 读 login 的 init 行：数据密钥可以没有（宿主在知道登录的是谁之后再经 save 行给），有就必须是 32 字节。
func ReadLoginInit(reader *bufio.Reader) (*Init, error) {
	init, err := readInitLine(reader)
	if err != nil {
		return nil, err
	}
	if init.DataKey != "" {
		if _, err := init.DataKeyBytes(); err != nil {
			return nil, err
		}
	}
	return init, nil
}

// Save 是 login 在报出用户之后等宿主给的落盘指令：profile 目录与数据密钥。
type Save struct {
	ProfileDir string `json:"profileDir"`
	DataKey    string `json:"dataKey"`
}

// ParseSave 解析 {"type":"save","profileDir":…,"dataKey":…}。
func ParseSave(line []byte) (*Save, error) {
	var message struct {
		Type string `json:"type"`
		Save
	}
	if err := json.Unmarshal(line, &message); err != nil {
		return nil, errors.New("save is not JSON")
	}
	if message.Type != "save" {
		return nil, fmt.Errorf("expected save, got %q", message.Type)
	}
	if message.ProfileDir == "" {
		return nil, errors.New("save has no profileDir")
	}
	key, err := base64.StdEncoding.DecodeString(message.DataKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("save has no usable data key")
	}
	save := message.Save
	return &save, nil
}

// DataKeyBytes 解出 32 字节的数据密钥。
func (s *Save) DataKeyBytes() []byte {
	key, _ := base64.StdEncoding.DecodeString(s.DataKey)
	return key
}

// ReadInit 读 stdin 的第一行；不是 init 消息时报错。
func ReadInit(r io.Reader) (*Init, error) {
	reader, ok := r.(*bufio.Reader)
	if !ok {
		reader = NewReader(r)
	}
	parsed, err := readInitLine(reader)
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

// 后续时区消息和 init 共用管道。旧桌面不发消息时沿用握手值，EOF 仍表示宿主退出。
type DeviceZone struct{ value atomic.Pointer[string] }

func (z *DeviceZone) Set(name string) {
	if name == "" || name == "Local" {
		return
	}
	if _, err := time.LoadLocation(name); err == nil {
		z.value.Store(&name)
	}
}

func (z *DeviceZone) Name() string {
	if p := z.value.Load(); p != nil {
		return *p
	}
	return ""
}

func (z *DeviceZone) ReadUpdates(reader *bufio.Reader) {
	for {
		line, err := ReadLine(reader)
		if err != nil {
			return
		}
		var msg struct{ Type, Timezone string }
		if json.Unmarshal(line, &msg) == nil && msg.Type == "timezone" {
			z.Set(msg.Timezone)
		}
	}
}

// WriteReady 在 stdout 上报出本机 HTTP 面的端口。credentials 非空时一并报出 init 交来的凭据有没有落盘（"saved" / "unsaved"）：
// 宿主只在 saved 时才删掉自己那份旧副本，不然唯一能持久恢复登录的副本就没了。
func WriteReady(w io.Writer, version string, port int, credentials string) error {
	event := map[string]any{"event": "ready", "version": version, "port": port}
	if credentials != "" {
		event["credentials"] = credentials
	}
	line, err := json.Marshal(event)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, "%s\n", line)
	return err
}
