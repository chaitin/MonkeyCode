// [INPUT]: 依赖有界 JSON 字节与明确的字段白名单。
// [OUTPUT]: 提供拒绝重复字段、大小写别名和无效 Unicode 的字符串对象解码。
// [POS]: 设备目标与文件引用的输入边界，避免 Go 默认宽松解码与浏览器规则不同。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package device

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"unicode/utf8"
)

const maxObjectBytes = 64 * 1024

var errObject = errors.New("invalid device object")

// object 仅用于所有字段均为字符串且必填的设备标识对象。
func object(data []byte, names ...string) (map[string]string, error) {
	if len(data) > maxObjectBytes || !utf8.Valid(data) {
		return nil, errObject
	}
	allowed := make(map[string]bool, len(names))
	for _, name := range names {
		allowed[name] = true
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return nil, errObject
	}
	fields := make(map[string]string, len(names))
	for decoder.More() {
		key, err := decoder.Token()
		name, ok := key.(string)
		if err != nil || !ok || !allowed[name] {
			return nil, errObject
		}
		if _, exists := fields[name]; exists {
			return nil, errObject
		}
		var raw json.RawMessage
		if err := decoder.Decode(&raw); err != nil {
			return nil, errObject
		}
		value, err := strictString(raw)
		if err != nil {
			return nil, err
		}
		fields[name] = value
	}
	if end, err := decoder.Token(); err != nil || end != json.Delim('}') || len(fields) != len(names) {
		return nil, errObject
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errObject
	}
	return fields, nil
}

// encoding/json 会把未配对的 UTF-16 转成替换字符；在此之前明确拒绝，保留合法替换字符本身。
func strictString(raw []byte) (string, error) {
	var value string
	if len(raw) < 2 || raw[0] != '"' || json.Unmarshal(raw, &value) != nil {
		return "", errObject
	}
	for i := 1; i < len(raw)-1; i++ {
		if raw[i] != '\\' {
			continue
		}
		i++
		if raw[i] != 'u' {
			continue
		}
		code, _ := strconv.ParseUint(string(raw[i+1:i+5]), 16, 16)
		i += 4
		if code >= 0xdc00 && code <= 0xdfff {
			return "", errObject
		}
		if code < 0xd800 || code > 0xdbff {
			continue
		}
		if i+6 >= len(raw) || raw[i+1] != '\\' || raw[i+2] != 'u' {
			return "", errObject
		}
		low, err := strconv.ParseUint(string(raw[i+3:i+7]), 16, 16)
		if err != nil || low < 0xdc00 || low > 0xdfff {
			return "", errObject
		}
		i += 6
	}
	return value, nil
}
