// [INPUT]: 依赖资源选择的形状（ResourcePreferences）。
// [OUTPUT]: 提供服务端连接器在资源选择里的键，以及把旧版按服务名记的连接器选择迁到新键的函数。
// [POS]: 连接器的持久化身份；引擎服务名由会话层派生，不进入持久化数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"math/big"
	"regexp"
	"strings"
	"sync"
)

const connectorKeyPrefix = "server/"

// ConnectorServerKey 是服务端连接器在资源选择里的身份：tool_states 的键与 mcp_tool 变化的 server。
// 本机 MCP 的名字不能含斜杠，两者不会混淆。
func ConnectorServerKey(id string) string { return connectorKeyPrefix + id }

// ConnectorEnabledKey 是服务端连接器在 enabled 里的键。
func ConnectorEnabledKey(id string) string { return "mcp/" + ConnectorServerKey(id) }

// ConnectorIDOfKey 从服务键取出连接器 ID；本机 MCP 与宿主能力的键返回 false。
func ConnectorIDOfKey(key string) (string, bool) {
	id, ok := strings.CutPrefix(key, connectorKeyPrefix)
	return id, ok && id != ""
}

// legacyConnectorName 是旧版连接器的引擎服务名：c + id 去掉横线后按 36 进制。旧版拿它同时当选择的键，只用于迁移。
func legacyConnectorName(id string) string {
	if cached, ok := legacyNames.Load(id); ok {
		return cached.(string)
	}
	n := new(big.Int)
	n.SetString(strings.ReplaceAll(id, "-", ""), 16)
	name := "c" + n.Text(36)
	legacyNames.Store(id, name)
	return name
}

// legacyNames 缓存连接器 ID 的旧服务名：迁移挂在每次读选择的路径上，同一批 ID 会反复出现。
var legacyNames sync.Map

// legacyShape 是旧服务名的形状（128 位按 36 进制最多 25 位）；选择里没有这种键就不用迁移。
var legacyShape = regexp.MustCompile(`^c[0-9a-z]{1,25}$`)

func hasLegacyKeys(p ResourcePreferences) bool {
	for key := range p.Enabled {
		if name, ok := strings.CutPrefix(key, "mcp/"); ok && legacyShape.MatchString(name) {
			return true
		}
	}
	for key := range p.ToolStates {
		if legacyShape.MatchString(key) {
			return true
		}
	}
	return false
}

// MigrateConnectorKeys 把按旧服务名记的连接器选择改记到服务键下，返回迁移后的副本与是否有改动。
// 只处理 ids 里的连接器：旧名由 ID 正向算出，不反解，免得把形似的本机 MCP 名字当成连接器。
// 新旧键都在时以旧键为准：新版每次读出都会迁移并删掉旧键，旧键再出现只能是降级后旧版新写的。
// 认不出的旧键（连接器已删除）原样保留。
func MigrateConnectorKeys(p ResourcePreferences, ids []string) (ResourcePreferences, bool) {
	if !hasLegacyKeys(p) {
		return p, false
	}
	var out ResourcePreferences
	changed := false
	for _, id := range ids {
		if id == "" {
			continue
		}
		legacy := legacyConnectorName(id)
		value, enabled := p.Enabled["mcp/"+legacy]
		states, tools := p.ToolStates[legacy]
		if !enabled && !tools {
			continue
		}
		if !changed {
			out = p.Clone()
			changed = true
		}
		if enabled {
			out.Enabled[ConnectorEnabledKey(id)] = value
			delete(out.Enabled, "mcp/"+legacy)
		}
		if tools {
			out.ToolStates[ConnectorServerKey(id)] = cloneBoolMap(states)
			delete(out.ToolStates, legacy)
		}
	}
	if !changed {
		return p, false
	}
	return out, true
}

// connectorIDs 是一份选择里能确定的连接器 ID：给定的目录 ID 加上凭证绑定的键（本来就按 ID 存）。
func connectorIDs(p ResourcePreferences, catalog []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, id := range catalog {
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for id := range p.ConnectorBindings {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// MigratePreferences 用目录 ID 和选择自带的绑定 ID 迁移一份选择。
func MigratePreferences(p ResourcePreferences, catalog []string) (ResourcePreferences, bool) {
	return MigrateConnectorKeys(p, connectorIDs(p, catalog))
}
