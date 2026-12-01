// [INPUT]: 注册账号审核查询。 依赖控制面资源客户端、本机配置、资源目录与会话热更新。
// [OUTPUT]: 读取当前账号资源策略，区分旧接口与上游故障。 注册账号知识库及资源读写、按目录版本核对图片、专家包导入与热更新；明确选择的凭证仅校验本机目录并落盘，不等待上游，回执附配置修订以隔离旧读取；配置视图按连接返回正文或修订，技能拒绝保留有界原因摘要。 规则保存与资源删除先生成配置回执再广播。已发布的规则回执直接更新本机目录。待审回执只返回提交者。设置页可要求后台核对其他资源目录。规则删除就地撤下，其他资源删除后在后台核对目录。
// [POS]: App 的资源入口；内置专家预览来自当前设备已启用的能力包，账号专家仍读公开清单。本机资源与服务端资源分别交给各自写入方，知识库共享不刷新配置目录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/billing"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/discovery"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// 设置页与资源目录：模型操作走服务端，其余本机配置由 LocalConfig 保存；服务端资源的读写经 ResourceClient，
// 个人规则直接发布回执；资源编辑按类别刷新目录并热更新活动会话。

var resourceDirectories = map[string]string{"rule": "rules", "skill": "skills", "expert": "experts", "connector": "connectors"}

func (a *App) requireCatalog() (*configsync.ConfigSync, error) {
	if a.configSync == nil {
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "需要登录服务器后管理资源"}
	}
	return a.configSync, nil
}

// resourceMutation 执行服务端写入并返回配置视图；仅配置目录中的资源触发清单刷新与会话热更新。
func (a *App) resourceMutation(ctx context.Context, conn *jsonrpc.Conn, p params, kind string, operation func(client *controlplane.ResourceClient) (any, error)) (any, error) {
	if _, err := a.requireCatalog(); err != nil {
		return nil, err
	}
	result, err := operation(a.resourceClient)
	if err != nil {
		return nil, err
	}
	a.afterResourceWrite(ctx, kind, optionalText(p["id"]), nil, catalogRefreshMode(p))
	out := map[string]any{"config": a.catalogWriteReply(ctx, conn, p)}
	if result != nil {
		out["result"] = result
	}
	return out, nil
}

// 目录刷新只影响回执时机，不参与服务端写入。旧客户端仍可等待本类完整目录。
func catalogRefreshMode(p params) string {
	mode, _ := objectOf(p["_meta"])["catalogRefresh"].(string)
	return mode
}

func (a *App) afterResourceWrite(ctx context.Context, kind, id string, detail *controlplane.ResourceDetail, mode string) {
	if detail != nil && detail.ApprovalReceipt != nil {
		return
	}
	directory, synced := resourceDirectories[kind]
	if a.resources == nil || !synced || kind == "connector" && detail != nil && mode == "afterCredential" {
		return
	}
	refresh := []string{directory}
	ruleReceipt := kind == "rule" && detail != nil
	if ruleReceipt && a.resources.PublishSavedRule(detail) {
		if mode != "background" {
			a.library.Refresh()
		}
		refresh = nil
	}
	if id != "" && kind != "expert" {
		go a.resources.RefreshAfterMutation(context.Background(), []string{"experts"})
	}
	if len(refresh) == 0 {
		return
	}
	if ruleReceipt || mode == "background" {
		go a.resources.RefreshAfterMutation(context.Background(), refresh)
		return
	}
	a.refreshResourceDirectories(ctx, refresh)
}

func (a *App) refreshResourceDirectories(ctx context.Context, kinds []string) {
	a.resources.RefreshAfterMutation(ctx, kinds)
	if a.isClosing() {
		return
	}
	a.sessions.Resources().RefreshCatalogs()
}

// skillUploadError 保留拒绝分类和服务端的有界原因摘要，不透传响应正文。
func skillUploadError(err error) error {
	if errors.Is(err, controlplane.ErrSkillPackageRejected) {
		return &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": err.Error()}}
	}
	return err
}

