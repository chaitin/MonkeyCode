// [INPUT]: 依赖 PTY 字节流和上一块的控制序列、UTF-8 边界状态。
// [OUTPUT]: 在解析前拒绝过大的控制字符串、数值参数和组合字符链。
// [POS]: 资源预算防线；不模拟光标、不改写输出，终端语义仍交给 xterm。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package vt

import (
	"unicode"
	"unicode/utf8"
)

type guard struct {
	state                 byte
	kind                  rune
	length, number, marks int
	join                  bool
	utf8                  [utf8.UTFMax]byte
	used                  int
}

func (g *guard) check(data []byte) error {
	for _, b := range data {
		g.utf8[g.used] = b
		g.used++
		for g.used > 0 && utf8.FullRune(g.utf8[:g.used]) {
			r, size := utf8.DecodeRune(g.utf8[:g.used])
			copy(g.utf8[:], g.utf8[size:g.used])
			g.used -= size
			if err := g.accept(r, size); err != nil {
				return err
			}
		}
	}
	return nil
}

func (g *guard) accept(r rune, size int) error {
	if r == 0x18 || r == 0x1a {
		g.state = 0
		return nil
	}
	if g.state != 0 {
		g.length += size
		if g.length > 8192 {
			return ErrProtocol
		}
		switch g.state {
		case 'e':
			if r == '[' {
				g.state, g.number = 'c', 0
			} else if r == ']' || r == 'P' || r == '_' || r == '^' || r == 'X' {
				g.state, g.kind = 's', r
			} else if r < 0x20 || r > 0x2f {
				g.state = 0
			}
		case 'c':
			if r >= '0' && r <= '9' {
				g.number = g.number*10 + int(r-'0')
				if g.number > 65535 {
					return ErrProtocol
				}
			} else {
				g.number = 0
			}
			if r >= 0x40 && r <= 0x7e {
				g.state = 0
			}
		case 's':
			if r == 0x1b {
				g.state = 't'
			} else if r == 0x9c || r == 7 && g.kind == ']' {
				g.state = 0
			}
		case 't':
			if r == '\\' || r == 0x9c {
				g.state = 0
			} else if r != 0x1b {
				g.state = 's'
			}
		}
		return nil
	}
	switch r {
	case 0x1b:
		g.state, g.length = 'e', size
	case 0x9b:
		g.state, g.length, g.number = 'c', size, 0
	case 0x9d:
		g.state, g.length, g.kind = 's', size, ']'
	case 0x90, 0x98, 0x9e, 0x9f:
		g.state, g.length, g.kind = 's', size, 'P'
	}
	if g.state != 0 || r < 0x20 || r >= 0x7f && r <= 0x9f {
		g.marks, g.join = 0, false
		return nil
	}
	mark := unicode.IsMark(r) || r == 0x200d || r >= 0x1f3fb && r <= 0x1f3ff || r >= 0xfe00 && r <= 0xfe0f
	if mark || g.join {
		g.marks++
	} else {
		g.marks = 1
	}
	g.join = r == 0x200d
	if g.marks > 16 {
		return ErrProtocol
	}
	return nil
}
