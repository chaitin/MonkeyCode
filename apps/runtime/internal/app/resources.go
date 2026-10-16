/**
 * [INPUT]: 依赖控制面资源客户端、本机配置、模型目录与会话资源库。
 * [OUTPUT]: 注册资源操作路由，组装设置视图，并在配置变化后刷新会话资源。
 * [POS]: app 的资源接口适配层；服务端资源交给 ResourceClient，本机偏好交给 LocalConfig。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// 设置页与资源目录：模型操作走服务端，其余本机配置由 LocalConfig 保存；服务端资源的读写经 ResourceClient，
// 改完刷新相关目录与专家目录，再让活动会话热更新。

var resourceDirectories = map[string]string{"rule": "rules", "skill": "skills", "expert": "experts", "connector": "connectors"}

func (a *App) requireCatalog() (*configsync.ConfigSync, error) {
	if a.configSync == nil {
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "需要登录服务器后管理资源"}
	}
	return a.configSync, nil
}

// resourceMutation 跑一次服务端资源写操作：刷新相关目录与专家目录、刷新清单、热更新会话，并随结果带上设置页视图。
func (a *App) resourceMutation(ctx context.Context, kind string, operation func(client *controlplane.ResourceClient) (any, error)) (any, error) {
	if _, err := a.requireCatalog(); err != nil {
		return nil, err
	}
	result, err := operation(a.resourceClient)
	if err != nil {
		return nil, err
	}
	directory := resourceDirectories[kind]
	kinds := []string{"experts"}
	if directory != "experts" {
		kinds = []string{directory, "experts"}
	}
	a.resources.RefreshAfterMutation(ctx, kinds)
	a.sessions.Resources().RefreshCatalogs()
	go a.sessions.Resources().Apply(context.Background())
	out := map[string]any{"config": a.configView()}
	if result != nil {
		out["result"] = result
	}
	return out, nil
}

// skillUploadError 把服务端拒绝技能包转成 skill_package_rejected 原因码：本机不再镜像服务端的文件数等策略限额，
// 界面按码给出可读提示；服务端正文按控制面约定不透传。
func skillUploadError(err error) error {
	if errors.Is(err, controlplane.ErrSkillPackageRejected) {
		return &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "skill_package_rejected"}}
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

// afterLocalChange 让本机配置的变化传到活动会话，再给出设置页视图。
func (a *App) afterLocalChange(ctx context.Context) map[string]any {
	a.sessions.Resources().Apply(ctx)
	return a.configView()
}

func (a *App) registerResources() {
	a.withParams("_monkeyai/config/models/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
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
		if err := catalog.ShareModel(ctx, p["id"].(string), stringList(p["user_ids"]), nil); err != nil {
			return nil, err
		}
		return a.configView(), nil
	})
	a.withParams("_monkeyai/config/models/unshare", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		if err := catalog.RevokeModelShare(ctx, p["id"].(string), stringList(p["user_ids"]), nil); err != nil {
			return nil, err
		}
		return a.configView(), nil
	})
	a.withParams("_monkeyai/config/models/save", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		if _, err := catalog.SaveModel(ctx, optionalText(p["id"]), p["input"]); err != nil {
			return nil, err
		}
		return a.configView(), nil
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
		results, err := catalog.CreateModels(ctx, p["inputs"])
		if err != nil {
			return nil, err
		}
		return map[string]any{"results": results, "config": a.configView()}, nil
	})
	a.withParams("_monkeyai/config/models/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		catalog, err := a.requireCatalog()
		if err != nil {
			return nil, err
		}
		id := p["id"].(string)
		if err := catalog.DeleteModel(ctx, id); err != nil {
			return nil, err
		}
		if a.local.DefaultModel() == id {
			_ = a.local.SetDefaultModel("")
		}
		return a.configView(), nil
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
		return a.configView(), nil
	})
	a.withParams("_monkeyai/resources/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.Get(ctx, p["kind"].(string), p["id"].(string))
	})
	a.withParams("_monkeyai/resources/experts/details", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.ExpertDetails(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/resources/save", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		kind := p["kind"].(string)
		return a.resourceMutation(ctx, kind, func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.Save(ctx, kind, p["input"], optionalText(p["id"]), optionalText(p["etag"]))
			if err != nil {
				return nil, err
			}
			return detail, nil
		})
	})
	a.withParams("_monkeyai/resources/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		kind := p["kind"].(string)
		return a.resourceMutation(ctx, kind, func(client *controlplane.ResourceClient) (any, error) {
			return nil, client.Delete(ctx, kind, p["id"].(string), p["etag"].(string))
		})
	})
	a.withParams("_monkeyai/resources/skills/content", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("skill_content_unavailable")
		}
		return a.resources.SkillContent(ctx, p["id"].(string))
	})
	// 技能、专家、连接器的标签目录：各自单飞、各自 ETag，没登录时报各自的不可用
	for kind, unavailable := range configsync.TagKinds() {
		a.withParams("_monkeyai/resources/"+kind+"/tags", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
			if a.resources == nil {
				return nil, errors.New(unavailable)
			}
			return a.resources.Tags(ctx, kind)
		})
	}
	// 头像与图标按目录 id 读取：路径只取自目录行，界面不能让 runtime 带凭证去读任意地址
	a.withParams("_monkeyai/resources/image", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.resources == nil {
			return nil, errors.New("resource_image_unavailable")
		}
		return a.resources.ResourceImage(ctx, p["kind"].(string), p["id"].(string))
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
	a.withParams("_monkeyai/resources/skills/packages", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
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
	a.withParams("_monkeyai/resources/skills/manifest", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return a.resourceClient.SkillManifest(ctx, p["id"].(string))
	})
	a.withParams("_monkeyai/resources/skills/discover", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return store.InspectSkillImports(stringList(p["paths"])), nil
	})
	a.withParams("_monkeyai/resources/skills/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, "skill", func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.ImportSkill(ctx, p["path"].(string), optionalText(p["id"]), optionalText(p["etag"]))
			if err != nil {
				return nil, skillUploadError(err)
			}
			return detail, nil
		})
	})
	a.withParams("_monkeyai/resources/skills/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, "skill", func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.CreateSkill(ctx, p["name"].(string), p["description"].(string), p["content"].(string))
			if err != nil {
				return nil, skillUploadError(err)
			}
			return detail, nil
		})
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
			if remove {
				err = catalog.RevokeModelShare(ctx, p["id"].(string), stringList(p["user_ids"]), stringList(p["group_ids"]))
			} else {
				err = catalog.ShareModel(ctx, p["id"].(string), stringList(p["user_ids"]), stringList(p["group_ids"]))
			}
			if err != nil {
				return nil, err
			}
			return map[string]any{"config": a.configView()}, nil
		}
		return a.resourceMutation(ctx, kind, func(client *controlplane.ResourceClient) (any, error) {
			return nil, client.Share(ctx, kind, p["id"].(string), stringList(p["user_ids"]), stringList(p["group_ids"]), remove)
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
		return a.resourceMutation(ctx, "connector", func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.CreateCredential(ctx, p["id"].(string), p["input"])
			if err != nil {
				return nil, err
			}
			return detail, nil
		})
	})
	a.withParams("_monkeyai/resources/connectors/credentials/update", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, "connector", func(client *controlplane.ResourceClient) (any, error) {
			detail, err := client.UpdateCredential(ctx, p["id"].(string), p["credentialId"].(string), p["input"], p["etag"].(string))
			if err != nil {
				return nil, err
			}
			return detail, nil
		})
	})
	a.withParams("_monkeyai/resources/connectors/credentials/revoke", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, "connector", func(client *controlplane.ResourceClient) (any, error) {
			return nil, client.RevokeCredential(ctx, p["id"].(string), p["credentialId"].(string), p["etag"].(string))
		})
	})
	a.withParams("_monkeyai/resources/connectors/test", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.resourceMutation(ctx, "connector", func(client *controlplane.ResourceClient) (any, error) {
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
		return a.afterLocalChange(ctx), nil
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
		return a.afterLocalChange(ctx), nil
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
		view := a.configView()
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
		return a.afterLocalChange(ctx), nil
	})
	a.withParams("_monkeyai/config/skills/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := session.ImportLocalSkill(a.opts.ProfileDir, p["path"].(string)); err != nil {
			return nil, err
		}
		return a.afterLocalChange(ctx), nil
	})
	a.withParams("_monkeyai/config/skills/remove", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		session.RemoveLocalSkill(a.opts.ProfileDir, p["name"].(string))
		return a.afterLocalChange(ctx), nil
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

// modelsCatalog 给资源清单用的模型列表，以及目录是否就绪。
func (a *App) modelsCatalog() ([]session.CatalogResource, bool) {
	out := []session.CatalogResource{}
	for _, model := range a.models.List() {
		data, _ := json.Marshal(model)
		var raw map[string]any
		_ = json.Unmarshal(data, &raw)
		entry := session.CatalogResource{ID: model.ID, Name: model.DisplayName, Scope: model.Scope, Origin: model.Origin, OwnershipType: model.OwnershipType, Revision: raw["revision"]}
		if user, ok := raw["user"].(map[string]any); ok {
			entry.User = user
		}
		if shared, ok := raw["shared_users"].([]any); ok {
			entry.SharedUsers = shared
		}
		if shared, ok := raw["shared_groups"].([]any); ok {
			entry.SharedGroups = shared
		}
		out = append(out, entry)
	}
	ready := a.configSync != nil && a.configSync.Status().Version != nil
	return out, ready
}

func toMap(value any) map[string]any {
	data, _ := json.Marshal(value)
	var out map[string]any
	_ = json.Unmarshal(data, &out)
	if out == nil {
		out = map[string]any{}
	}
	return out
}

// missingExpertSkills：本机专家引用的技能已被确认删除（目录同步成功且不再列出）；目录没同步成功时不下结论。
func (a *App) missingExpertSkills() map[string]any {
	out := map[string]any{}
	if a.resources == nil || !a.resources.SkillsConfirmed() {
		return out
	}
	experts, _ := session.LocalExperts(a.opts.ProfileDir)
	for _, expert := range experts {
		missing := []map[string]any{}
		for _, id := range expert.SkillIDs {
			if !strings.HasPrefix(id, "skill/server/") || a.resources.SkillListed(strings.TrimPrefix(id, "skill/server/")) {
				continue
			}
			var name any
			if found := a.resources.SkillName(strings.TrimPrefix(id, "skill/server/")); found != "" {
				name = found
			} else if found := a.library.ExpertSkillName(expert.ID, id); found != "" {
				name = found
			}
			missing = append(missing, map[string]any{"id": id, "name": name})
		}
		if len(missing) > 0 {
			out[expert.ID] = missing
		}
	}
	return out
}

// configView 是设置页视图。
func (a *App) configView() map[string]any {
	a.mu.Lock()
	a.viewRev++
	revision := a.viewRev
	a.mu.Unlock()
	library := a.library.Snapshot()
	source := a.resources
	var serverSkills []configsync.ServerSkill
	var serverExperts []configsync.ServerExpert
	var serverRules []configsync.ServerRule
	var connectors []map[string]any
	if source != nil {
		serverSkills = source.ServerSkills()
		serverExperts = source.ServerExperts()
		serverRules = source.ServerRules()
		connectors = source.Connectors()
	}
	serverExpertIDs := map[string]bool{}
	for _, expert := range serverExperts {
		serverExpertIDs[expert.ID] = true
	}
	skillMetadata := map[string]map[string]any{}
	for _, skill := range serverSkills {
		name := skill.Name
		if skill.CommandName != nil {
			name = *skill.CommandName
		}
		invokable := false
		if skill.Invokable != nil {
			invokable = *skill.Invokable
		}
		skillMetadata["skill/server/"+skill.ID] = map[string]any{"id": "skill/server/" + skill.ID, "name": name, "description": skill.Description, "invokable": invokable}
	}
	for _, skill := range library.Skills {
		if skill.Error != "" {
			continue
		}
		name := skill.Name
		if skill.CommandName != "" {
			name = skill.CommandName
		}
		invokable := false
		if skill.Invokable != nil {
			invokable = *skill.Invokable
		}
		skillMetadata[skill.ID] = map[string]any{"id": skill.ID, "name": name, "description": skill.Description, "invokable": invokable}
	}
	resourceSkills := []map[string]any{}
	for _, skill := range library.Skills {
		resourceSkills = append(resourceSkills, toMap(skill))
	}
	expertSummaries := []map[string]any{}
	for _, e := range library.Experts {
		if e.Server {
			continue
		}
		ready := e.Enabled && e.Error == ""
		recoverable := false
		if e.Error == "expert_skill_unavailable" {
			recoverable = true
			for _, id := range e.Definition.SkillIDs {
				if _, ok := skillMetadata[id]; !ok {
					recoverable = false
				}
			}
		}
		if !ready && !recoverable {
			continue
		}
		var skills any = e.Skills
		if !e.Enabled {
			list := []map[string]any{}
			for _, id := range e.Definition.SkillIDs {
				list = append(list, skillMetadata[id])
			}
			skills = list
		}
		summary := map[string]any{"id": e.ID, "name": e.Definition.Name, "description": e.Definition.Description, "skills": skills, "ruleIds": e.Definition.RuleIDs, "connectors": e.Definition.Connectors, "scope": e.Scope, "origin": e.Origin}
		if e.User != nil {
			summary["user"] = e.User
		}
		if e.OwnershipType != "" {
			summary["ownership_type"] = e.OwnershipType
		}
		expertSummaries = append(expertSummaries, summary)
	}
	for _, e := range serverExperts {
		if !e.Available {
			continue
		}
		summary := map[string]any{"id": e.ID, "name": e.Name, "description": e.Description, "scope": e.Scope, "origin": e.Origin}
		for key, value := range configsync.ExpertDisplay(e) {
			summary[key] = value
		}
		skills := []map[string]any{}
		if m := e.Manifest; m != nil {
			// 技能名是命令名不翻译；显示名与翻译放在 title、name_i18n、description_i18n
			display := configsync.ExpertSkillDisplay(e)
			for _, skill := range m.Skills {
				name := skill.Name
				if skill.CommandName != nil {
					name = *skill.CommandName
				}
				item := map[string]any{"id": "skill/server/" + skill.ID, "name": name, "description": skill.Description}
				if skill.Invokable != nil {
					item["invokable"] = *skill.Invokable
				}
				for key, value := range display["skill/server/"+skill.ID] {
					item[key] = value
				}
				skills = append(skills, item)
			}
			ruleIDs := []any{}
			for _, rule := range m.Rules {
				ruleIDs = append(ruleIDs, rule["id"])
			}
			summary["ruleIds"] = ruleIDs
			deps := []map[string]any{}
			for _, connector := range m.Connectors {
				deps = append(deps, map[string]any{"connector_id": connector["id"], "required": connector["required"], "tool_allowlist": connector["tool_allowlist"], "tool_denylist": connector["tool_denylist"]})
			}
			summary["connectors"] = deps
		}
		summary["skills"] = skills
		if e.User != nil {
			summary["user"] = e.User
		}
		if e.OwnershipType != "" {
			summary["ownership_type"] = e.OwnershipType
		}
		expertSummaries = append(expertSummaries, summary)
	}
	compiledByID := map[string]*session.CompiledExpert{}
	for i := range library.Experts {
		compiledByID[library.Experts[i].ID] = &library.Experts[i]
	}
	serverSkillRows := []map[string]any{}
	for _, skill := range serverSkills {
		row := toMap(skill)
		delete(row, "package_dir")
		row["resourceId"] = "skill/server/" + skill.ID
		row["ready"] = source.SkillPrepared(skill.ID, nil)
		serverSkillRows = append(serverSkillRows, row)
	}
	serverExpertRows := []map[string]any{}
	for _, expert := range serverExperts {
		row := toMap(expert)
		delete(row, "manifest")
		issues := []any{}
		for _, issue := range expert.Issues {
			issues = append(issues, issue)
		}
		if compiled := compiledByID[expert.ID]; expert.Prepared && compiled != nil && compiled.Error != "" {
			issues = append(issues, compiled.Error)
		}
		row["issues"] = issues
		row["prompt"] = ""
		row["default_model_id"] = ""
		names := []string{}
		if m := expert.Manifest; m != nil {
			row["prompt"] = m.Prompt
			if m.DefaultModelID != nil {
				row["default_model_id"] = *m.DefaultModelID
			}
			for _, skill := range m.Skills {
				names = append(names, skill.Name)
			}
		}
		row["skills"] = names
		serverExpertRows = append(serverExpertRows, row)
	}
	// runtimeName 是引擎里的服务名，客户端只拿它对齐会话快照与工具调用；资源选择按服务键记。
	// 本机服务只读一次，名字和列表出自同一份配置
	localServers := a.local.McpView()
	localNames := make([]string, 0, len(localServers))
	for _, server := range localServers {
		localNames = append(localNames, server.Name)
	}
	serverNames := a.library.ServerNamesFor(localNames, nil)
	connectorRows := []map[string]any{}
	for _, connector := range connectors {
		row := map[string]any{}
		for key, value := range connector {
			row[key] = value
		}
		id, _ := connector["id"].(string)
		row["runtimeName"] = serverNames.Connector(id)
		connectorRows = append(connectorRows, row)
	}
	expertsOut := []map[string]any{}
	for _, e := range serverExperts {
		if !e.Available {
			continue
		}
		var item map[string]any
		if compiled := compiledByID[e.ID]; compiled != nil {
			item = toMap(compiled.Definition)
		} else {
			item = map[string]any{"id": e.ID, "name": e.Name, "description": e.Description, "prompt": "", "default_model": "", "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}, "connectors": []any{}}
		}
		if e.OwnershipType != "" {
			item["ownership_type"] = e.OwnershipType
		}
		if e.User != nil {
			item["user"] = e.User
		}
		if e.SharedUsers != nil {
			item["shared_users"] = e.SharedUsers
		}
		if e.SharedGroups != nil {
			item["shared_groups"] = e.SharedGroups
		}
		// experts[] 沿用本机专家定义的类型（tags 是字符串）；服务端专家的标签对象只在 server.experts 与 expertSummaries
		for key, value := range configsync.ExpertDisplay(e) {
			if key != "tags" {
				item[key] = value
			}
		}
		item["source"] = "server"
		expertsOut = append(expertsOut, item)
	}
	for _, e := range library.Experts {
		if e.Capability == "" || !e.Enabled || e.Error != "" {
			continue
		}
		item := toMap(e.Definition)
		item["ownership_type"] = "system"
		item["source"] = "builtin"
		item["scope"] = "team"
		item["origin"] = "local"
		expertsOut = append(expertsOut, item)
	}
	localExperts, _ := session.LocalExperts(a.opts.ProfileDir)
	for _, expert := range localExperts {
		if serverExpertIDs[expert.ID] || a.library.IsCapabilityExpert(expert.ID) {
			continue
		}
		item := toMap(expert)
		item["source"] = "user"
		item["origin"] = "local"
		item["scope"] = "mine"
		expertsOut = append(expertsOut, item)
	}
	expertIssues := map[string]any{}
	for _, expert := range library.Experts {
		if expert.Error != "" {
			expertIssues[expert.ID] = expert.Error
		}
	}
	mcp := []map[string]any{}
	for _, server := range localServers {
		item := toMap(server)
		item["scope"] = "mine"
		item["origin"] = "local"
		item["runtimeName"] = serverNames.Local[server.Name]
		mcp = append(mcp, item)
	}
	var status any
	if a.configSync != nil {
		status = a.configSync.Status()
	}
	var mcpError any
	if errText := a.local.McpError(); errText != "" {
		mcpError = errText
	}
	skills := []map[string]any{}
	for _, skill := range session.LocalSkills(a.opts.ProfileDir) {
		skills = append(skills, toMap(skill))
	}
	var skillPackages any = []any{}
	var syncStatus any = map[string]any{}
	if source != nil {
		skillPackages = source.Packages().States()
		syncStatus = source.Status()
	}
	if serverRules == nil {
		serverRules = []configsync.ServerRule{}
	}
	return map[string]any{
		"viewRevision":        revision,
		"skillPackages":       skillPackages,
		"resourceSyncStatus":  syncStatus,
		"capabilities":        a.capabilities.Summary(),
		"models":              map[string]any{"default_model_id": a.models.DefaultID(), "all": a.models.List(), "thinking": a.local.ModelThinking(), "status": status},
		"mcp":                 mcp,
		"mcpError":            mcpError,
		"rules":               a.local.MyRules(),
		"resourcePreferences": a.local.ResourcePreferences(),
		"resourceSkills":      resourceSkills,
		"resourceRules":       library.Rules,
		"rulesReady":          source == nil || source.RulesReady(),
		"expertSummaries":     expertSummaries,
		"server":              map[string]any{"rules": serverRules, "skills": serverSkillRows, "experts": serverExpertRows, "connectors": connectorRows},
		"workspace":           map[string]any{"additional_directories": a.local.AdditionalDirectories(), "last_workspace": a.local.LastWorkspace()},
		"display":             a.local.DisplayPreferences(),
		"experts":             expertsOut,
		"expertIssues":        expertIssues,
		"expertMissingSkills": a.missingExpertSkills(),
		"skills":              skills,
		"skillsDir":           store.LocalSkillsDir(a.opts.ProfileDir),
		"engineDir":           engine.EngineDir(a.opts.ProfileDir),
	}
}
