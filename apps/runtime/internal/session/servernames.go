// [INPUT]: 依赖本机 MCP 的名字、账号连接器目录的 ID 与目录外解析出的连接器 ID。
// [OUTPUT]: 提供 ServerNames：本机 MCP 与服务端连接器在引擎里的服务名。
// [POS]: 引擎服务名只在这里派生；资源选择按服务键记，不依赖这里的结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// ServerNames 是引擎里的服务名，即模型看到的 mcp__<服务名>__<工具> 前缀。
type ServerNames struct {
	// Local 是本机 MCP 名字 → 服务名
	Local map[string]string
	// Connectors 是连接器 ID → 服务名
	Connectors map[string]string
}

// Connector 是连接器的服务名。表里没有的按同一规则补一个，只避开已占用的名字；组装配置时解析出的连接器
// 都要先传给 assignServerNames 的 extra 一起分配，这个兜底只给零星的查询用，连续调用之间不登记占用。
func (n ServerNames) Connector(id string) string {
	if name, ok := n.Connectors[id]; ok {
		return name
	}
	taken := map[string]bool{}
	for _, name := range n.Local {
		taken[name] = true
	}
	for _, name := range n.Connectors {
		taken[name] = true
	}
	seed := strings.ToLower(id)
	out := map[string]string{}
	assignDerived('c', []string{seed}, taken, out)
	return out[seed]
}

// modelSafe 是各模型协议都接受的工具名字符；服务名与工具名共用这条规则。
var modelSafe = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// readable：只含协议接受的字符、没有连续两个下划线、也不以下划线结尾的本机名字原样使用。
// 结尾的下划线会和分隔符连成 ___，引擎与界面在第一个 __ 处切分时会切错。
// 不按长度派生：能否通过取决于服务名加工具名的总长，只看服务名定不出有意义的上限。
func readable(name string) bool {
	return modelSafe.MatchString(name) && !strings.Contains(name, "__") && !strings.HasSuffix(name, "_")
}

// derivedWidths 是派生名的哈希位数；同一档上撞名的整组进入下一档。
var derivedWidths = []int{6, 8, 12}

// derivedName：前缀字母 + base36(sha256 前 8 字节 mod 36^width)，左补 0；width 为 0 时取 32 位十六进制。
func derivedName(prefix byte, seed string, width int) string {
	sum := sha256.Sum256([]byte(seed))
	if width == 0 {
		return string(prefix) + hex.EncodeToString(sum[:16])
	}
	value := binary.BigEndian.Uint64(sum[:8])
	modulus := uint64(1)
	for range width {
		modulus *= 36
	}
	digits := strconv.FormatUint(value%modulus, 36)
	return string(prefix) + strings.Repeat("0", width-len(digits)) + digits
}

// assignDerived 给 seeds 分配派生名并登记进 taken。同一档上，候选与已占用的名字或其他候选相同的整组进入下一档，
// 结果与 seeds 的顺序无关；12 位仍相撞就取 32 位十六进制。
func assignDerived(prefix byte, seeds []string, taken map[string]bool, out map[string]string) {
	pending := append([]string{}, seeds...)
	sort.Strings(pending)
	for _, width := range append(append([]int{}, derivedWidths...), 0) {
		if len(pending) == 0 {
			return
		}
		candidates := map[string]string{}
		count := map[string]int{}
		for _, seed := range pending {
			name := derivedName(prefix, seed, width)
			candidates[seed] = name
			count[name]++
		}
		var rest []string
		for _, seed := range pending {
			name := candidates[seed]
			if width == 0 || count[name] == 1 && !taken[name] {
				out[seed] = name
				taken[name] = true
			} else {
				rest = append(rest, seed)
			}
		}
		pending = rest
	}
}

// assignServerNames 给本机 MCP 与连接器分配服务名：合规的本机名先占位，再派生不合规的本机名，然后派生目录里的连接器，
// 最后派生目录外、但这次解析出来的连接器（extra）。目录连接器以整个目录为全集，同一账号下各会话的名字一致，
// 目录外的不影响它们；目录外的连接器之间同样整组分配，撞名逐档加长。宿主能力的名字按约定带 - 或 _，不会落进派生名的形状。
func assignServerNames(local []string, catalog []string, extra []string) ServerNames {
	names := ServerNames{Local: map[string]string{}, Connectors: map[string]string{}}
	taken := map[string]bool{}
	var unreadable []string
	for _, name := range local {
		if readable(name) {
			names.Local[name] = name
			taken[name] = true
		} else {
			unreadable = append(unreadable, name)
		}
	}
	assignDerived('l', unreadable, taken, names.Local)
	seen := map[string]bool{}
	for _, group := range [][]string{catalog, extra} {
		var ids []string
		for _, id := range group {
			seed := strings.ToLower(id)
			if id != "" && !seen[seed] {
				seen[seed] = true
				ids = append(ids, seed)
			}
		}
		derived := map[string]string{}
		assignDerived('c', ids, taken, derived)
		for _, id := range group {
			if name, ok := derived[strings.ToLower(id)]; ok {
				names.Connectors[id] = name
			}
		}
	}
	return names
}
