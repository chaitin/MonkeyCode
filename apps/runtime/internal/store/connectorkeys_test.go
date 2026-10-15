// [INPUT]: 依赖连接器服务键、旧服务名迁移与本机偏好读写。
// [OUTPUT]: 验证旧版按服务名记的连接器选择按已知 ID 精确迁到服务键，新旧并存时旧键优先，认不出的旧键不动，迁移后写回 prefs.json。
// [POS]: 连接器选择持久化身份的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"testing"
)

const (
	keptConnector  = "061374c2-09a3-41e2-aea3-d41f98e18e96"
	otherConnector = "11111111-1111-4111-8111-111111111111"
)

func TestLegacyConnectorNameMatchesOldEncoding(t *testing.T) {
	// 用户反馈里这个连接器在引擎里的旧名字
	if got := legacyConnectorName(keptConnector); got != "ccy6t9i7xwzqradlmo4kl8txy" {
		t.Fatalf("legacy name changed: %s", got)
	}
}

func TestMigrateConnectorKeysMovesLegacyChoices(t *testing.T) {
	legacy := legacyConnectorName(keptConnector)
	other := legacyConnectorName(otherConnector)
	prefs := ResourcePreferences{
		Enabled: map[string]bool{"mcp/" + legacy: false, "mcp/fs": true, "mcp/" + other: true, ConnectorEnabledKey(otherConnector): false},
		ToolStates: map[string]map[string]bool{
			legacy: {"search": false},
			"fs":   {"write_file": false},
		},
		ConnectorBindings: map[string]string{},
	}
	migrated, changed := MigrateConnectorKeys(prefs, []string{keptConnector, otherConnector})
	if !changed {
		t.Fatal("legacy keys must be migrated")
	}
	if value, set := migrated.Enabled[ConnectorEnabledKey(keptConnector)]; !set || value {
		t.Fatalf("explicit off must survive the move: %v", migrated.Enabled)
	}
	if !migrated.Enabled[ConnectorEnabledKey(otherConnector)] {
		t.Fatalf("a legacy key next to a new one was written by an older version after downgrading, so it wins: %v", migrated.Enabled)
	}
	if _, left := migrated.Enabled["mcp/"+legacy]; left {
		t.Fatalf("legacy key must be removed: %v", migrated.Enabled)
	}
	if _, left := migrated.Enabled["mcp/"+other]; left {
		t.Fatalf("legacy key must be removed after the move: %v", migrated.Enabled)
	}
	if migrated.ToolStates[ConnectorServerKey(keptConnector)]["search"] != false || migrated.ToolStates[ConnectorServerKey(keptConnector)] == nil {
		t.Fatalf("tool states must move to the server key: %v", migrated.ToolStates)
	}
	if !migrated.Enabled["mcp/fs"] || migrated.ToolStates["fs"]["write_file"] {
		t.Fatalf("local MCP choices must not be touched: %v %v", migrated.Enabled, migrated.ToolStates)
	}
	if _, set := prefs.Enabled[ConnectorEnabledKey(keptConnector)]; set {
		t.Fatal("migration must not mutate its input")
	}
	again, changed := MigrateConnectorKeys(migrated, []string{keptConnector, otherConnector})
	if changed || len(again.Enabled) != len(migrated.Enabled) {
		t.Fatal("migration must be idempotent")
	}
}

