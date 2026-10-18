// [INPUT]: 依赖严格 JSON 解码、UUID 字符串和工作区相对路径规则。
// [OUTPUT]: 提供 Identity、Target、FileRef 及对应解析和缓存键函数。
// [POS]: Go 与 TypeScript 共用的设备作用域边界；标识校验不授予访问权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package device

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

var (
	ErrInvalidTarget = errors.New("invalid_device_target")
	ErrInvalidFile   = errors.New("invalid_device_file_ref")
	uuidPattern      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	sessionPattern   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
)

type Identity struct {
	ServerID  string `json:"serverId"`
	UserID    string `json:"userId"`
	MachineID string `json:"machineId"`
}
type Target struct {
	Identity
	Transport string `json:"transport"`
	Name      string `json:"name"`
}
type FileRef struct {
	Identity
	SessionID string `json:"sessionId"`
	Path      string `json:"path"`
}

func (id Identity) Normalized() (Identity, error) {
	if !uuidPattern.MatchString(id.ServerID) || !uuidPattern.MatchString(id.UserID) || !uuidPattern.MatchString(id.MachineID) {
		return Identity{}, ErrInvalidTarget
	}
	return Identity{strings.ToLower(id.ServerID), strings.ToLower(id.UserID), strings.ToLower(id.MachineID)}, nil
}
func (id Identity) Key() (string, error) {
	id, err := id.Normalized()
	if err != nil {
		return "", err
	}
	data, _ := json.Marshal([]string{id.ServerID, id.UserID, id.MachineID})
	return string(data), nil
}
func ParseIdentity(data []byte) (Identity, error) {
	fields, err := object(data, "serverId", "userId", "machineId")
	if err != nil {
		return Identity{}, ErrInvalidTarget
	}
	return identityFields(fields)
}
func identityFields(fields map[string]string) (Identity, error) {
	return (Identity{fields["serverId"], fields["userId"], fields["machineId"]}).Normalized()
}
func validText(value string, max int) bool {
	if value == "" || len(value) > 4*max || !utf8.ValidString(value) || utf8.RuneCountInString(value) > max {
		return false
	}
	for _, r := range value {
		if r < 32 || r == 127 {
			return false
		}
	}
	return true
}
func ParseTarget(data []byte) (Target, error) {
	fields, err := object(data, "serverId", "userId", "machineId", "transport", "name")
	if err != nil {
		return Target{}, ErrInvalidTarget
	}
	id, err := identityFields(fields)
	if err != nil || (fields["transport"] != "local" && fields["transport"] != "relay") || !validText(fields["name"], 128) {
		return Target{}, ErrInvalidTarget
	}
	return Target{Identity: id, Transport: fields["transport"], Name: fields["name"]}, nil
}
func ParseFileRef(data []byte) (FileRef, error) {
	fields, err := object(data, "serverId", "userId", "machineId", "sessionId", "path")
	if err != nil {
		return FileRef{}, ErrInvalidFile
	}
	id, err := identityFields(fields)
	if err != nil || !sessionPattern.MatchString(fields["sessionId"]) || !validPath(fields["path"]) {
		return FileRef{}, ErrInvalidFile
	}
	return FileRef{Identity: id, SessionID: fields["sessionId"], Path: fields["path"]}, nil
}
func validPath(path string) bool {
	if !validText(path, 4096) || strings.Contains(path, `\`) {
		return false
	}
	if len(path) >= 2 && path[1] == ':' && ((path[0] >= 'a' && path[0] <= 'z') || (path[0] >= 'A' && path[0] <= 'Z')) {
		return false
	}
	for _, part := range strings.Split(path, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return true
}
