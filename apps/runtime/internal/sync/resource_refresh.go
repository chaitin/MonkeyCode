/**
 * [INPUT]: 依赖控制面分页目录、ResourceSync 缓存与资源行校验。
 * [OUTPUT]: 按目录合并刷新，发布资源行与同步状态。内容、错误、就绪状态或已展示的同步进度变化时通知设置页。
 * [POS]: sync 的资源刷新入口。目录发布交给 resource_publish.go，模型同步由 configsync.go 驱动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

// Status 是各目录的同步状态。
func (r *ResourceSync) Status() map[string]map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]map[string]any{}
	for _, kind := range ResourceKinds {
		state := "idle"
		switch {
		case r.refreshing[kind] != nil:
			r.refreshing[kind].observed = true
			state = "syncing"
		case r.errors[kind] != "":
			state = "error"
		case r.published[kind]:
			state = "ok"
		}
		var errText any
		if text := r.errors[kind]; text != "" {
			errText = text
		}
		out[kind] = map[string]any{"state": state, "error": errText}
	}
	return out
}

// LastError 把各目录的错误连起来。
func (r *ResourceSync) LastError() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var parts []string
	for _, kind := range ResourceKinds {
		if text := r.errors[kind]; text != "" {
			parts = append(parts, text)
		}
	}
	return strings.Join(parts, "; ")
}

// Refresh 刷新给定目录（默认全部）；同一目录并发的刷新共享同一次。返回是否有内容变化。
func (r *ResourceSync) Refresh(ctx context.Context, kinds ...string) bool {
	if len(kinds) == 0 {
		kinds = ResourceKinds
	}
	r.mu.Lock()
	if r.stopped || ctx.Err() != nil {
		r.mu.Unlock()
		return false
	}
	var tasks []*refreshTask
	for _, kind := range kinds {
		if running := r.refreshing[kind]; running != nil {
			tasks = append(tasks, running)
			continue
		}
		task := &refreshTask{done: make(chan struct{})}
		r.refreshing[kind] = task
		tasks = append(tasks, task)
		go r.runRefresh(kind, task, r.errors[kind], r.published[kind])
	}
	r.mu.Unlock()
	changed := false
	for _, task := range tasks {
		select {
		case <-task.done:
		case <-ctx.Done():
			return changed
		}
		if task.changed {
			changed = true
		}
	}
	return changed
}

// RefreshSync 实现 configsync.Resources：刷新全部目录。
func (r *ResourceSync) RefreshAll(ctx context.Context) error {
	r.Refresh(ctx)
	return nil
}

func (r *ResourceSync) runRefresh(kind string, task *refreshTask, previousError string, wasPublished bool) {
	changed, err := r.refreshKind(kind)
	r.mu.Lock()
	if err != nil {
		r.errors[kind] = err.Error()
		if kind == "rules" {
			delete(r.published, kind)
		}
		changed = false
	}
	task.changed = changed
	notify := changed || task.observed || r.errors[kind] != previousError || r.published[kind] != wasPublished
	delete(r.refreshing, kind)
	r.mu.Unlock()
	close(task.done)
	if notify && r.OnStatus != nil {
		r.OnStatus()
	}
}

// RefreshAfterMutation 等正在跑的刷新结束，再刷一遍。
func (r *ResourceSync) RefreshAfterMutation(ctx context.Context, kinds []string) {
	r.mu.Lock()
	var pending []*refreshTask
	for _, kind := range kinds {
		if running := r.refreshing[kind]; running != nil {
			pending = append(pending, running)
		}
	}
	r.mu.Unlock()
	for _, task := range pending {
		select {
		case <-task.done:
		case <-ctx.Done():
			return
		}
	}
	r.Refresh(ctx, kinds...)
}

// skillProblem：技能包的完整性与下载路径必须严格；不合格的技能只跳过自身。
func skillProblem(row map[string]any) string {
	sha, _ := row["package_sha256"].(string)
	if !sha256Pattern.MatchString(sha) {
		return "package_sha256"
	}
	path, ok := row["download_path"].(string)
	if !ok || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return "download_path"
	}
	return ""
}

// unsupportedGateway：网关契约里不认识的取值让连接器按不可调用处理（安全侧），这里给出原因便于诊断。
func unsupportedGateway(connector map[string]any) string {
	gateway, ok := connector["mcp_gateway"].(map[string]any)
	if !ok {
		return ""
	}
	if gateway["transport"] != "streamable_http" {
		return "transport " + fmt.Sprint(gateway["transport"])
	}
	if gateway["authentication"] != "api_key" {
		return "authentication " + fmt.Sprint(gateway["authentication"])
	}
	if gateway["required_scope"] != "mcp:invoke" {
		return "required_scope " + fmt.Sprint(gateway["required_scope"])
	}
	return ""
}

// IsCallableConnector 判断连接器能否经网关调用。
func IsCallableConnector(connector map[string]any) bool {
	gateway, ok := connector["mcp_gateway"].(map[string]any)
	if !ok || gateway["authentication"] != "api_key" || gateway["transport"] != "streamable_http" || gateway["required_scope"] != "mcp:invoke" {
		return false
	}
	capabilities, _ := connector["capabilities"].([]any)
	hasInvoke := false
	for _, capability := range capabilities {
		if capability == "invoke" {
			hasInvoke = true
		}
	}
	if !hasInvoke {
		return false
	}
	status, _ := connector["authorization_status"].(string)
	if status != "authorized" && status != "not_required" {
		return false
	}
	raw, _ := gateway["url"].(string)
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return parsed.Scheme == "http" || parsed.Scheme == "https"
}

// AvailableCredentials：凭证是可选的上下文；独立授权没有连接级的兜底。
func AvailableCredentials(connector map[string]any) []map[string]any {
	out := []map[string]any{}
	credentials, _ := connector["credentials"].([]any)
	for _, item := range credentials {
		credential, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if credential["authorization_status"] == "authorized" && credential["mcp_gateway"] != nil {
			out = append(out, credential)
		}
	}
	return out
}

func (r *ResourceSync) report(key, line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.reportLocked(key, line)
}

func (r *ResourceSync) reportLocked(key, line string) {
	seen := r.reported[key+line]
	r.reported[key+line] = true
	if !seen {
		r.log(line)
	}
}

// imagePathKey 是各类目录里头像/图标路径的字段名；路径不是本服务器的绝对路径就丢掉，界面退回占位图。
var imagePathKey = map[string]string{"experts": "avatar_path", "connectors": "icon_path"}

// normalizeRow：展示字段只丢自身——多语言映射只留合法条目，标签只留 id 与名称都有的，
// 头像路径必须是本服务器路径；技能说明缺省为空。
func (r *ResourceSync) normalizeRow(kind string, row map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range row {
		out[key] = value
	}
	id, _ := row["id"].(string)
	if kind == "skills" {
		if _, ok := row["description"].(string); !ok {
			out["description"] = ""
		}
	}
	controlplane.LocalizedFields(out)
	if rawTags, present := row["tags"]; present && kind != "rules" {
		tags, dropped := controlplane.SanitizeTags(rawTags)
		if dropped {
			r.report(kind+" tags "+id, fmt.Sprintf("资源目录 %s %s 的部分标签格式无效，已忽略", kind, id))
		}
		list := make([]any, 0, len(tags))
		for _, tag := range tags {
			list = append(list, tag)
		}
		out["tags"] = list
	}
	if key := imagePathKey[kind]; key != "" {
		if value, present := row[key]; present {
			if _, ok := controlplane.ResourcePath(value); !ok {
				// 服务端用 null 或空串表示没有头像（专家列表里没头像就是 null），不算格式问题
				if text, isString := value.(string); value != nil && (!isString || text != "") {
					r.report(kind+" "+key+" "+id, fmt.Sprintf("资源目录 %s %s 的 %s 无效，已忽略", kind, id, key))
				}
				delete(out, key)
			}
		}
	}
	return out
}

func (r *ResourceSync) validateDirectory(kind string) controlplane.Validate {
	return func(value controlplane.Document) (controlplane.Document, error) {
		if value == nil {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		if _, ok := value["version"].(string); !ok {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		rows, ok := value[kind].([]any)
		if !ok {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		// 身份不对无法可靠引用，整份目录不提交；其余问题只跳过这一行，不连累同类的其他资源
		kept := []any{}
		for index, item := range rows {
			row, ok := item.(map[string]any)
			id, hasID := row["id"].(string)
			if !ok || !hasID || id == "" {
				return nil, fmt.Errorf("Invalid %s resource #%d: id", kind, index+1)
			}
			problem := ""
			if _, ok := row["name"].(string); !ok {
				problem = "name"
			} else if kind == "skills" {
				problem = skillProblem(row)
			}
			if problem != "" {
				r.report(kind+" "+id, fmt.Sprintf("资源目录跳过 %s %s：%s", kind, id, problem))
				continue
			}
			kept = append(kept, r.normalizeRow(kind, row))
		}
		out := controlplane.Document{}
		for key, item := range value {
			out[key] = item
		}
		out[kind] = kept
		return out, nil
	}
}

func decode(value any, out any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

func (r *ResourceSync) stateJSON() string {
	data, _ := json.Marshal([]any{r.rules, r.skills, r.experts, r.connections})
	return string(data)
}

func (r *ResourceSync) refreshKind(kind string) (bool, error) {
	r.mu.Lock()
	catalog := r.catalogLocked(kind)
	r.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.ctx, catalogTimeout)
	_, err := catalog.RefreshList(ctx, r.o.API, "/api/v1/"+kind, kind, r.validateDirectory(kind))
	cancel()
	r.mu.Lock()
	if err != nil {
		r.errors[kind] = err.Error()
		r.log(err.Error())
		_, hasFullCache := catalog.Current()["version"].(string)
		if kind != "rules" || !hasFullCache {
			r.mu.Unlock()
			return false, nil
		}
	} else {
		delete(r.errors, kind)
	}
	return r.publishDirectoryLocked(kind, catalog, true), nil
}

func listOf(value any) []any {
	list, _ := value.([]any)
	return list
}
