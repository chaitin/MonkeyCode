package memberpolicy

import (
	"encoding/json"
	"errors"
	"slices"
)

const Key = "member_resource_policy"

var Kinds = [...]string{"model", "kb", "skill", "expert", "connector", "rule"}

type Modes struct {
	Write string `json:"write"`
	Share string `json:"share"`
}
type Policy map[string]Modes

func ValidChange(kind, operation, mode string) bool {
	return slices.Contains(Kinds[:], kind) && (operation == "write" || operation == "share") && validMode(mode)
}
func validMode(mode string) bool { return mode == "allow" || mode == "approval" || mode == "deny" }

func Default() Policy {
	p := Policy{}
	for _, k := range Kinds {
		p[k] = Modes{"allow", "allow"}
	}
	return p
}
func Effective(role string, stored []byte) (Policy, error) {
	if role == "admin" || stored == nil {
		return Default(), nil
	}
	return Parse(stored)
}

func Parse(b []byte) (Policy, error) {
	var p Policy
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, err
	}
	if len(p) == len(Kinds) {
		ok := true
		for _, k := range Kinds {
			v := p[k]
			ok = ok && validMode(v.Write) && validMode(v.Share)
		}
		if ok {
			return p, nil
		}
	}
	return nil, errors.New("请为六种资源分别设置有效的添加或修改与分享策略")
}
