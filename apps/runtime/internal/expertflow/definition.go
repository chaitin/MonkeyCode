// Package expertflow owns the portable workflow section of an account expert's role document.
package expertflow

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

const Marker = "\n\n<!-- expert-workflows:v1 -->\n"

type Route struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Steps []Step `json:"steps"`
}
type Step struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Instructions string   `json:"instructions"`
	Skills       []string `json:"skills,omitempty"`
	Exits        []Exit   `json:"exits"`
}
type Exit struct {
	When string `json:"when"`
	To   string `json:"to"`
}

var identifier = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

func Parse(data string) ([]Route, error) {
	routes, err := decode(data)
	if err == nil {
		err = CheckReachable(routes)
	}
	return routes, err
}

// Older disconnected definitions remain readable so users can repair them.
func decode(data string) ([]Route, error) {
	if len(data) > 96000 {
		return nil, errors.New("流程定义过大")
	}
	var routes []Route
	d := json.NewDecoder(strings.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&routes); err != nil {
		return nil, err
	}
	if d.Decode(new(any)) != io.EOF || len(routes) == 0 || len(routes) > 16 {
		return nil, errors.New("需要 1 至 16 条工作流")
	}
	ids := map[string]bool{}
	for _, r := range routes {
		if !identifier.MatchString(r.ID) || ids[r.ID] || strings.TrimSpace(r.Name) == "" || len(r.Steps) == 0 || len(r.Steps) > 64 {
			return nil, errors.New("工作流编号重复、名称为空或步骤数不在 1 至 64 之间")
		}
		ids[r.ID] = true
		steps := map[string]bool{"completed": true, "cancelled": true}
		for _, s := range r.Steps {
			if !identifier.MatchString(s.ID) || steps[s.ID] || strings.TrimSpace(s.Name) == "" || strings.TrimSpace(s.Instructions) == "" || len(s.Exits) == 0 || len(s.Exits) > 16 {
				return nil, fmt.Errorf("步骤 %q 需要唯一编号、名称、指令及 1 至 16 个出口", s.ID)
			}
			steps[s.ID] = true
		}
		for _, s := range r.Steps {
			labels := map[string]bool{}
			for _, e := range s.Exits {
				if strings.TrimSpace(e.When) == "" || labels[e.When] || !steps[e.To] {
					return nil, fmt.Errorf("步骤 %q 的条件重复、为空或目标不存在", s.Name)
				}
				labels[e.When] = true
			}
			seen := map[string]bool{}
			for _, id := range s.Skills {
				if id == "" || seen[id] {
					return nil, errors.New("步骤技能为空或重复")
				}
				seen[id] = true
			}
		}
	}
	return routes, nil
}
func Split(prompt string) (string, []Route, error) {
	body, data, ok := strings.Cut(prompt, Marker)
	if !ok {
		return prompt, nil, nil
	}
	routes, err := decode(data)
	if err != nil {
		return prompt, nil, err
	}
	return body, routes, nil
}
func Join(body string, routes []Route) (string, error) {
	if strings.Contains(body, Marker) || strings.TrimSpace(body) == "" {
		return "", errors.New("角色正文为空或包含保留的流程标记")
	}
	if len(routes) == 0 {
		return body, nil
	}
	b, err := json.Marshal(routes)
	if err != nil {
		return "", err
	}
	if _, err = Parse(string(b)); err != nil {
		return "", err
	}
	return body + Marker + string(b), nil
}
func Bind(routes []Route, names map[string]string) error {
	for _, r := range routes {
		for _, s := range r.Steps {
			for _, id := range s.Skills {
				if names[id] == "" {
					return fmt.Errorf("步骤「%s」引用未绑定的技能 %s", s.Name, id)
				}
			}
		}
	}
	return nil
}

func CheckReachable(routes []Route) error {
	for _, r := range routes {
		if len(r.Steps) == 0 {
			return errors.New("工作流缺少入口")
		}
		byID := make(map[string]Step, len(r.Steps))
		for _, s := range r.Steps {
			byID[s.ID] = s
		}
		seen := map[string]bool{}
		pending := []string{r.Steps[0].ID}
		for len(pending) > 0 {
			id := pending[0]
			pending = pending[1:]
			s, ok := byID[id]
			if !ok || seen[id] {
				continue
			}
			seen[id] = true
			for _, e := range s.Exits {
				pending = append(pending, e.To)
			}
		}
		for _, s := range r.Steps {
			if !seen[s.ID] {
				return fmt.Errorf("工作流「%s」的步骤「%s」从入口无法到达，请连接到已有分支或移除该步骤", r.Name, s.Name)
			}
		}
	}
	return nil
}

// Compile resolves dependency IDs to the command names from their pinned packages.
func Compile(routes []Route, names map[string]string) ([]byte, error) {
	if err := Bind(routes, names); err != nil {
		return nil, err
	}
	native := []any{}
	for _, r := range routes {
		steps := []any{}
		for _, s := range r.Steps {
			deps := []string{}
			for _, id := range s.Skills {
				deps = append(deps, names[id])
			}
			out := map[string]string{}
			for _, e := range s.Exits {
				out[e.When] = e.To
			}
			steps = append(steps, map[string]any{"id": s.ID, "description": s.Name, "instructions": s.Instructions, "skills": deps, "write_policy": "default", "transitions": map[string]any{"manual": out}})
		}
		native = append(native, map[string]any{"id": r.ID, "description": r.Name, "steps": steps})
	}
	return json.Marshal(map[string]any{"version": 2, "routes": native, "write_policies": map[string]any{"default": map[string]any{}}})
}
