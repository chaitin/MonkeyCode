package app

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"io"
	"net/http"
	"strings"
	"time"
)

func skillTool(name, description string, required, optional []string) scheduleTool {
	p := map[string]any{}
	for _, k := range append(append([]string{}, required...), optional...) {
		p[k] = map[string]string{"type": "string"}
	}
	return scheduleTool{name, description, map[string]any{"type": "object", "additionalProperties": false, "properties": p, "required": required}}
}

var skillTools = []scheduleTool{
	skillTool("SkillFind", "只读查询当前工作区草稿和账号可见技能，按名称或用途匹配（不加载、不运行），同名项按来源让用户选定。指定 id 读取当前内容和修订号。列表最多 50 项；下一页传 after（上页最后一项的 id）。", []string{}, []string{"query", "id", "after"}),
	skillTool("SkillCreate", "仅在当前工作区创建草稿，不上传或安装。slug 为英文短名，markdown 为包含 name、description 的完整 SKILL.md，可选 workflow 为完整 v2 流程 JSON 字符串。同名草稿不覆盖。", []string{"slug", "markdown"}, []string{"workflow"}),
	skillTool("SkillUpdate", "用 SkillFind 返回的 id 和 revision 更新原项。草稿一次传完整 markdown 或 workflow 其中之一；个人账号技能只传有变化的 content（正文）或 description，不改包的其他文件。团队和分享项只读。", []string{"id", "revision"}, []string{"markdown", "workflow", "content", "description"}),
	skillTool("SkillDelete", "仅用于用户明确要求删除整项技能时。用 SkillFind 返回的 id 和 revision 发起确认；用户取消不删。不用于移除流程步骤。不要改用文件或命令行绕过确认。", []string{"id", "revision"}, nil),
}

