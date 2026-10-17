// [INPUT]: 依赖标准 Unicode 与字符串操作。
// [OUTPUT]: 提供与 TypeScript 一致的码点计数、截断、排序和空白规则。
// [POS]: runtime 跨语言文本契约；由共享向量验证一致性。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// Package text 是跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定），
// 与 packages/protocol/src/text.ts 逐条对应：长度与截断按码点，排序按码点序，空白按 JS 正则 \s 的字符集。
// 测试向量在 packages/contract/vectors/text.json。
package text

import (
	"strings"
	"unicode/utf8"
)

// CodePointLength 是码点数。
func CodePointLength(s string) int { return utf8.RuneCountInString(s) }

// TruncateCodePoints 保留前 max 个码点。
func TruncateCodePoints(s string, max int) string {
	if max <= 0 {
		return ""
	}
	count := 0
	for i := range s {
		if count == max {
			return s[:i]
		}
		count++
	}
	return s
}

// TailCodePoints 保留末尾 max 个码点。
func TailCodePoints(s string, max int) string {
	if max <= 0 {
		return ""
	}
	count := 0
	for i := len(s); i > 0; {
		_, size := utf8.DecodeLastRuneInString(s[:i])
		i -= size
		count++
		if count == max {
			return s[i:]
		}
	}
	return s
}

// CompareCodePoints 按码点序比较；UTF-8 的字节序与码点序一致。
func CompareCodePoints(a, b string) int { return strings.Compare(a, b) }

// CompareNames 给人看的名称排序：先不分 ASCII 大小写，再按原文码点序。
func CompareNames(a, b string) int {
	if c := strings.Compare(asciiLower(a), asciiLower(b)); c != 0 {
		return c
	}
	return strings.Compare(a, b)
}

func asciiLower(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + 32
		}
		return r
	}, s)
}

// IsWhitespace 是 JS 正则 \s 与 String.prototype.trim 认的空白。
func IsWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0x00a0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// CollapseWhitespace 把连续空白折成一个空格并去掉首尾空白。
func CollapseWhitespace(s string) string {
	var out strings.Builder
	out.Grow(len(s))
	space := false
	for _, r := range s {
		if IsWhitespace(r) {
			space = true
			continue
		}
		if space && out.Len() > 0 {
			out.WriteByte(' ')
		}
		space = false
		out.WriteRune(r)
	}
	return out.String()
}

// Trim 去掉首尾的 JS 空白。
func Trim(s string) string { return strings.TrimFunc(s, IsWhitespace) }
