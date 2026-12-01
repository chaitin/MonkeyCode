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
		name   string
		stored []byte
		want   Policy
	}{
		{"未配置", nil, defaults}, {"客户端策略", b, configured}, {"损坏的配置不能按允许处理", []byte(`{}`), nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Effective(tc.stored)
			if (err != nil) != (tc.want == nil) || !maps.Equal(got, tc.want) {
				t.Fatal(got, err)
			}
		})
	}
}