func stringList(value any) []string {
	out := []string{}
	for _, item := range listAny(value) {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func listAny(value any) []any {
	list, _ := value.([]any)
	return list
}

func optionalText(value any) string {
	s, _ := value.(string)
	return s
}

func objectOf(value any) map[string]any {
	object, _ := value.(map[string]any)
	return object
}

// 本机写入已落盘，设置页可先读本机资源，活动会话在后台应用变更。
func (a *App) afterLocalChange(ctx context.Context, conn *jsonrpc.Conn, p params) map[string]any {
	if catalogRefreshMode(p) == "background" {
		view := a.configReply(ctx, conn)
		go a.sessions.Resources().Apply(context.Background())
		return view
	}
	a.sessions.Resources().Apply(ctx)
	return a.configReply(ctx, conn)
}

// 聊天和设置页按同一技能 ID 与 ETag 删除，并立即撤下本机目录条目。
func (a *App) deleteCatalogResource(ctx context.Context, kind, id, etag, mode string) error {
	if err := a.resourceClient.Delete(ctx, kind, id, etag); err != nil {
		return err
	}
	if a.resources != nil {
		a.resources.ForgetDeleted(resourceDirectories[kind], strings.ToLower(id))
		if kind != "rule" || mode != "background" {
			a.library.Refresh()
		}
	}
	return nil
}

func (a *App) refreshAfterResourceDelete(kind string) {
	if a.resources == nil || kind == "rule" {
		return
	}
	kinds := []string{resourceDirectories[kind]}
	if kind != "expert" {
		kinds = append(kinds, "experts")
	}
	go a.resources.RefreshAfterMutation(context.Background(), kinds)
}

func (a *App) registerResources() {
	a.registerResourceReviews()
	a.withParams("_monkeyai/preferences/connector-credential/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		connectorID, err := store.ResourceID(p["connectorId"].(string))
		if err != nil {
			return nil, jsonrpc.InvalidParams("invalid_connector_id")
		}
		credentialID, err := store.ResourceID(p["credentialId"].(string))
		if err != nil {
			return nil, jsonrpc.InvalidParams("invalid_credential_id")
		}
		if err := a.library.ValidateChange(store.PreferenceChange{Kind: "connector_credential", ConnectorID: connectorID, CredentialID: credentialID}, nil); err != nil {
			return nil, err
		}
		changed, err := a.local.RememberConnectorBindings(map[string]string{connectorID: credentialID})
		if err != nil {
			return nil, err
		}
		revision := a.nextConfigRevision()
		if changed {
			a.broadcast("_monkeyai/config/changed", map[string]any{})
		}
		return map[string]any{"connectorId": connectorID, "credentialId": credentialID, "viewRevision": revision}, nil
	})
	a.registerKnowledge()
	a.resourceWriteSlots = make(chan struct{}, 2)
	a.registerExpertImports()
	a.withConfigReadParams("_monkeyai/config/models/get", func(ctx context.Context, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		return catalog.GetModel(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/groups/search", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		limit := 20
		if value, ok := p["limit"].(float64); ok {
			limit = int(value)
			if value != float64(limit) || limit < 1 || limit > 100 {
				return nil, errors.New("Group search limit must be 1–100")
			}
		}
		groups, err := a.resourceClient.SearchGroups(ctx, p["q"].(string), limit)
		if err != nil {
			// 旧服务端不支持列出分组：带原因码让共享弹窗退回关键词搜索，而不是报一条看不懂的 400
			if errors.Is(err, controlplane.ErrGroupListUnsupported) {
				return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "group_list_unsupported"}}
			}
			return nil, err
		}
		return groups, nil
	})
	a.withParams("_monkeyai/users/search", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		limit := 20
		if value, ok := p["limit"].(float64); ok {
			limit = int(value)
			if value != float64(limit) || limit < 1 || limit > 100 {
				return nil, errors.New("User search limit must be 1–100")
			}
		}
		return catalog.SearchUsers(ctx, p["q"].(string), limit)
	})
	a.withParams("_monkeyai/config/models/recipients", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		recipients, err := catalog.GetModelRecipients(ctx, p["id"].(string))
		if err != nil {
			return nil, err
		}
		return recipients.Users, nil
	})
	a.withParams("_monkeyai/config/models/share", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		result, err := catalog.ChangeModelSharing(ctx, p["id"].(string), stringList(p["user_ids"]), nil, "POST")
		if err != nil {
			return nil, err
		}
		reply := a.configReply(ctx, conn)
		reply["result"] = result
		return reply, nil
	})
	a.withParams("_monkeyai/config/models/unshare", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		if err := catalog.RevokeModelShare(ctx, p["id"].(string), stringList(p["user_ids"]), nil); err != nil {
			return nil, err
		}
		return a.configReply(ctx, conn), nil
	})
	a.withParams("_monkeyai/config/models/save", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		receipt, err := catalog.SaveModel(ctx, optionalText(p["id"]), optionalText(p["draftApprovalId"]), p["input"], catalogRefreshMode(p) == "background")
		if err != nil {
			return nil, err
		}
		reply := a.catalogWriteReply(ctx, conn, p)
		reply["modelWrite"] = receipt
		return reply, nil
	})
	// 新增模型前替前端向服务商拉型号列表：不依赖服务端目录，服务端同步失败时也能用
	a.withParams("_monkeyai/config/models/discover", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		models, err := discovery.DiscoverModels(ctx, p)
		if err != nil {
			// 输入不合法按参数错误报；服务商那边的失败带原因码供界面翻译，正文里只有脱敏地址与状态码
			var upstream *discovery.Error
			if errors.As(err, &upstream) {
				var status any
				if upstream.Status != nil {
					status = *upstream.Status
				}
				return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: "Internal error", Data: map[string]any{"reason": upstream.Reason, "status": status, "details": upstream.Message}}
			}
			return nil, err
		}
		return map[string]any{"models": models}, nil
	})
	// 试调用同样直连服务商；调不通是正常结果，随 ok:false 带分类原因返回，不作为请求错误
	a.withParams("_monkeyai/config/models/test", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if id, ok := p["id"].(string); ok && id != "" {
			// 已保存的模型没有可用的上游密钥，按真实调用路径经网关测
			target := a.models.GatewayTargetOf(id)
			if target == nil {
				return nil, jsonrpc.InvalidParams("model_unavailable")
			}
			return discovery.TestModel(ctx, discovery.TestInput{Input: discovery.Input{Protocol: target.Protocol, BaseURL: target.BaseURL, APIKey: target.APIKey}, ModelID: target.ModelID}), nil
		}
		// 草稿：先按字段顺序查齐全（与 TS 的 shape 一致），再校验地址
		if protocol, _ := p["protocol"].(string); !discovery.IsChatProtocol(protocol) {
			return nil, jsonrpc.InvalidParams("invalid_protocol")
		}
		for _, field := range []string{"base_url", "api_key", "model_id"} {
			if _, ok := p[field].(string); !ok {
				return nil, jsonrpc.InvalidParams("missing_" + field)
			}
		}
		return discovery.TestModelRequest(ctx, p)
	})
	a.withParams("_monkeyai/config/models/create-many", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		inputs := listAny(p["inputs"])
		if len(inputs) == 0 {
			return nil, jsonrpc.InvalidParams("missing_inputs")
		}
		if len(inputs) > configsync.MaxModelsCreate {
			return nil, jsonrpc.InvalidParams("too_many_inputs")
		}
		for _, item := range inputs {
			if _, ok := item.(map[string]any); !ok {
				return nil, jsonrpc.InvalidParams("invalid_inputs")
			}
		}
		results, err := catalog.CreateModels(ctx, p["inputs"], catalogRefreshMode(p) == "background")
		if err != nil {
			return nil, err
		}
		return map[string]any{"results": results, "config": a.catalogWriteReply(ctx, conn, p)}, nil
	})
	a.withParams("_monkeyai/config/models/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		id := p["id"].(string)
		if err := catalog.DeleteModel(ctx, id, catalogRefreshMode(p) == "background"); err != nil {
			return nil, err
		}
		normalized, _ := store.ResourceID(id)
		if saved := a.local.DefaultModel(); saved == id || normalized != "" && saved == normalized {
			_ = a.local.SetDefaultModel("")
		}
		return a.catalogWriteReply(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/config/models/default", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id := p["id"].(string)
		known := false
		for _, model := range a.models.ChatModels() {
			if model.ID == id {
				known = true
			}
		}
		if !known {
			return nil, jsonrpc.InvalidParams("unknown_model")
		}
		if err := a.local.SetDefaultModel(id); err != nil {
			return nil, err
		}
		return a.configReply(ctx, conn), nil
	})
	a.withConfigReadParams("_monkeyai/resources/get", func(ctx context.Context, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		if p["forEdit"] == true {
			return a.resourceClient.GetForEdit(ctx, p["kind"].(string), p["id"].(string))
		}
		return a.resourceClient.Get(ctx, p["kind"].(string), p["id"].(string))
	})
	a.withConfigReadParams("_monkeyai/resources/experts/details", func(ctx context.Context, p params) (any, error) {
		id := p["id"].(string)
		if e, _ := a.library.Expert(id); e != nil && !e.Server && e.Capability != "" {
			return map[string]any{
				"expert_id": id, "name": e.Definition.Name, "name_i18n": e.Definition.NameI18n,
				"prompt": e.Definition.Prompt, "version": e.Version, "available": true,
				"rules": e.BundleRules, "skills": e.Skills, "connectors": []any{}, "issues": []any{},
			}, nil
		}
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.ExpertDetails(ctx, id)
	})
	a.withParams("_monkeyai/resources/save", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		kind, id := p["kind"].(string), optionalText(p["id"])
		detail, err := a.resourceClient.SaveWithApproval(ctx, kind, p["input"], id, optionalText(p["etag"]), optionalText(p["draftApprovalId"]))
		if err != nil {
			return nil, err
		}
		a.afterResourceWrite(ctx, kind, id, detail, catalogRefreshMode(p))
		reply := a.catalogWriteReply(ctx, conn, p)
		if kind == "rule" && detail.ApprovalReceipt == nil {
			a.broadcast("_monkeyai/config/changed", map[string]any{})
		}
		return map[string]any{"config": reply, "result": detail}, nil
	})
	a.withParams("_monkeyai/resources/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		kind := p["kind"].(string)
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		id := p["id"].(string)
		if err := a.deleteCatalogResource(ctx, kind, id, p["etag"].(string), catalogRefreshMode(p)); err != nil {
			return nil, err
		}
		reply := a.catalogWriteReply(ctx, conn, p)
		if a.resources != nil {
			a.broadcast("_monkeyai/config/changed", map[string]any{})
			a.refreshAfterResourceDelete(kind)
		}
		return map[string]any{"config": reply}, nil
	})
	a.withConfigReadParams("_monkeyai/resources/skills/content", func(ctx context.Context, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("skill_content_unavailable")
		}
		return a.resources.SkillContent(ctx, p["id"].(string))
	})
	// 技能、专家、连接器的标签目录：各自单飞、各自 ETag，没登录时报各自的不可用
	for kind, unavailable := range configsync.TagKinds() {
		a.withConfigReadParams("_monkeyai/resources/"+kind+"/tags", func(ctx context.Context, p params) (any, error) {
			if a.resources == nil {
				return nil, errors.New(unavailable)
			}
			return a.resources.Tags(ctx, kind)
		})
	}
	// 头像与图标按目录 id 读取：路径只取自目录行，界面不能让 runtime 带凭证去读任意地址
	a.withConfigReadParams("_monkeyai/resources/image", func(ctx context.Context, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("resource_image_unavailable")
		}
		return a.resources.ResourceImage(ctx, p["kind"].(string), p["id"].(string), optionalText(p["expectedPath"]))
	})
	a.withParams("_monkeyai/resources/skills/prepare", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("skill_unavailable")
		}
		if err := a.resources.EnsureSkill(ctx, p["id"].(string), 1); err != nil {
			return nil, err
		}
		a.sessions.Resources().RefreshCatalogs()
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return map[string]any{}, nil
	})
	a.withConfigReadParams("_monkeyai/resources/skills/packages", func(ctx context.Context, p params) (any, error) {
		ids := stringList(p["ids"])
		if len(ids) > 500 {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidParams, Message: "Invalid params", Data: "Too many skill IDs"}
		}
		if a.resources == nil {
			return []any{}, nil
		}
		return a.resources.SkillStates(ids), nil
	})
	a.withParams("_monkeyai/resources/skills/retry", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("skill_unavailable")
		}
		id := p["id"].(string)
		go func() {
			if err := a.resources.RetrySkill(context.Background(), id); err != nil {
				a.log(err.Error())
				return
			}
			a.sessions.Resources().RefreshCatalogs()
			a.broadcast("_monkeyai/config/changed", map[string]any{})
		}()
		return map[string]any{}, nil
	})
	a.withConfigReadParams("_monkeyai/resources/skills/manifest", func(ctx context.Context, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.SkillManifest(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/resources/skills/discover", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return store.InspectSkillImports(stringList(p["paths"])), nil
	})
	a.withParams("_monkeyai/resources/skills/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		id := optionalText(p["id"])
		detail, err := a.resourceClient.ImportSkill(ctx, p["path"].(string), id, optionalText(p["etag"]))
		if err != nil {
			return nil, skillUploadError(err)
		}
		a.afterResourceWrite(ctx, "skill", id, detail, catalogRefreshMode(p))
		return map[string]any{"result": detail, "config": a.catalogWriteReply(ctx, conn, p)}, nil
	})
	a.withParams("_monkeyai/resources/skills/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		detail, err := a.resourceClient.CreateSkill(ctx, p["name"].(string), p["description"].(string), p["content"].(string))
		if err != nil {
			return nil, skillUploadError(err)
		}
		a.afterResourceWrite(ctx, "skill", "", detail, catalogRefreshMode(p))
		return map[string]any{"result": detail, "config": a.catalogWriteReply(ctx, conn, p)}, nil
	})
	a.withParams("_monkeyai/resources/member-policy", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("auth_required")
		}
		if !a.accountMatches(p) {
			return nil, jsonrpc.InvalidRequest("account_changed")
		}
		policy, err := a.api.MemberPolicy(ctx)
		if err != nil {
			return nil, err
		}
		if policy == nil {
			return map[string]bool{"unsupported": true}, nil
		}
		return map[string]any{"value": policy}, nil
	})

	a.withParams("_monkeyai/resources/recipients", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		kind := p["kind"].(string)
		if kind == "model" {
			return catalog.GetModelRecipients(ctx, p["id"].(string))
		}
		return a.resourceClient.Recipients(ctx, kind, p["id"].(string))
	})
	a.withParams("_monkeyai/resources/share", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		kind := p["kind"].(string)
		remove, _ := p["remove"].(bool)
		if kind == "model" {
			catalog, err := a.requireCatalog()
			if err != nil {
				return nil, err
			}
			method := "POST"
			if remove {
				method = "DELETE"
			}
			result, err := catalog.ChangeModelSharing(ctx, p["id"].(string), stringList(p["user_ids"]), stringList(p["group_ids"]), method)
			if err != nil {
				return nil, err
			}
			return map[string]any{"config": a.configReply(ctx, conn), "result": result}, nil
		}
		return a.resourceMutation(ctx, conn, p, kind, func(client *controlplane.ResourceClient) (any, error) {
			return client.Share(ctx, kind, p["id"].(string), stringList(p["user_ids"]), stringList(p["group_ids"]), remove)
		})
	})
	a.withParams("_monkeyai/resources/connectors/credentials", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.Credentials(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/resources/connectors/credentials/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.Credential(ctx, p["id"].(string), p["credentialId"].(string))
	})
	a.withParams("_monkeyai/resources/connectors/credentials/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, conn, p, "connector", func(client *controlplane.ResourceClient) (any, error) {
			return client.CreateCredential(ctx, p["id"].(string), p["input"])
		})
	})
	a.withParams("_monkeyai/resources/connectors/credentials/update", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, conn, p, "connector", func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.UpdateCredential(ctx, p["id"].(string), p["credentialId"].(string), p["input"], p["etag"].(string))
			if err != nil {
				return nil, err
			}
			return detail, nil
		})
	})
	a.withParams("_monkeyai/resources/connectors/credentials/revoke", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, conn, p, "connector", func(client *controlplane.ResourceClient) (any, error) {
			return nil, client.RevokeCredential(ctx, p["id"].(string), p["credentialId"].(string), p["etag"].(string))
		})
	})
	a.withParams("_monkeyai/resources/connectors/test", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, conn, p, "connector", func(client *controlplane.ResourceClient) (any, error) {
			return client.TestConnector(ctx, p["id"].(string), optionalText(p["credentialId"]))
		})
	})
	a.withParams("_monkeyai/resources/connectors/tools", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.Tools(ctx, p["id"].(string), optionalText(p["credentialId"]))
	})
	a.withParams("_monkeyai/resources/connectors/authorize", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.AuthorizeConnector(ctx, p["id"].(string), p["name"].(string), optionalText(p["credentialId"]), optionalText(p["etag"]))
	})
	a.withParams("_monkeyai/resources/connectors/authorization", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.Authorization(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/config/mcp/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		servers := []store.MCPServer{}
		if raw, present := p["servers"]; present && raw != nil {
			data, _ := json.Marshal(raw)
			if err := json.Unmarshal(data, &servers); err != nil {
				return nil, &jsonrpc.Error{Code: -32000, Message: "Invalid MCP server"}
			}
		}
		// 每条服务器的形状由 LocalConfig.SetMcp 校验；拒绝覆盖的原因要让界面看到，不能藏在 Internal error 信封里
		if _, err := a.local.SetMcp(servers); err != nil {
			return nil, &jsonrpc.Error{Code: -32000, Message: err.Error()}
		}
		return a.afterLocalChange(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/config/mcp/test", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		var server store.MCPServer
		data, _ := json.Marshal(p["server"])
		if err := json.Unmarshal(data, &server); err != nil {
			return nil, &jsonrpc.Error{Code: -32000, Message: "Invalid MCP server"}
		}
		// 配置不合法的原因要让界面看到；连不上不是错误，是测试结果
		resolved, err := a.local.ResolveMcp(server)
		if err != nil {
			return nil, &jsonrpc.Error{Code: -32000, Message: err.Error()}
		}
		result, err := discovery.ProbeMcpServer(ctx, resolved, discovery.ProbeOptions{ClientInfo: &discovery.ClientInfo{Name: "monkeyai", Version: Version}})
		if err != nil {
			return nil, &jsonrpc.Error{Code: -32000, Message: err.Error()}
		}
		return result, nil
	})
	a.withParams("_monkeyai/config/rules/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := a.local.SetMyRules(optionalText(p["content"])); err != nil {
			return nil, err
		}
		return a.afterLocalChange(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/config/workspace/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		next := stringList(p["additional_directories"])
		previous := append([]string{}, a.local.AdditionalDirectories()...)
		sortedNext := append([]string{}, next...)
		sort.Strings(previous)
		sort.Strings(sortedNext)
		changed := strings.Join(previous, "\x00") != strings.Join(sortedNext, "\x00")
		if _, err := a.local.SetAdditionalDirectories(next); err != nil {
			return nil, err
		}
		// 引擎只在启动时读取这组目录：已经在跑的引擎要重启才会看到新值，由界面提示用户
		view := a.configReply(ctx, conn)
		view["requiresRestart"] = changed && a.engine.Info() != nil
		return view, nil
	})
	a.withParams("_monkeyai/config/experts/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		reserved := map[string]bool{}
		for _, expert := range a.library.Snapshot().Experts {
			if expert.Capability != "" {
				reserved[expert.ID] = true
			}
		}
		if a.resources != nil {
			for _, expert := range a.resources.ServerExperts() {
				reserved[expert.ID] = true
			}
		}
		if _, err := session.SetLocalExperts(a.opts.ProfileDir, listAny(p["experts"]), reserved); err != nil {
			return nil, err
		}
		return a.afterLocalChange(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/config/skills/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := session.ImportLocalSkill(a.opts.ProfileDir, p["path"].(string)); err != nil {
			return nil, err
		}
		return a.afterLocalChange(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/config/skills/remove", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		session.RemoveLocalSkill(a.opts.ProfileDir, p["name"].(string))
		return a.afterLocalChange(ctx, conn, p), nil
	})
	a.withParams("_monkeyai/billing/account", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.billing == nil {
			return map[string]any{"data": nil, "error": "unsupported"}, nil
		}
		refresh, _ := p["refresh"].(bool)
		return a.billing.Overview(ctx, refresh), nil
	})
	a.withParams("_monkeyai/billing/entries", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		// 参数不合法先拒绝，没登录服务器再说不支持（与 TS 的校验顺序一致）
		if err := billing.ValidateEntriesQuery(p); err != nil {
			return nil, err
		}
		if a.billing == nil {
			return map[string]any{"data": nil, "error": "unsupported"}, nil
		}
		return a.billing.Entries(ctx, p)
	})
	a.withParams("_monkeyai/feedback/submit", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := billing.ValidateFeedback(p); err != nil {
			return nil, err
		}
		if a.feedback == nil {
			return map[string]any{"data": nil, "error": "unsupported"}, nil
		}
		return a.feedback.Submit(ctx, p)
	})
}

