// Package wtf8 让 Go 字符串承载 JS 字符串里落单的 UTF-16 代理码元。
//
// 引擎（以及假引擎）按 UTF-16 码元切分流式文本，一个表情可能被拆成两段，各自在 JSON 里是一个落单的 \ud83d / \udc4b；
// JS 把两段拼回去就是完整的字符，encoding/json 却把每个落单的代理换成 U+FFFD，拼不回来也写不回去。
// 这里把落单的代理码元映射到第 15 平面私用区（U+F0000 + (码元 − 0xD800)），在 Go 里是合法的 UTF-8，
// 普通的 JSON 编解码与码点计数都照常工作；拼接时相邻的高低代理合成真正的码点；输出 JSON 时再还原成 \uXXXX。
// 代价是用户文本里真的出现 U+F0000–U+F07FF 会被当成代理：这一段私用区实际没有人用。
package wtf8

import (
	"bytes"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	sentinelBase = 0xF0000
	surrogateMin = 0xD800
	surrogateMax = 0xDFFF
)

func isHigh(code int) bool { return code >= 0xD800 && code <= 0xDBFF }
func isLow(code int) bool  { return code >= 0xDC00 && code <= 0xDFFF }

// 哨兵码点在 UTF-8 里是 F3 B0 80 80 … F3 B0 9F BF
func isSentinel(r rune) bool {
	return r >= sentinelBase && r <= sentinelBase+(surrogateMax-surrogateMin)
}

func hexValue(b []byte) (int, bool) {
	if len(b) < 4 {
		return 0, false
	}
	value, err := strconv.ParseUint(string(b[:4]), 16, 32)
	if err != nil {
		return 0, false
	}
	return int(value), true
}

// Sanitize 把 JSON 文本里落单的 \uD800–\uDFFF 转义换成哨兵码点的 UTF-8 字节；成对的代理原样保留。
func Sanitize(raw []byte) []byte {
	if !bytes.Contains(raw, []byte(`\u`)) && !bytes.Contains(raw, []byte(`\U`)) {
		return raw
	}
	var out []byte
	inString := false
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if !inString {
			if c == '"' {
				inString = true
			}
			if out != nil {
				out = append(out, c)
			}
			continue
		}
		if c == '"' {
			inString = false
			if out != nil {
				out = append(out, c)
			}
			continue
		}
		if c != '\\' || i+1 >= len(raw) {
			if out != nil {
				out = append(out, c)
			}
			continue
		}
		next := raw[i+1]
		if next != 'u' && next != 'U' {
			if out != nil {
				out = append(out, c, next)
			}
			i++
			continue
		}
		code, ok := hexValue(raw[i+2:])
		if !ok || code < surrogateMin || code > surrogateMax {
			if out != nil {
				out = append(out, raw[i:i+2]...)
			}
			i++
			continue
		}
		if isHigh(code) && i+11 < len(raw) && raw[i+6] == '\\' && (raw[i+7] == 'u' || raw[i+7] == 'U') {
			if low, ok := hexValue(raw[i+8:]); ok && isLow(low) {
				if out != nil {
					out = append(out, raw[i:i+12]...)
				}
				i += 11
				continue
			}
		}
		if out == nil {
			out = make([]byte, 0, len(raw)+8)
			out = append(out, raw[:i]...)
		}
		out = utf8.AppendRune(out, rune(sentinelBase+(code-surrogateMin)))
		i += 5
	}
	if out == nil {
		return raw
	}
	return out
}

// Restore 把输出 JSON 里的哨兵码点还原成小写的 \uXXXX 转义（与 JSON.stringify 对落单代理的写法一致）。
func Restore(out []byte) []byte {
	if !bytes.Contains(out, []byte{0xF3, 0xB0}) {
		return out
	}
	var result []byte
	for i := 0; i < len(out); {
		r, size := utf8.DecodeRune(out[i:])
		if isSentinel(r) {
			if result == nil {
				result = make([]byte, 0, len(out)+8)
				result = append(result, out[:i]...)
			}
			result = append(result, `\u`...)
			result = append(result, strconv.FormatInt(int64(surrogateMin+(int(r)-sentinelBase)), 16)...)
		} else if result != nil {
			result = append(result, out[i:i+size]...)
		}
		i += size
	}
	if result == nil {
		return out
	}
	return result
}

// Join 拼接两段文本；边界上相邻的高低代理哨兵合成真正的码点。
func Join(a, b string) string {
	if a == "" || b == "" {
		return a + b
	}
	last, lastSize := utf8.DecodeLastRuneInString(a)
	first, firstSize := utf8.DecodeRuneInString(b)
	if isSentinel(last) && isSentinel(first) {
		high := int(last) - sentinelBase + surrogateMin
		low := int(first) - sentinelBase + surrogateMin
		if isHigh(high) && isLow(low) {
			combined := rune(0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00))
			var out strings.Builder
			out.Grow(len(a) + len(b))
			out.WriteString(a[:len(a)-lastSize])
			out.WriteRune(combined)
			out.WriteString(b[firstSize:])
			return out.String()
		}
	}
	return a + b
}
