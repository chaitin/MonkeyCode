package expertflow

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDisconnectedCycleRemainsRepairable(t *testing.T) {
	step := func(id, target string) Step {
		return Step{ID: id, Name: id, Instructions: id, Exits: []Exit{{"完成", target}}}
	}
	routes := []Route{{ID: "review", Name: "核验", Steps: []Step{step("entry", "completed"), step("isolated", "retry"), step("retry", "isolated")}}}
	raw, _ := json.Marshal(routes)
	if _, err := Parse(string(raw)); err == nil || !strings.Contains(err.Error(), "isolated") {
		t.Fatal(err)
	}
	role, old, err := Split("角色" + Marker + string(raw))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Join(role, old); err == nil {
		t.Fatal("不得写回不可达环")
	}
	old[0].Steps[0].Exits = append(old[0].Steps[0].Exits, Exit{"复核", "isolated"})
	if _, err = Join(role, old); err != nil {
		t.Fatal(err)
	}
}
