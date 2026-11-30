package expertflow

import "testing"

func TestPackageRulesStayOnTheirOwnStep(t *testing.T) {
	p, err := ProjectPackage([]byte(`{"version":2,"write_policies":{"check":{"allow_tools":["Verify"],"block_tools":["Write"],"allow_tool_prefixes":["mcp__audit__"]}},"routes":[{"id":"route","steps":[{"id":"one","skills":["核验"],"write_policy":"check","tool_limits":{"Verify":2},"tool_prerequisites":{"Verify":[["Read","attempt:Inspect"],["Lookup"]]},"transitions":{"manual":{"人工放行":"two"},"tools":[{"tool":"Verify","field":"status","equals":"ok","target":"two"}]}},{"id":"two","transitions":{"manual":{"完毕":"completed"}}}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	s := p.Rules["route"]["one"]
	if s.Triggers[1].Tool != "Verify" || s.Triggers[1].Field != "status" || s.Triggers[1].Equals != "ok" || s.Limits["Verify"] != 2 || s.Requires["Verify"][0][1] != "attempt:Inspect" || p.Policies[s.Policy].Block[0] != "Write" || s.Triggers[0].Tool != "" {
		t.Fatalf("工具规则或分支错配: %+v", s)
	}
	if _, ok := p.Rules["route"]["two"]; ok {
		t.Fatal("无工具步骤不应继承上一节点的配置")
	}
	if _, err := Parse(`[{"id":"r","name":"路","rules":{},"steps":[]}]`); err == nil {
		t.Fatal("只读包的字段不能成为可写专家定义")
	}
}
