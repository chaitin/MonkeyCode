package expertflow

import (
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
)

// PackageView is a read-only snapshot. Its routes never enter the role document.
type PackageView struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
	*PackageProjection
}
type PackageProjection struct {
	Routes   []Route                         `json:"routes,omitempty"`
	Rules    map[string]map[string]StepRules `json:"rules,omitempty"`
	Policies map[string]ToolPolicy           `json:"policies,omitempty"`
}
type ToolPolicy struct {
	Allow    []string `json:"allow_tools,omitempty"`
	Block    []string `json:"block_tools,omitempty"`
	Prefixes []string `json:"allow_tool_prefixes,omitempty"`
}
type StepRules struct {
	Policy   string                `json:"write_policy,omitempty"`
	Limits   map[string]int        `json:"tool_limits,omitempty"`
	Requires map[string][][]string `json:"tool_prerequisites,omitempty"`
	Outcomes map[string][][]string `json:"outcome_prerequisites,omitempty"`
	Triggers map[int]ToolTrigger   `json:"triggers,omitempty"`
}
type ToolTrigger struct {
	Tool   string `json:"tool"`
	Field  string `json:"field"`
	Equals string `json:"equals"`
}

// ProjectPackage shows only declared branches, never order inferred from expert bindings.
func ProjectPackage(data []byte) (*PackageProjection, error) {
	var native struct {
		Version  int
		Policies map[string]ToolPolicy `json:"write_policies"`
		Routes   []struct {
			ID, Description string
			Skills          []string
			Steps           []struct {
				ID, Description, Instructions string
				Skills                        []string
				Delegation                    json.RawMessage
				Unavailable                   string                `json:"unavailable_target"`
				Policy                        string                `json:"write_policy"`
				Limits                        map[string]int        `json:"tool_limits"`
				Requires                      map[string][][]string `json:"tool_prerequisites"`
				Outcomes                      map[string][][]string `json:"outcome_prerequisites"`
				Transitions                   struct {
					Manual map[string]string
					Tools  []struct{ Tool, Field, Equals, Target string }
				}
			}
		}
	}
	bad := errors.New("此流程格式暂不支持预览")
	if json.Unmarshal(data, &native) != nil || native.Version < 1 || native.Version > 3 || len(native.Routes) == 0 || len(native.Routes) > 16 {
		return nil, bad
	}
	view := &PackageProjection{Rules: map[string]map[string]StepRules{}, Policies: map[string]ToolPolicy{}}
	seen := map[string]bool{}
	for _, r := range native.Routes {
		if r.ID == "" || seen[r.ID] {
			return nil, bad
		}
		seen[r.ID] = true
		result := Route{ID: r.ID, Name: r.Description}
		if result.Name == "" {
			result.Name = r.ID
		}
		if native.Version == 1 {
			if len(r.Skills) == 0 || len(r.Skills) > 64 || len(r.Steps) > 0 {
				return nil, bad
			}
			for i, name := range r.Skills {
				if strings.TrimSpace(name) == "" {
					return nil, bad
				}
				target := "completed"
				if i+1 < len(r.Skills) {
					target = strconv.Itoa(i + 2)
				}
				result.Steps = append(result.Steps, Step{ID: strconv.Itoa(i + 1), Name: name, Instructions: "调用技能：" + name, Skills: []string{name}, Exits: []Exit{{When: "已调用", To: target}}})
			}
		} else {
			if len(r.Steps) == 0 || len(r.Steps) > 64 || len(r.Skills) > 0 {
				return nil, bad
			}
			nodes := map[string]bool{"completed": true, "cancelled": true}
			for _, s := range r.Steps {
				if s.ID == "" || nodes[s.ID] || len(s.Delegation) > 0 {
					return nil, bad
				}
				nodes[s.ID] = true
				step := Step{ID: s.ID, Name: s.Description, Instructions: s.Instructions, Skills: s.Skills}
				if step.Name == "" {
					step.Name = s.ID
				}
				for _, label := range slices.Sorted(maps.Keys(s.Transitions.Manual)) {
					step.Exits = append(step.Exits, Exit{label, s.Transitions.Manual[label]})
				}
				rules := StepRules{Limits: s.Limits, Requires: s.Requires, Outcomes: s.Outcomes}
				if p := native.Policies[s.Policy]; len(p.Allow)+len(p.Block)+len(p.Prefixes) > 0 {
					rules.Policy = s.Policy
					view.Policies[s.Policy] = p
				}
				for _, t := range s.Transitions.Tools {
					if rules.Triggers == nil {
						rules.Triggers = map[int]ToolTrigger{}
					}
					rules.Triggers[len(step.Exits)] = ToolTrigger{t.Tool, t.Field, t.Equals}
					step.Exits = append(step.Exits, Exit{t.Tool + " · " + t.Field + "=" + t.Equals, t.Target})
				}
				if s.Unavailable != "" {
					step.Exits = append(step.Exits, Exit{"工具不可用", s.Unavailable})
				}
				if len(step.Exits) == 0 || len(step.Exits) > 16 {
					return nil, bad
				}
				if rules.Policy != "" || len(rules.Triggers)+len(rules.Limits)+len(rules.Requires)+len(rules.Outcomes) > 0 {
					if view.Rules[r.ID] == nil {
						view.Rules[r.ID] = map[string]StepRules{}
					}
					view.Rules[r.ID][s.ID] = rules
				}
				result.Steps = append(result.Steps, step)
			}
			for _, s := range result.Steps {
				for _, e := range s.Exits {
					if !nodes[e.To] || strings.TrimSpace(e.When) == "" {
						return nil, bad
					}
				}
			}
		}
		view.Routes = append(view.Routes, result)
	}
	return view, nil
}
