/**
 * [INPUT]: 依赖 ConfigSync、控制面请求和 store 资源标识校验。
 * [OUTPUT]: 提供个人对话/图片/视频模型读写、用户搜索和模型共享接口；媒体输入按类型校验，不要求 Token 能力。 设置页可在后台核对模型目录与网关密钥，删除回执立即撤下对应模型。模型和其他资源共用逐项分享回执。
 * [POS]: sync 的模型写入边界。单项与批量写入均校验容量和思考配置，从控制面写回执提取审核单与档位确认结果。编辑其他字段时重读推理开关，让服务端保留当前档位。 审核中的模型读取草稿开关，脱敏地址留空时省略写入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 个人模型的增删改与共享（与 sync/config-sync.ts 的 getModel / saveModel / createModels / deleteModel /
// searchUsers / getModelRecipients / shareModel / revokeModelShare 对应）。服务端仍是授权的最终执行方；
// 模型写入走个人端点；共享按详情核验所有者。

// MaxModelsCreate 是批量新建一次最多的条数。
const MaxModelsCreate = 50

func isSafeInteger(value any) (float64, bool) {
	f, ok := value.(float64)
	if !ok || f != float64(int64(f)) || f > 9007199254740991 || f < -9007199254740991 {
		return 0, false
	}
	return f, true
}

func trimmedString(value any) (string, bool) {
	s, ok := value.(string)
	if !ok || strings.TrimSpace(s) == "" {
		return "", false
	}
	return s, true
}

// validateModelInput 校验并规范化一条模型输入；creating 为真时密钥必填。
func validateModelInput(value any, creating bool) (map[string]any, error) {
	input, ok := value.(map[string]any)
	protocol, _ := input["protocol"].(string)
	if !ok || (!chatProtocol(protocol) && protocol != "image_generation" && protocol != "video_generation") {
		return nil, errors.New("Invalid model protocol")
	}
	modelID, hasModel := trimmedString(input["model_id"])
	displayName, hasName := trimmedString(input["display_name"])
	if !hasModel || !hasName {
		return nil, errors.New("Model and display name are required")
	}
	baseURL, _ := input["base_url"].(string)
	baseURL = strings.TrimSpace(baseURL)
	parsed, err := url.Parse(baseURL)
	_, hasURL := input["base_url"]
	if err != nil || (creating || hasURL) && (parsed.Scheme == "" || parsed.Host == "") {
		return nil, errors.New("Invalid URL")
	}
	if (creating || hasURL) && ((parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil) {
		return nil, errors.New("Invalid upstream URL")
	}
	apiKey, hasKey := input["api_key"]
	if hasKey {
		if _, ok := apiKey.(string); !ok {
			return nil, errors.New("Invalid API key")
		}
	}
	if creating {
		key, _ := apiKey.(string)
		if strings.TrimSpace(key) == "" {
			return nil, errors.New("API key is required")
		}
	}
	body := map[string]any{
		"model_id":     strings.TrimSpace(modelID),
		"display_name": strings.TrimSpace(displayName),
		"protocol":     protocol,
	}
	if hasURL {
		body["base_url"] = strings.TrimRight(baseURL, "/")
	}
	if hasKey {
		body["api_key"] = apiKey
	}
	kind, _ := input["kind"].(string)
	provider, _ := input["provider"].(string)
	if chatProtocol(protocol) {
		if kind != "" && kind != "text" || provider != "" && provider != "passthrough" || input["image_config"] != nil || input["video_config"] != nil {
			return nil, errors.New("Invalid model kind or provider")
		}
		advanced, ok := input["advanced_config"].(map[string]any)
		contextWindow, okContext := isSafeInteger(advanced["context_window_tokens"])
		maxOutput, okOutput := isSafeInteger(advanced["max_output_tokens"])
		supportsVision, okVision := advanced["supports_vision"].(bool)
		if !ok || !okContext || contextWindow <= 0 || !okOutput || maxOutput <= 0 || !okVision {
			return nil, errors.New("Invalid model capabilities")
		}
		if maxOutput >= contextWindow {
			return nil, errors.New("Output limit must be smaller than the context window to leave room for input")
		}
		caps := map[string]any{"context_window_tokens": int64(contextWindow), "max_output_tokens": int64(maxOutput), "supports_vision": supportsVision}
		if raw, present := advanced["supports_reasoning"]; present {
			enabled, ok := raw.(bool)
			if !ok {
				return nil, errors.New("Invalid supports_reasoning")
			}
			caps["supports_reasoning"] = enabled
		}
		if raw, present := advanced["reasoning"]; present {
			if _, ok := readReasoningConfig(raw); !ok || caps["supports_reasoning"] != true {
				return nil, errors.New("Invalid model reasoning configuration")
			}
			caps["reasoning"] = raw
		}
		body["advanced_config"] = caps
		return body, nil
	}
	if input["advanced_config"] != nil {
		return nil, errors.New("Media models do not accept token capabilities")
	}
	if protocol == "image_generation" {
		if kind != "image" || input["video_config"] != nil || !imageProvider(provider) || !validUserImageConfig(input["image_config"]) {
			return nil, errors.New("Invalid image model configuration")
		}
		body["image_config"] = input["image_config"]
	} else {
		if kind != "video" || input["image_config"] != nil || !videoProviderModel(provider, strings.TrimSpace(modelID)) || !validUserVideoConfig(input["video_config"]) || parsed.RawQuery != "" || parsed.Fragment != "" {
			return nil, errors.New("Invalid video model configuration")
		}
		body["video_config"] = input["video_config"]
	}
	body["kind"], body["provider"] = kind, provider
	return body, nil
}

func modelPath(id string) string { return "/api/v1/models/" + url.PathEscape(id) }

// RefreshModelsAfterMutation 等掉在途的目录刷新，再刷新一次：写入后的目录要立刻反映出来。
func (c *ConfigSync) RefreshModelsAfterMutation(ctx context.Context) {
	c.mu.Lock()
	running := c.modelsRun
	c.mu.Unlock()
	if running != nil {
		<-running
	}
	c.refreshModels(context.WithoutCancel(ctx))
}

// 服务端 PUT 需要当前推理开关才能保留档位。编辑其他字段时读取最新开关，旧目录的不透明 ID 同时核验归属。
func (c *ConfigSync) preparePersonalModelWrite(ctx context.Context, id string, caps map[string]any, keepAddress bool, approvalID string) (string, error) {
	normalized, err := store.ResourceID(id)
	preserveReasoning := caps != nil && caps["supports_reasoning"] == nil
	if err == nil {
		id = normalized
		if !preserveReasoning && !keepAddress && approvalID == "" {
			return id, nil
		}
	}
	item, err := c.GetModel(ctx, id)
	if err != nil {
		return "", err
	}
	draft, hasDraft := item["draft"].(map[string]any)
	if approvalID != "" && (!hasDraft || item["approval_id"] != approvalID) || keepAddress && draft["base_url_redacted"] != true {
		return "", errors.New("resource_revision_required")
	}
	if preserveReasoning {
		stored, _ := item["advanced_config"].(map[string]any)
		if hasDraft {
			stored, _ = draft["advanced_config"].(map[string]any)
		}
		if enabled, ok := stored["supports_reasoning"].(bool); ok {
			caps["supports_reasoning"] = enabled
		}
	}
	return id, nil
}

func (c *ConfigSync) refreshAfterModelWrite(ctx context.Context, background bool) {
	if background {
		go c.RefreshModelsAfterMutation(context.WithoutCancel(ctx))
	} else {
		c.RefreshModelsAfterMutation(ctx)
	}
}

// GetModel 读一条个人模型的详情；不是当前用户的模型按错误处理。
func (c *ConfigSync) GetModel(ctx context.Context, id string) (map[string]any, error) {
	var item map[string]any
	if err := c.o.API.Request(ctx, modelPath(id), "GET", nil, &item); err != nil {
		return nil, err
	}
	user, _ := item["user"].(map[string]any)
	userID, _ := user["id"].(string)
	if !controlplane.IsOwnerCreationDraft(item, id, c.o.UserID) && (item["ownership_type"] != "user" || userID != c.o.UserID || item["id"] != id) {
		return nil, errors.New("Model is not owned by the current user")
	}
	c.observeReasoningConfig(item)
	return item, nil
}

// 详情和已生效的写回执也可以确认服务端能力，审核单没有生效配置。
func (c *ConfigSync) observeReasoningConfig(item map[string]any) {
	stored, _ := item["advanced_config"].(map[string]any)
	if stored["supports_reasoning"] != true || stored["reasoning"] == nil {
		return
	}
	if _, valid := readReasoningConfig(stored["reasoning"]); !valid {
		return
	}
	c.mu.Lock()
	if !c.hasReasoningConfig {
		c.hasReasoningConfig = true
		c.cached = nil
	}
	c.mu.Unlock()
}

func readReasoningConfig(raw any) (*models.ReasoningConfig, bool) {
	var config models.ReasoningConfig
	data, err := json.Marshal(raw)
	if err != nil || json.Unmarshal(data, &config) != nil || !config.Valid() {
		return nil, false
	}
	return &config, true
}

// modelWriteReceipt 只返回资源标识、审核单和档位确认结果；不回传上游凭据。
func modelWriteReceipt(body, item map[string]any) map[string]any {
	result := map[string]any{}
	if id, ok := item["id"].(string); ok {
		result["id"] = id
	}
	if approval, ok := item["approval_id"].(string); ok && approval != "" {
		result["approval_id"] = approval
		return result
	}
	requested, _ := body["advanced_config"].(map[string]any)
	if want, ok := readReasoningConfig(requested["reasoning"]); ok {
		stored, _ := item["advanced_config"].(map[string]any)
		got, ok := readReasoningConfig(stored["reasoning"])
		if ok {
			slices.Sort(want.SupportedEfforts)
			slices.Sort(got.SupportedEfforts)
		}
		result["reasoning_saved"] = ok && stored["supports_reasoning"] == true && want.DefaultEffort == got.DefaultEffort && slices.Equal(want.SupportedEfforts, got.SupportedEfforts)
	}
	return result
}

// SaveModel 新建（id 为空）或更新一条个人模型。
func (c *ConfigSync) SaveModel(ctx context.Context, id, approvalID string, input any, background bool) (map[string]any, error) {
	body, err := validateModelInput(input, id == "")
	if err != nil {
		return nil, err
	}
	if id != "" {
		caps, _ := body["advanced_config"].(map[string]any)
		id, err = c.preparePersonalModelWrite(ctx, id, caps, body["base_url"] == nil, approvalID)
		if err != nil {
			return nil, err
		}
	}
	item, err := c.o.API.WritePersonalModel(ctx, id, body)
	if err != nil {
		return nil, err
	}
	c.observeReasoningConfig(item)
	c.refreshAfterModelWrite(ctx, background)
	return modelWriteReceipt(body, item), nil
}

// CreateModels 批量新建：先把每条都按单条规则校验完，任一条不合法就一条都不建；然后逐条 POST 汇报结果，目录只刷新一次。
func (c *ConfigSync) CreateModels(ctx context.Context, inputs any, background bool) ([]map[string]any, error) {
	list, ok := inputs.([]any)
	if !ok || len(list) < 1 || len(list) > MaxModelsCreate {
		return nil, fmt.Errorf("Provide 1–%d models", MaxModelsCreate)
	}
	bodies := make([]map[string]any, 0, len(list))
	for _, input := range list {
		body, err := validateModelInput(input, true)
		if err != nil {
			return nil, err
		}
		bodies = append(bodies, body)
	}
	results := make([]map[string]any, 0, len(bodies))
	for index, body := range bodies {
		item, err := c.o.API.WritePersonalModel(ctx, "", body)
		if err != nil {
			results = append(results, map[string]any{"index": index, "error": err.Error()})
			continue
		}
		c.observeReasoningConfig(item)
		result := modelWriteReceipt(body, item)
		result["index"] = index
		results = append(results, result)
	}
	c.refreshAfterModelWrite(ctx, background)
	return results, nil
}

// DeleteModel 删除一条个人模型。
func (c *ConfigSync) DeleteModel(ctx context.Context, id string, background bool) error {
	id, err := c.preparePersonalModelWrite(ctx, id, nil, false, "")
	if err != nil {
		return err
	}
	if err := c.o.API.Request(ctx, modelPath(id), "DELETE", nil, nil); err != nil {
		return err
	}
	c.mu.Lock()
	c.directory.Forget("models", id)
	c.cached = nil
	c.mu.Unlock()
	if c.OnChanged != nil {
		c.OnChanged()
	}
	c.refreshAfterModelWrite(ctx, background)
	return nil
}

// SearchUsers 按关键字找用户（共享对象候选）；limit 为 0 时取 20。
func (c *ConfigSync) SearchUsers(ctx context.Context, query string, limit int) ([]map[string]any, error) {
	if limit == 0 {
		limit = 20
	}
	q := strings.TrimSpace(query)
	if q == "" || len(q) > 200 {
		return nil, errors.New("User search query must be 1–200 bytes")
	}
	if limit < 1 || limit > 100 {
		return nil, errors.New("User search limit must be 1–100")
	}
	params := url.Values{}
	params.Set("q", q)
	params.Set("limit", fmt.Sprint(limit))
	var response map[string]any
	if err := c.o.API.Request(ctx, "/api/v1/users?"+params.Encode(), "GET", nil, &response); err != nil {
		return nil, err
	}
	rows, ok := response["users"].([]any)
	if !ok {
		return nil, errors.New("Invalid user search response")
	}
	self := strings.ToLower(c.o.UserID)
	seen := map[string]bool{}
	users := []map[string]any{}
	for _, row := range rows {
		user, ok := row.(map[string]any)
		name, hasName := user["name"].(string)
		if !ok || !hasName {
			return nil, errors.New("Invalid user search response")
		}
		rawID, _ := user["id"].(string)
		id, err := store.ResourceID(rawID)
		if err != nil {
			return nil, err
		}
		// email 在契约里是可选的，没有邮箱的用户照样可以被共享
		if id == self || seen[id] {
			continue
		}
		seen[id] = true
		summary := map[string]any{"id": id, "name": name}
		if email, ok := user["email"].(string); ok {
			summary["email"] = email
		}
		users = append(users, summary)
	}
	if len(users) > limit {
		users = users[:limit]
	}
	return users, nil
}

// GetModelRecipients 返回模型直接共享给的用户与分组；缺少摘要时保留 ID，仍允许撤销。
func (c *ConfigSync) GetModelRecipients(ctx context.Context, id string) (*controlplane.ResourceRecipients, error) {
	id, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	model, err := c.GetModel(ctx, id)
	if err != nil {
		return nil, err
	}
	authorization, _ := model["authorization"].(map[string]any)
	rawIDs, ok := authorization["user_ids"].([]any)
	if !ok {
		return nil, errors.New("Invalid model sharing response")
	}
	known := map[string]models.UserSummary{}
	for _, item := range c.Models() {
		if item.ID != id {
			continue
		}
		for _, user := range item.SharedUsers {
			known[strings.ToLower(user.ID)] = user
		}
	}
	seen := map[string]bool{}
	out := []controlplane.UserSummary{}
	for _, raw := range rawIDs {
		value, _ := raw.(string)
		userID, err := store.ResourceID(value)
		if err != nil {
			return nil, err
		}
		if seen[userID] {
			continue
		}
		seen[userID] = true
		summary := controlplane.UserSummary{ID: userID, Name: userID}
		if user, ok := known[userID]; ok {
			if user.Name != "" {
				summary.Name = user.Name
			}
			if user.Email != "" {
				summary.Email = user.Email
			}
		}
		out = append(out, summary)
	}
	groupIDs, ok := authorization["group_ids"].([]any)
	if !ok && authorization["group_ids"] != nil {
		return nil, errors.New("Invalid model sharing response")
	}
	groups, err := controlplane.GroupRecipients(groupIDs, model["shared_groups"])
	if err != nil {
		return nil, err
	}
	return &controlplane.ResourceRecipients{Users: out, Groups: groups}, nil
}

// ShareModel 把模型共享给指定用户与分组。
func (c *ConfigSync) ShareModel(ctx context.Context, id string, userIDs, groupIDs []string) error {
	_, err := c.ChangeModelSharing(ctx, id, userIDs, groupIDs, "POST")
	return err
}

// RevokeModelShare 撤销指定用户与分组的直接授权。
func (c *ConfigSync) RevokeModelShare(ctx context.Context, id string, userIDs, groupIDs []string) error {
	_, err := c.ChangeModelSharing(ctx, id, userIDs, groupIDs, "DELETE")
	return err
}

func (c *ConfigSync) ChangeModelSharing(ctx context.Context, id string, userIDs, groupIDs []string, method string) (*controlplane.ShareResult, error) {
	id, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	targets, err := controlplane.ValidateShareTargets(userIDs, groupIDs, c.o.UserID, method == "DELETE")
	if err != nil {
		return nil, err
	}
	// 接收方不可转共享；请求写入前再次读取详情验证所有权
	if _, err := c.GetModel(ctx, id); err != nil {
		return nil, err
	}
	result, err := c.o.API.ChangeShares(ctx, method, "model", id, targets)
	if err != nil {
		return nil, err
	}
	c.RefreshModelsAfterMutation(ctx)
	return result, nil
}
