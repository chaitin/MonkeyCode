// [INPUT]: 依赖有界握手字节与固定 Go 消息结构。
// [OUTPUT]: 提供严格 Decode 与有界字符串/整数数组，拒绝字段别名、重复成员、null 和不安全整数。
// [POS]: 握手的原始 JSON 边界，不使用默认解码的字段大小写兼容行为。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"
)

func Decode(data []byte, out any) error {
	value := reflect.ValueOf(out)
	if len(data) > HandshakeLimit || !utf8.Valid(data) || value.Kind() != reflect.Pointer || value.IsNil() {
		return ErrMessage
	}
	value.Elem().SetZero()
	return decode(bytes.TrimSpace(data), value.Elem())
}
func decode(data []byte, v reflect.Value) error {
	if !v.CanSet() {
		return ErrMessage
	}
	if bytes.Equal(data, []byte("null")) || len(data) == 0 {
		return ErrMessage
	}
	if v.Kind() == reflect.Pointer {
		v.Set(reflect.New(v.Type().Elem()))
		return decode(data, v.Elem())
	}
	switch v.Kind() {
	case reflect.Struct:
		return decodeStruct(data, v)
	case reflect.String:
		s, err := strictString(data)
		if err != nil {
			return err
		}
		v.SetString(s)
	case reflect.Bool:
		var b bool
		if json.Unmarshal(data, &b) != nil {
			return ErrMessage
		}
		v.SetBool(b)
	case reflect.Uint64:
		var n float64
		if json.Unmarshal(data, &n) != nil || math.IsNaN(n) || math.IsInf(n, 0) || n < 0 || n > float64(MaxSafeInteger) || math.Trunc(n) != n {
			return ErrMessage
		}
		v.SetUint(uint64(n))
	case reflect.Slice:
		kind := v.Type().Elem().Kind()
		if (kind != reflect.String && kind != reflect.Uint64) || data[0] != '[' {
			return ErrMessage
		}
		var values []json.RawMessage
		if json.Unmarshal(data, &values) != nil || len(values) > 32 {
			return ErrMessage
		}
		out := reflect.MakeSlice(v.Type(), len(values), len(values))
		for i, raw := range values {
			if decode(raw, out.Index(i)) != nil {
				return ErrMessage
			}
		}
		v.Set(out)
	default:
		return ErrMessage
	}
	return nil
}
func decodeStruct(data []byte, v reflect.Value) error {
	d := json.NewDecoder(bytes.NewReader(data))
	start, err := d.Token()
	if err != nil || start != json.Delim('{') {
		return ErrMessage
	}
	fields := map[string]int{}
	required := map[string]bool{}
	for i := 0; i < v.NumField(); i++ {
		tag := v.Type().Field(i).Tag.Get("json")
		name, opts, _ := strings.Cut(tag, ",")
		if name == "" || name == "-" {
			return ErrMessage
		}
		fields[name] = i
		required[name] = !strings.Contains(opts, "omitempty")
	}
	seen := map[string]bool{}
	for d.More() {
		token, err := d.Token()
		name, ok := token.(string)
		index, known := fields[name]
		if err != nil || !ok || !known || seen[name] {
			return ErrMessage
		}
		seen[name] = true
		var raw json.RawMessage
		if d.Decode(&raw) != nil || decode(raw, v.Field(index)) != nil {
			return ErrMessage
		}
	}
	if end, err := d.Token(); err != nil || end != json.Delim('}') {
		return ErrMessage
	}
	if _, err := d.Token(); err != io.EOF {
		return ErrMessage
	}
	for name, required := range required {
		if required && !seen[name] {
			return ErrMessage
		}
	}
	return nil
}
func strictString(data []byte) (string, error) {
	var s string
	if data[0] != '"' || json.Unmarshal(data, &s) != nil {
		return "", ErrMessage
	}
	for i := 1; i < len(data)-1; i++ {
		if data[i] != '\\' {
			continue
		}
		i++
		if data[i] != 'u' {
			continue
		}
		n, _ := strconv.ParseUint(string(data[i+1:i+5]), 16, 16)
		i += 4
		if n >= 0xdc00 && n <= 0xdfff {
			return "", ErrMessage
		}
		if n < 0xd800 || n > 0xdbff {
			continue
		}
		if i+6 >= len(data) || data[i+1] != '\\' || data[i+2] != 'u' {
			return "", ErrMessage
		}
		low, err := strconv.ParseUint(string(data[i+3:i+7]), 16, 16)
		if err != nil || low < 0xdc00 || low > 0xdfff {
			return "", ErrMessage
		}
		i += 6
	}
	return s, nil
}