func TestMigrateConnectorKeysLeavesUnknownLegacyKeys(t *testing.T) {
	// 已删除的连接器不在已知 ID 里：认不出就不动，形似旧名的本机名字也不会被误迁
	legacy := legacyConnectorName(keptConnector)
	prefs := ResourcePreferences{Enabled: map[string]bool{"mcp/" + legacy: true, "mcp/cloudflaredocs": true}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	if _, changed := MigrateConnectorKeys(prefs, []string{otherConnector}); changed {
		t.Fatal("unknown legacy keys must be left alone")
	}
	// 绑定本来就按 ID 存：没有目录也能认出绑定过凭证的连接器
	prefs.ConnectorBindings[keptConnector] = otherConnector
	migrated, changed := MigratePreferences(prefs, nil)
	if !changed || !migrated.Enabled[ConnectorEnabledKey(keptConnector)] || !migrated.Enabled["mcp/cloudflaredocs"] {
		t.Fatalf("bound connector must be migrated without a catalog: %v", migrated.Enabled)
	}
}

func TestResourcePreferencesMigratesAndWritesBack(t *testing.T) {
	profile := t.TempDir()
	local := NewLocalConfig(profile, make([]byte, 32), true)
	legacy := legacyConnectorName(keptConnector)
	stored := ResourcePreferences{Enabled: map[string]bool{"mcp/" + legacy: false}, ToolStates: map[string]map[string]bool{legacy: {"search": false}}, ConnectorBindings: map[string]string{}}
	if _, err := local.SetResourcePreferences(stored); err != nil {
		t.Fatal(err)
	}
	// 目录还没就绪：认不出就原样返回，不写
	if got := local.ResourcePreferences(); got.Enabled["mcp/"+legacy] != false || len(got.Enabled) != 1 {
		t.Fatalf("without connector IDs the stored choices stay as they are: %v", got.Enabled)
	}
	local.SetConnectorIDs(func() []string { return []string{keptConnector} })
	got := local.ResourcePreferences()
	if value, set := got.Enabled[ConnectorEnabledKey(keptConnector)]; !set || value {
		t.Fatalf("legacy choice must be read under the new key: %v", got.Enabled)
	}
	// 写回之后，不知道目录的读者也看到新键
	fresh := NewLocalConfig(profile, make([]byte, 32), true).ResourcePreferences()
	if _, set := fresh.Enabled[ConnectorEnabledKey(keptConnector)]; !set || fresh.ToolStates[ConnectorServerKey(keptConnector)] == nil {
		t.Fatalf("migration must be written back: %v %v", fresh.Enabled, fresh.ToolStates)
	}
	if _, left := fresh.Enabled["mcp/"+legacy]; left {
		t.Fatalf("legacy key must be gone on disk: %v", fresh.Enabled)
	}
}

func TestConnectorCredentialChangeUsesServerKey(t *testing.T) {
	previous := ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{ConnectorServerKey(keptConnector): {"search": false}}, ConnectorBindings: map[string]string{}}
	next, err := ChangeResourcePreferences(previous, PreferenceChange{Kind: "connector_credential", ConnectorID: keptConnector, CredentialID: otherConnector})
	if err != nil {
		t.Fatal(err)
	}
	if !next.Enabled[ConnectorEnabledKey(keptConnector)] || next.ConnectorBindings[keptConnector] != otherConnector {
		t.Fatalf("choosing a credential enables the connector under its server key: %v %v", next.Enabled, next.ConnectorBindings)
	}
	if _, kept := next.ToolStates[ConnectorServerKey(keptConnector)]; kept {
		t.Fatalf("switching credentials clears the tool switches of the other credential: %v", next.ToolStates)
	}
	if id, ok := ConnectorIDOfKey(ConnectorServerKey(keptConnector)); !ok || id != keptConnector {
		t.Fatal("server key must round-trip to the connector ID")
	}
	if _, ok := ConnectorIDOfKey("fs"); ok {
		t.Fatal("local names are not connector keys")
	}
}

func TestMigrateConnectorKeysSkipsChoicesWithoutLegacyKeys(t *testing.T) {
	// 迁移挂在每次读选择的路径上：没有旧形状的键时原样返回，不复制也不计算旧名
	prefs := ResourcePreferences{Enabled: map[string]bool{ConnectorEnabledKey(keptConnector): true, "mcp/fs": true, "skill/server/x": true}, ToolStates: map[string]map[string]bool{"fs": {"read": true}}, ConnectorBindings: map[string]string{}}
	migrated, changed := MigrateConnectorKeys(prefs, []string{keptConnector, otherConnector})
	if changed || len(migrated.Enabled) != 3 {
		t.Fatalf("choices without legacy keys are returned as they are: %v", migrated.Enabled)
	}
	migrated.Enabled["probe"] = true
	if !prefs.Enabled["probe"] {
		t.Fatal("the fast path returns the input itself instead of a copy")
	}
}