// skillPreparation 是后台准备一个默认技能的任务。
type skillPreparation struct {
	cancel context.CancelFunc
}

// prepareDefaultSkills：设置页刚勾上的默认服务端技能在后台准备，取消勾选就停下。
func (a *App) prepareDefaultSkills(previous, next store.ResourcePreferences) {
	if a.resources == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, preparation := range a.defaultSkillPreparations {
		if !next.Enabled[id] {
			preparation.cancel()
			delete(a.defaultSkillPreparations, id)
		}
	}
	for id, enabled := range next.Enabled {
		if !enabled || previous.Enabled[id] || !strings.HasPrefix(id, "skill/server/") {
			continue
		}
		ctx, cancel := context.WithCancel(context.Background())
		preparation := &skillPreparation{cancel: cancel}
		a.defaultSkillPreparations[id] = preparation
		go func(id string) {
			err := a.resources.EnsureSkill(ctx, strings.TrimPrefix(id, "skill/server/"), 0)
			a.mu.Lock()
			if a.defaultSkillPreparations[id] == preparation {
				delete(a.defaultSkillPreparations, id)
			}
			a.mu.Unlock()
			if ctx.Err() != nil || a.isClosing() {
				return
			}
			if err != nil {
				a.log(err.Error())
				return
			}
			a.sessions.Resources().RefreshCatalogs()
			a.broadcast("_monkeyai/config/changed", map[string]any{})
		}(id)
	}
}
