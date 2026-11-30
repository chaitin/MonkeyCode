package memberpolicy

import (
	"encoding/json"
	"maps"
	"testing"
)

func TestEffectiveMemberPolicy(t *testing.T) {
	defaults := Default()
	configured := Default()
	configured["model"] = Modes{"approval", "deny"}
	b, err := json.Marshal(configured)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, role string
		stored     []byte
		want       Policy
	}{
		{"未配置", "user", nil, defaults}, {"成员策略", "user", b, configured}, {"超管不受成员策略限制", "admin", b, defaults}, {"损坏的配置不能按允许处理", "user", []byte(`{}`), nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Effective(tc.role, tc.stored)
			if (err != nil) != (tc.want == nil) || !maps.Equal(got, tc.want) {
				t.Fatal(got, err)
			}
		})
	}
}
