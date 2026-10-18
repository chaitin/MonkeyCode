// [INPUT]: 依赖与 TypeScript 共享的设备 JSON 样例以及 Go 解析器。
// [OUTPUT]: 验证跨语言目标规则与原始 JSON 的严格输入边界。
// [POS]: 设备协议的行为回归，样例来源位于 packages/contract/vectors。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package device

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSharedDeviceVectors(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contract", "vectors", "devices.json"))
	if err != nil {
		t.Fatal(err)
	}
	var samples []struct {
		Name  string          `json:"name"`
		Kind  string          `json:"kind"`
		Input json.RawMessage `json:"input"`
		Valid bool            `json:"valid"`
	}
	if err := json.Unmarshal(data, &samples); err != nil {
		t.Fatal(err)
	}
	for _, sample := range samples {
		t.Run(sample.Name, func(t *testing.T) {
			var err error
			switch sample.Kind {
			case "identity":
				_, err = ParseIdentity(sample.Input)
			case "target":
				_, err = ParseTarget(sample.Input)
			case "file":
				_, err = ParseFileRef(sample.Input)
			default:
				t.Fatal("unknown sample kind", sample.Kind)
			}
			if (err == nil) != sample.Valid {
				t.Fatalf("valid=%v: %v", sample.Valid, err)
			}
		})
	}
}
func TestIdentityRejectsAmbiguousJSON(t *testing.T) {
	const fields = `"serverId":"11111111-1111-4111-8111-111111111111","userId":"22222222-2222-4222-8222-222222222222","machineId":"ABCDEFAB-ABCD-4ABC-8ABC-ABCDEFABCDEF"`
	valid := "{" + fields + "}"
	for _, bad := range []string{"{" + fields + `,"machineId":"33333333-3333-4333-8333-333333333333"}`, strings.Replace(valid, "serverId", "ServerId", 1), valid + valid} {
		if _, err := ParseIdentity([]byte(bad)); err == nil {
			t.Fatal("accepted ambiguous JSON", bad)
		}
	}
	id, err := ParseIdentity([]byte(valid))
	if err != nil {
		t.Fatal(err)
	}
	key, err := id.Key()
	if err != nil || key != `["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222","abcdefab-abcd-4abc-8abc-abcdefabcdef"]` {
		t.Fatalf("key=%s, err=%v", key, err)
	}
}
func TestStringUnicode(t *testing.T) {
	for _, raw := range []string{`"\ud83d\ude00"`, `"\\ud800"`, `"�"`, `"中文"`} {
		if _, err := strictString([]byte(raw)); err != nil {
			t.Fatalf("valid string %s: %v", raw, err)
		}
	}
	for _, raw := range []string{`"\ud800"`, `"\udc00"`, `"\ud800\u0041"`, `"\ud800x"`, `null`, `"\uZZZZ"`} {
		if _, err := strictString([]byte(raw)); err == nil {
			t.Fatalf("invalid string accepted: %s", raw)
		}
	}
}