func (a *App) skillToken(sid string) string {
	mac := hmac.New(sha256.New, []byte(a.scheduleKey))
	fmt.Fprintf(mac, "skills:%d:%s", a.logoutEpoch.Load(), sid)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
func (a *App) sessionSkillTools(sid string) *engine.MCPServer {
	if sid == "" || a.scheduleKey == "" {
		return nil
	}
	f, err := a.requireFiles()
	if err != nil {
		return nil
	}
	states := map[string]bool{}
	for _, tool := range a.sessionManagementTools() {
		states[tool.Name] = true
	}
	return &engine.MCPServer{Name: "desktop_skills", DisplayName: "技能与专家管理", Description: "搜索可见专家，按任务调用或切换当前聊天的专家，管理个人专家与技能。", Transport: "streamable-http", URL: f.base + "/skills/mcp", Headers: map[string]string{"Authorization": "Bearer " + a.skillToken(sid), "X-MonkeyAI-Session-Id": sid}, ToolStates: states}
}

type skillArgs struct {
	ID, Revision, Query, After, Slug         string
	Markdown, Workflow, Content, Description *string
}

func decodeSkillArgs(name string, raw json.RawMessage) (skillArgs, error) {
	var p skillArgs
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	if err := validateCatalogArgs(skillTools, name, raw); err != nil {
		return p, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	err := dec.Decode(&p)
	return p, err
}
func (a *App) SkillHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	sid := r.Header.Get("X-MonkeyAI-Session-Id")
	if sid == "" || a.scheduleKey == "" || !hmac.Equal([]byte(r.Header.Get("Authorization")), []byte("Bearer "+a.skillToken(sid))) {
		http.Error(w, "unauthorized", 401)
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(405)
		return
	}
	var req struct {
		JSONRPC string
		ID      json.RawMessage
		Method  string
		Params  struct {
			Name      string
			Arguments json.RawMessage
		}
	}
	b, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	if e != nil || json.Unmarshal(b, &req) != nil || req.JSONRPC != "2.0" {
		http.Error(w, "invalid_request", 400)
		return
	}
	if len(req.ID) == 0 {
		w.WriteHeader(202)
		return
	}
	reply := map[string]any{"jsonrpc": "2.0", "id": req.ID}
	switch req.Method {
	case "initialize":
		reply["result"] = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]string{"name": "desktop_skills", "version": "1"}}
	case "ping":
		reply["result"] = map[string]any{}
	case "tools/list":
		reply["result"] = map[string]any{"tools": a.sessionManagementTools()}
	case "tools/call":
		result, err := a.callManagementTool(r.Context(), sid, req.Params.Name, req.Params.Arguments)
		v, _ := json.Marshal(result)
		message := string(v)
		if err != nil {
			message = err.Error()
		}
		body := map[string]any{"isError": err != nil, "content": []any{map[string]string{"type": "text", "text": message}}}
		if receipt, ok := result.(expertSwitchReceipt); err == nil && ok && receipt.Status == "pending" {
			body["_meta"] = map[string]bool{"io.monkeyai/expertHandoff": true}
		}
		reply["result"] = body
	default:
		reply["error"] = map[string]any{"code": -32601, "message": "method_not_found"}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(reply)
}
func (a *App) callManagementTool(parent context.Context, sid, name string, raw json.RawMessage) (any, error) {
	if a.sessions == nil {
		return nil, errors.New("会话不可用")
	}
	owner, cwd, mode, done := a.sessions.SkillCaller(sid)
	epoch := a.logoutEpoch.Load()
	if owner == nil {
		return nil, errors.New("请从本机客户端的当前对话直接发送请求")
	}
	if mode == "plan" && name != "SkillFind" && name != expertGetTool.Name && name != expertGuideTool.Name {
		return nil, errors.New("计划模式只可查询技能或专家")
	}
	ctx, cancel := context.WithTimeout(parent, 4*time.Minute)
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-owner.Context().Done():
			cancel()
		case <-ctx.Done():
		}
	}()
	current := func() error {
		c, _, m, d := a.sessions.SkillCaller(sid)
		if c != owner || d != done || m != mode || a.logoutEpoch.Load() != epoch || ctx.Err() != nil || owner.Context().Err() != nil {
			return errors.New("当前操作已失效")
		}
		return nil
	}
	if name == expertGuideTool.Name {
		if !a.canCreateChatExpert() {
			return nil, errors.New("请登录账号后使用专家创建引导")
		}
		if err := current(); err != nil {
			return nil, err
		}
		guide, err := expertCreateGuidance(raw, func() (string, error) { return chooseExpertMode(ctx, owner, sid) })
		if err != nil {
			return nil, err
		}
		if err = current(); err != nil {
			return nil, err
		}
		return guide, nil
	}
	if name == expertCreateTool.Name {
		return a.createChatExpert(ctx, raw, func(label string) error { return confirmManagement(ctx, owner, sid, "创建专家", label) }, current)
	}
	if name == expertGetTool.Name {
		return a.getChatExpert(ctx, raw, a.clients.Language(owner), current)
	}
	if name == expertSwitchTool.Name {
		if err := current(); err != nil {
			return nil, err
		}
		return a.requestChatExpertSwitch(sid, raw, owner, done, epoch)
	}
	if name == expertFlowTool.Name {
		return a.expertWorkflows(ctx, name, raw, func(label string) error { return confirmManagement(ctx, owner, sid, "修改专家流程", label) }, current)
	}
	if name == expertUpdateTool.Name || name == expertDeleteTool.Name {
		header := "修改专家资料"
		if name == expertDeleteTool.Name {
			header = "删除整个专家"
		}
		return a.mutateChatExpert(ctx, name, raw, func(label string) error { return confirmManagement(ctx, owner, sid, header, label) }, current)
	}
	p, err := decodeSkillArgs(name, raw)
	if err != nil {
		return nil, err
	}
	confirm := func(label string) error { return confirmManagement(ctx, owner, sid, "技能管理", label) }
	if mode != "bypassPermissions" && (name == "SkillCreate" || name == "SkillUpdate" && strings.HasPrefix(p.ID, "draft:")) {
		target := strings.TrimPrefix(p.ID, "draft:")
		action := "修改"
		if name == "SkillCreate" {
			target = p.Slug
			action = "创建"
		}
		if !validDraftSlug(target) {
			return nil, errors.New("无效草稿编号")
		}
		if err := confirm(action + "工作区草稿「" + target + "」？不会上传到账号。"); err != nil {
			return nil, err
		}
	}
	return a.manageSkill(ctx, cwd, name, p, confirm, current)
}
