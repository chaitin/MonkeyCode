package resourceimport

import (
	"fmt"
	"testing"
)

func TestPackageExpertSnapshotsFollowDependencyRelease(t *testing.T) {
	f := newImportTest(t)
	var first string
	for version := 1; version <= 2; version++ {
		content := fmt.Sprintf("规则版本%d", version)
		data := packageFixture(t, func(m *Manifest, files map[string][]byte) {
			m.Version = int64(version)
			m.ReleaseID = fmt.Sprintf("6321da1e-bf59-41a1-9ae9-%012d", version)
			files["agent/rules/demo.json"] = []byte(fmt.Sprintf(`{"slug":"demo-rule","name":"规则","content":%q}`, content))
			archive, err := makeZIP(map[string][]byte{"expert.json": []byte(`{"slug":"demo-expert","name":"专家","prompt_path":"prompt.md","depends_on":{"rules":["demo-rule"]}}`), "prompt.md": []byte("prompt")})
			if err != nil {
				t.Fatal(err)
			}
			files["agent/experts/demo.zip"] = archive
			m.AgentResources.Rules = []Entry{{Type: "rule", Slug: "demo-rule", Name: "规则", Path: "agent/rules/demo.json"}}
			m.AgentResources.Experts = []Entry{{Type: "expert", Slug: "demo-expert", Name: "专家", Path: "agent/experts/demo.zip"}}
		})
		preview := f.post(data, nil, 200)
		f.post(data, &preview, 200)
		var src, dst, got string
		err := f.pool.QueryRow(t.Context(), `SELECT b.resource_id::text,d.id::text,d.content FROM resource_import_bindings b,expert_rules x JOIN rules d ON d.id=x.rule_id AND d.snapshot_expert_id=x.expert_id WHERE b.slug='demo-rule'`).Scan(&src, &dst, &got)
		if err != nil || dst == src || dst == first || got != content {
			t.Fatal(src, dst, got, err)
		}
		if version == 1 {
			first = dst
		}
	}
	var old string
	if err := f.pool.QueryRow(t.Context(), "SELECT content FROM rules WHERE id=$1", first).Scan(&old); err != nil || old != "规则版本1" {
		t.Fatal(old, err)
	}
}
