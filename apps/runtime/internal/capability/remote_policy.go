// [INPUT]: 依赖清单服务白名单及有限的远程权限枚举。
// [OUTPUT]: 校验逐工具访问策略和同一清单内的内部写入服务。
// [POS]: 能力注册授权边界；Agent 与内部写入服务不能直接暴露给远程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package capability

import "slices"

type RemoteToolPolicy struct {
	Revision     string   `json:"revision,omitempty"`
	Scope        string   `json:"scope"`
	SessionField string   `json:"sessionField,omitempty"`
	Permissions  []string `json:"permissions"`
	Mode         string   `json:"mode"`
}
type RemotePolicy struct {
	Version         int                         `json:"version"`
	Tools           map[string]RemoteToolPolicy `json:"tools"`
	OperationServer string                      `json:"operationServer,omitempty"`
}

func parseRemotePolicy(value any, tools []string) (*RemotePolicy, error) {
	fail := func() (*RemotePolicy, error) { return nil, &Error{"invalid_capability_policy"} }
	v, ok := isRecord(value)
	if !ok || v["version"] != float64(1) {
		return fail()
	}
	entries, ok := isRecord(v["tools"])
	if !ok || len(entries) > 512 {
		return fail()
	}
	out := &RemotePolicy{Version: 1, Tools: map[string]RemoteToolPolicy{}}
	if name, present := v["operationServer"]; present {
		s, ok := name.(string)
		if !ok || !namePattern.MatchString(s) {
			return fail()
		}
		out.OperationServer = s
	}
	for name, raw := range entries {
		entry, ok := isRecord(raw)
		if !ok || !slices.Contains(tools, name) {
			return fail()
		}
		scope, _ := entry["scope"].(string)
		mode, _ := entry["mode"].(string)
		field, _ := entry["sessionField"].(string)
		if !slices.Contains([]string{"device", "session"}, scope) || !slices.Contains([]string{"read", "ephemeral", "operation"}, mode) {
			return fail()
		}
		if scope == "session" {
			if field != "sessionId" && field != "session_id" {
				return fail()
			}
		} else if _, present := entry["sessionField"]; present {
			return fail()
		}
		rawPerms, ok := entry["permissions"].([]any)
		if !ok || len(rawPerms) == 0 || len(rawPerms) > 4 {
			return fail()
		}
		perms := []string{}
		for _, rawPerm := range rawPerms {
			p, ok := rawPerm.(string)
			if !ok || !slices.Contains([]string{"session:read", "session:control", "files:read", "files:write"}, p) || slices.Contains(perms, p) {
				return fail()
			}
			perms = append(perms, p)
		}
		if !slices.Contains(perms, "session:read") || (mode != "read" && !slices.Contains(perms, "session:control")) || (mode == "operation" && (out.OperationServer == "" || scope != "session" || !slices.Contains(perms, "files:write"))) {
			return fail()
		}
		revision, _ := entry["revision"].(string)
		if _, present := entry["revision"]; present && (mode != "operation" || (revision != "canvas" && revision != "state")) {
			return fail()
		}
		out.Tools[name] = RemoteToolPolicy{Revision: revision, Scope: scope, SessionField: field, Mode: mode, Permissions: perms}
	}
	return out, nil
}
func validateOperationServers(servers map[string]MCPServer) error {
	for _, server := range servers {
		if server.Remote == nil || server.Remote.OperationServer == "" {
			continue
		}
		command, ok := servers[server.Remote.OperationServer]
		if !ok || command.Name == server.Name || command.Agent || command.RemoteRead || command.Remote != nil {
			return &Error{"invalid_capability_policy"}
		}
		for name, policy := range server.Remote.Tools {
			if policy.Mode == "operation" && !slices.Contains(command.Tools, name) {
				return &Error{"invalid_capability_policy"}
			}
		}
	}
	return nil
}
