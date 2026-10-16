/**
 * [INPUT]: 依赖 API 的认证请求、store 的资源标识和技能打包。
 * [OUTPUT]: 提供资源读写、技能上传、共享和连接器凭证接口；专家只读预览带多语言文本；服务端拒绝技能包时返回 ErrSkillPackageRejected 哨兵，不带正文。
 * [POS]: 控制面资源客户端，写入前核对所有权并提交调用方的 ETag。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 资源读写（与 server/resource-client.ts 对应）；只读预览走公开接口，编辑器持有的 ETag 原样提交，冲突时不自动覆盖。

var resourcePaths = map[string]string{"rule": "rules", "skill": "skills", "connector": "connectors", "expert": "experts"}
var resourceFields = map[string][]string{
	"rule":      {"name", "content"},
	"skill":     {"name", "description", "content", "tag_ids"},
	"connector": {"name", "description", "url", "authorization_mode", "authorization_method", "oauth_config", "oauth_client_secret"},
	"expert":    {"name", "description", "prompt", "default_model_id", "rule_ids", "skill_ids", "connectors"},
}
var shareableResources = map[string]bool{"rule": true, "skill": true, "connector": true, "expert": true}
var etagPattern = regexp.MustCompile(`^"[1-9]\d*"$`)
var headerNamePattern = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")

// ResourceDetail 是带版本的资源详情。
type ResourceDetail struct {
	Resource map[string]any `json:"resource"`
	ETag     string         `json:"etag"`
}

// CredentialDetail 是带版本的凭证详情。
type CredentialDetail struct {
	Credential map[string]any `json:"credential"`
	ETag       string         `json:"etag"`
}

// UserSummary 是共享对象的用户摘要。
type UserSummary struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email,omitempty"`
}

func endpoint(kind, id string) (string, error) {
	segment, ok := resourcePaths[kind]
	if !ok {
		return "", errors.New("Invalid resource type")
	}
	path := "/api/v1/" + segment
	if id != "" {
		resourceID, err := store.ResourceID(id)
		if err != nil {
			return "", err
		}
		path += "/" + resourceID
	}
	return path, nil
}

func revisionHeader(etag, errorCode string) (http.Header, error) {
	if errorCode == "" {
		errorCode = "resource_revision_required"
	}
	if !etagPattern.MatchString(etag) {
		return nil, errors.New(errorCode)
	}
	headers := http.Header{}
	headers.Set("If-Match", etag)
	return headers, nil
}

func httpURL(value any) error {
	raw, ok := value.(string)
	if !ok {
		return errors.New("Invalid connection URL")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return errors.New("Invalid URL")
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil {
		return errors.New("Invalid connection URL")
	}
	return nil
}

func isRecord(value any) (map[string]any, bool) {
	object, ok := value.(map[string]any)
	return object, ok
}

func uniqueIDs(values []any) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, value := range values {
		raw, _ := value.(string)
		id, err := store.ResourceID(raw)
		if err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

func inputFor(kind string, input any, creating bool) (map[string]any, error) {
	source, ok := isRecord(input)
	name, hasName := source["name"].(string)
	if !ok || !hasName || text.Trim(name) == "" || len([]rune(text.Trim(name))) > 200 {
		return nil, errors.New("Resource name must be 1–200 characters")
	}
	body := map[string]any{"name": text.Trim(name)}
	for _, field := range resourceFields[kind] {
		if field == "name" {
			continue
		}
		if value, present := source[field]; present && value != nil {
			body[field] = value
		} else if present && value == nil {
			body[field] = nil
		}
	}
	for _, field := range []string{"description", "content", "prompt", "oauth_client_secret"} {
		if value, present := body[field]; present {
			if _, isString := value.(string); !isString {
				return nil, errors.New("Invalid resource content")
			}
		}
	}
	if kind == "rule" {
		if _, isString := body["content"].(string); !isString {
			return nil, errors.New("Rule content is required")
		}
	}
	if kind == "expert" {
		prompt, hasPrompt := body["prompt"]
		if creating || hasPrompt {
			instructions, isString := prompt.(string)
			if !isString || text.Trim(instructions) == "" {
				return nil, errors.New("Expert instructions are required")
			}
		}
		if value, present := body["default_model_id"]; present {
			if value != nil {
				raw, _ := value.(string)
				id, err := store.ResourceID(raw)
				if err != nil {
					return nil, err
				}
				body["default_model_id"] = id
			}
		}
		for _, field := range []string{"rule_ids", "skill_ids"} {
			value, present := body[field]
			if !present {
				continue
			}
			list, isList := value.([]any)
			if !isList {
				return nil, errors.New("Invalid expert dependencies")
			}
			ids, err := uniqueIDs(list)
			if err != nil {
				return nil, err
			}
			body[field] = ids
		}
		if value, present := body["connectors"]; present {
			list, isList := value.([]any)
			if !isList {
				return nil, errors.New("Invalid expert tool services")
			}
			seen := map[string]bool{}
			connectors := []map[string]any{}
			for _, item := range list {
				record, isRecord := isRecord(item)
				if !isRecord {
					return nil, errors.New("Invalid expert tool service")
				}
				raw, _ := record["connector_id"].(string)
				connectorID, err := store.ResourceID(raw)
				if err != nil {
					return nil, err
				}
				if seen[connectorID] {
					return nil, errors.New("Duplicate expert tool service")
				}
				seen[connectorID] = true
				binding := map[string]any{"connector_id": connectorID}
				if required, present := record["required"]; present {
					flag, isBool := required.(bool)
					if !isBool {
						return nil, errors.New("Invalid expert tool requirement")
					}
					binding["required"] = flag
				}
				for _, field := range []string{"tool_allowlist", "tool_denylist"} {
					names, present := record[field]
					if !present {
						continue
					}
					items, isList := names.([]any)
					if !isList {
						return nil, errors.New("Invalid expert tool filter")
					}
					unique := []string{}
					seenNames := map[string]bool{}
					for _, entry := range items {
						text, isString := entry.(string)
						if !isString {
							return nil, errors.New("Invalid expert tool filter")
						}
						if seenNames[text] {
							continue
						}
						seenNames[text] = true
						unique = append(unique, text)
					}
					binding[field] = unique
				}
				connectors = append(connectors, binding)
			}
			body["connectors"] = connectors
		}
	}
	if value, present := body["tag_ids"]; present {
		list, isList := value.([]any)
		if !isList {
			return nil, errors.New("Invalid skill tags")
		}
		ids, err := uniqueIDs(list)
		if err != nil {
			return nil, err
		}
		body["tag_ids"] = ids
	}
	if kind == "connector" {
		if _, present := body["url"]; creating || present {
			if err := httpURL(body["url"]); err != nil {
				return nil, err
			}
		}
		if mode, present := body["authorization_mode"]; creating || present {
			text, _ := mode.(string)
			if text != "none" && text != "independent" {
				return nil, errors.New("Invalid authorization mode")
			}
		}
		if method, present := body["authorization_method"]; present {
			if method != nil {
				text, _ := method.(string)
				if text != "http_header" && text != "oauth" {
					return nil, errors.New("Invalid authorization method")
				}
			}
		}
		if config, present := body["oauth_config"]; present {
			if _, isRecord := isRecord(config); !isRecord {
				return nil, errors.New("Invalid OAuth configuration")
			}
		}
	}
	return body, nil
}

// ResourceClient 读写账号资源；写入前都先确认资源属于当前用户。
type ResourceClient struct {
	api    *API
	userID string
}

// NewResourceClient 建客户端。
func NewResourceClient(api *API, userID string) *ResourceClient {
	return &ResourceClient{api: api, userID: strings.ToLower(userID)}
}

// fetchDetail：gzip 代理会削弱 ETag；带版本的应答要用强校验值做 If-Match。
func (c *ResourceClient) fetchDetail(ctx context.Context, path string, options RequestOptions) (*http.Response, error) {
	headers := http.Header{}
	for key, values := range options.Headers {
		headers[key] = append([]string{}, values...)
	}
	headers.Set("Accept-Encoding", "identity")
	options.Headers = headers
	return c.api.Fetch(ctx, path, options)
}

func readJSONBody(response *http.Response, out any) error {
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

func userIDOf(resource map[string]any) string {
	user, _ := resource["user"].(map[string]any)
	id, _ := user["id"].(string)
	return strings.ToLower(id)
}

func (c *ResourceClient) owner(resource map[string]any) error {
	if resource["ownership_type"] != "user" || userIDOf(resource) != c.userID {
		return errors.New("Resource is not owned by the current user")
	}
	return nil
}

func safeInteger(value any) (int64, bool) {
	number, ok := value.(float64)
	if !ok || number != float64(int64(number)) {
		return 0, false
	}
	return int64(number), true
}

func (c *ResourceClient) detail(response *http.Response, id string) (*ResourceDetail, error) {
	var resource map[string]any
	if err := readJSONBody(response, &resource); err != nil {
		return nil, errors.New("Invalid resource detail")
	}
	etag := response.Header.Get("ETag")
	if _, err := revisionHeader(etag, "resource_revision_unavailable"); err != nil {
		return nil, err
	}
	revision, ok := safeInteger(resource["revision"])
	resourceID, _ := resource["id"].(string)
	if resource == nil || !ok || revision < 1 || etag != `"`+itoa(revision)+`"` || (id != "" && resourceID != id) {
		return nil, errors.New("Invalid resource detail")
	}
	if _, err := store.ResourceID(resourceID); err != nil {
		return nil, err
	}
	if err := c.owner(resource); err != nil {
		return nil, err
	}
	return &ResourceDetail{Resource: resource, ETag: etag}, nil
}

func itoa(value int64) string {
	data, _ := json.Marshal(value)
	return string(data)
}

// Get 读一个自己拥有的资源的编辑详情。
func (c *ResourceClient) Get(ctx context.Context, kind, id string) (*ResourceDetail, error) {
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	path, err := endpoint(kind, resourceID)
	if err != nil {
		return nil, err
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{})
	if err != nil {
		return nil, err
	}
	return c.detail(response, resourceID)
}

// Save 新建（id 为空）或更新一个资源；更新时带编辑器持有的 ETag。
func (c *ResourceClient) Save(ctx context.Context, kind string, input any, id, etag string) (*ResourceDetail, error) {
	path, err := endpoint(kind, id)
	if err != nil {
		return nil, err
	}
	if kind == "skill" && id == "" {
		return nil, errors.New("Create skills with a ZIP package")
	}
	body, err := inputFor(kind, input, id == "")
	if err != nil {
		return nil, err
	}
	var headers http.Header
	method := http.MethodPost
	resourceID := ""
	if id != "" {
		if headers, err = revisionHeader(etag, ""); err != nil {
			return nil, err
		}
		if _, err := c.Get(ctx, kind, id); err != nil {
			return nil, err
		}
		method = http.MethodPut
		if resourceID, err = store.ResourceID(id); err != nil {
			return nil, err
		}
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: method, Headers: headers, Body: encoded})
	if err != nil {
		return nil, err
	}
	return c.detail(response, resourceID)
}

// Delete 删一个自己拥有的资源。
func (c *ResourceClient) Delete(ctx context.Context, kind, id, etag string) error {
	headers, err := revisionHeader(etag, "")
	if err != nil {
		return err
	}
	if _, err := c.Get(ctx, kind, id); err != nil {
		return err
	}
	path, err := endpoint(kind, id)
	if err != nil {
		return err
	}
	response, err := c.api.Fetch(ctx, path, RequestOptions{Method: http.MethodDelete, Headers: headers})
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, response.Body)
	response.Body.Close()
	return nil
}

// SkillManifest 是技能的公开清单。
func (c *ResourceClient) SkillManifest(ctx context.Context, id string) (map[string]any, error) {
	path, err := endpoint("skill", id)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, path+"/manifest", http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	manifest, _ := raw.(map[string]any)
	_, hasName := manifest["name"].(string)
	_, hasDescription := manifest["description"].(string)
	_, hasContent := manifest["content"].(string)
	_, hasRevision := safeInteger(manifest["revision"])
	if manifest == nil || !hasName || !hasDescription || !hasContent || !hasRevision {
		return nil, errors.New("Invalid skill manifest")
	}
	return manifest, nil
}

func namedItem(value any) (map[string]any, bool) {
	item, ok := isRecord(value)
	if !ok {
		return nil, false
	}
	_, hasID := item["id"].(string)
	_, hasName := item["name"].(string)
	return item, hasID && hasName
}

func stringList(value any) ([]string, bool) {
	list, ok := value.([]any)
	if !ok {
		return nil, false
	}
	out := []string{}
	for _, item := range list {
		text, isString := item.(string)
		if !isString {
			return nil, false
		}
		out = append(out, text)
	}
	return out, true
}

// ExpertDetails 是专家的公开清单；这个公开接口检查使用权限，不像编辑接口只给所有者。
func (c *ResourceClient) ExpertDetails(ctx context.Context, id string) (map[string]any, error) {
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	path, err := endpoint("expert", resourceID)
	if err != nil {
		return nil, err
	}
	response, err := c.api.Fetch(ctx, path+"/manifest", RequestOptions{Timeout: 20 * time.Second})
	if err != nil {
		return nil, err
	}
	var manifest map[string]any
	if err := readJSONBody(response, &manifest); err != nil {
		return nil, errors.New("Invalid expert manifest")
	}
	invalid := errors.New("Invalid expert manifest")
	prompt, hasPrompt := manifest["prompt"].(string)
	version, hasVersion := manifest["version"].(string)
	available, hasAvailable := manifest["available"].(bool)
	if manifest == nil || manifest["expert_id"] != resourceID || !hasPrompt || !hasVersion || !hasAvailable {
		return nil, invalid
	}
	if value, present := manifest["name"]; present {
		if _, isString := value.(string); !isString {
			return nil, invalid
		}
	}
	if value, present := manifest["default_model_id"]; present && value != nil {
		if _, isString := value.(string); !isString {
			return nil, invalid
		}
	}
	rules, ok := manifest["rules"].([]any)
	if !ok {
		return nil, invalid
	}
	outRules := []map[string]any{}
	for _, raw := range rules {
		rule, named := namedItem(raw)
		content, hasContent := rule["content"].(string)
		required, hasRequired := rule["required"].(bool)
		if !named || !hasContent || !hasRequired {
			return nil, invalid
		}
		outRules = append(outRules, withLocalized(map[string]any{"id": rule["id"], "name": rule["name"], "content": content, "required": required}, rule))
	}
	skills, ok := manifest["skills"].([]any)
	if !ok {
		return nil, invalid
	}
	outSkills := []map[string]any{}
	for _, raw := range skills {
		skill, named := namedItem(raw)
		if !named {
			return nil, invalid
		}
		description := ""
		if value, present := skill["description"]; present && value != nil {
			text, isString := value.(string)
			if !isString {
				return nil, invalid
			}
			description = text
		}
		// description 与 required 在契约里是可选的，缺省按空说明、非必需处理
		outSkills = append(outSkills, withLocalized(map[string]any{"id": skill["id"], "name": skill["name"], "description": description}, skill))
	}
	connectors, ok := manifest["connectors"].([]any)
	if !ok {
		return nil, invalid
	}
	outConnectors := []map[string]any{}
	for _, raw := range connectors {
		connector, named := namedItem(raw)
		if !named {
			return nil, invalid
		}
		required := false
		if value, present := connector["required"]; present && value != nil {
			flag, isBool := value.(bool)
			if !isBool {
				return nil, invalid
			}
			required = flag
		}
		allow, deny := []string{}, []string{}
		if value, present := connector["tool_allowlist"]; present && value != nil {
			list, isList := stringList(value)
			if !isList {
				return nil, invalid
			}
			allow = list
		}
		if value, present := connector["tool_denylist"]; present && value != nil {
			list, isList := stringList(value)
			if !isList {
				return nil, invalid
			}
			deny = list
		}
		outConnectors = append(outConnectors, withLocalized(map[string]any{"id": connector["id"], "name": connector["name"], "required": required, "tool_allowlist": allow, "tool_denylist": deny}, connector))
	}
	issues, ok := manifest["issues"].([]any)
	if !ok {
		return nil, invalid
	}
	outIssues := []map[string]any{}
	for _, raw := range issues {
		issue, isRecord := isRecord(raw)
		code, hasCode := issue["code"].(string)
		blocking, hasBlocking := issue["blocking"].(bool)
		if !isRecord || !hasCode || !hasBlocking {
			return nil, invalid
		}
		item := map[string]any{"code": code, "blocking": blocking}
		if value, present := issue["connector_id"]; present {
			connectorID, isString := value.(string)
			if !isString {
				return nil, invalid
			}
			item["connector_id"] = connectorID
		}
		outIssues = append(outIssues, item)
	}
	out := withLocalized(map[string]any{"expert_id": resourceID, "prompt": prompt, "version": version, "available": available, "rules": outRules, "skills": outSkills, "connectors": outConnectors, "issues": outIssues}, manifest)
	if name, present := manifest["name"]; present {
		out["name"] = name
	}
	if model, present := manifest["default_model_id"]; present {
		out["default_model_id"] = model
	}
	return out, nil
}

// withLocalized 把原始条目里可用的多语言文本带进投影；展示字段格式不对只丢自身，不让整份清单失效。
func withLocalized(out map[string]any, raw map[string]any) map[string]any {
	for _, key := range []string{"name_i18n", "description_i18n"} {
		if clean := SanitizeLocalized(raw[key]); clean != nil {
			out[key] = clean
		}
	}
	return out
}

func (c *ResourceClient) upload(ctx context.Context, data []byte, id, etag string) (*ResourceDetail, error) {
	var headers http.Header
	resourceID := ""
	if id != "" {
		var err error
		if headers, err = revisionHeader(etag, ""); err != nil {
			return nil, err
		}
		if _, err := c.Get(ctx, "skill", id); err != nil {
			return nil, err
		}
		if resourceID, err = store.ResourceID(id); err != nil {
			return nil, err
		}
	}
	path, err := endpoint("skill", id)
	if err != nil {
		return nil, err
	}
	method := http.MethodPost
	if id != "" {
		path += "/package"
		method = http.MethodPut
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreatePart(map[string][]string{"Content-Disposition": {`form-data; name="package"; filename="skill.zip"`}, "Content-Type": {"application/zip"}})
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, err
	}
	if err := form.Close(); err != nil {
		return nil, err
	}
	if headers == nil {
		headers = http.Header{}
	}
	headers.Set("Content-Type", form.FormDataContentType())
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: method, Headers: headers, Body: body.Bytes()})
	if err != nil {
		// 服务端按自己的限额和结构规则拒绝包（400，经代理时可能是 413）：本机不镜像这些策略，
		// 只回哨兵让界面给出可读提示；服务端正文按控制面约定不透传。
		if IsStatus(err, http.StatusBadRequest) || IsStatus(err, http.StatusRequestEntityTooLarge) {
			return nil, ErrSkillPackageRejected
		}
		return nil, err
	}
	return c.detail(response, resourceID)
}

// ErrSkillPackageRejected 表示服务端拒绝了上传的技能包：超出服务端限额或包结构不合规。
var ErrSkillPackageRejected = errors.New("Server rejected the skill package")

// ImportSkill 上传本机的技能 ZIP 或目录；id 非空时替换已有技能的包。
func (c *ResourceClient) ImportSkill(ctx context.Context, path, id, etag string) (*ResourceDetail, error) {
	data, err := store.ReadSkillPackage(path)
	if err != nil {
		return nil, err
	}
	return c.upload(ctx, data, id, etag)
}

// CreateSkill 按名称、说明与正文新建一个技能。
func (c *ResourceClient) CreateSkill(ctx context.Context, name, description, content string) (*ResourceDetail, error) {
	data, err := store.CreateSkillPackage(name, description, content)
	if err != nil {
		return nil, err
	}
	return c.upload(ctx, data, "", "")
}

// sharingResource：共享按用户或分组追加或撤销，不使用编辑资源时的 If-Match 版本锁。
func (c *ResourceClient) sharingResource(ctx context.Context, kind, id string) (map[string]any, error) {
	if !shareableResources[kind] {
		return nil, errors.New("Resource type cannot be shared")
	}
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	path, err := endpoint(kind, resourceID)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, path, http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	resource, _ := raw.(map[string]any)
	if resource == nil || resource["id"] != resourceID {
		return nil, errors.New("Invalid sharing response")
	}
	if err := c.owner(resource); err != nil {
		return nil, err
	}
	grants, ok := resource["grants"].([]any)
	if !ok {
		return nil, errors.New("Invalid sharing response")
	}
	for _, grant := range grants {
		if _, isRecord := isRecord(grant); !isRecord {
			return nil, errors.New("Invalid sharing response")
		}
	}
	return resource, nil
}

// Recipients 是资源直接共享给的用户（不含自己）与分组。
func (c *ResourceClient) Recipients(ctx context.Context, kind, id string) (*ResourceRecipients, error) {
	resource, err := c.sharingResource(ctx, kind, id)
	if err != nil {
		return nil, err
	}
	users := map[string]map[string]any{}
	if shared, ok := resource["shared_users"].([]any); ok {
		for _, raw := range shared {
			user, isRecord := isRecord(raw)
			userID, hasID := user["id"].(string)
			_, hasName := user["name"].(string)
			if isRecord && hasID && hasName {
				users[strings.ToLower(userID)] = user
			}
		}
	}
	grants, _ := resource["grants"].([]any)
	seen := map[string]bool{}
	out := []UserSummary{}
	for _, raw := range grants {
		grant, _ := isRecord(raw)
		// 与 TS 的 grant.user_id ? [...] : [] 一致：假值跳过，别的类型按 ID 校验失败
		switch value := grant["user_id"].(type) {
		case nil:
			continue
		case bool:
			if !value {
				continue
			}
		case float64:
			if value == 0 {
				continue
			}
		case string:
			if value == "" {
				continue
			}
		}
		userRaw, _ := grant["user_id"].(string)
		userID, err := store.ResourceID(userRaw)
		if err != nil {
			return nil, err
		}
		if seen[userID] || userID == c.userID {
			seen[userID] = true
			continue
		}
		seen[userID] = true
		summary := UserSummary{ID: userID, Name: userID}
		if user, known := users[userID]; known {
			if name, _ := user["name"].(string); name != "" {
				summary.Name = name
			}
			if email, _ := user["email"].(string); email != "" {
				summary.Email = email
			}
		}
		out = append(out, summary)
	}
	groupIDs := []any{}
	for _, raw := range grants {
		grant, _ := isRecord(raw)
		if id := grant["group_id"]; id != nil && id != "" {
			groupIDs = append(groupIDs, id)
		}
	}
	groups, err := GroupRecipients(groupIDs, resource["shared_groups"])
	if err != nil {
		return nil, err
	}
	return &ResourceRecipients{Users: out, Groups: groups}, nil
}

// Share 把资源共享给用户或分组，或撤销指定的直接授权。
func (c *ResourceClient) Share(ctx context.Context, kind, id string, userIDs, groupIDs []string, remove bool) error {
	if !shareableResources[kind] {
		return errors.New("Resource type cannot be shared")
	}
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return err
	}
	targets, err := ValidateShareTargets(userIDs, groupIDs, c.userID, remove)
	if err != nil {
		return err
	}
	if _, err := c.sharingResource(ctx, kind, resourceID); err != nil {
		return err
	}
	method := http.MethodPost
	if remove {
		method = http.MethodDelete
	}
	return c.api.Request(ctx, "/api/v1/resources/shares", method, targets.Body(kind, resourceID), nil)
}

func (c *ResourceClient) credentialPath(id, credentialID string) (string, error) {
	path, err := endpoint("connector", id)
	if err != nil {
		return "", err
	}
	path += "/credentials"
	if credentialID != "" {
		resourceID, err := store.ResourceID(credentialID)
		if err != nil {
			return "", err
		}
		path += "/" + resourceID
	}
	return path, nil
}

var forbiddenCredentialHeaders = map[string]bool{"host": true, "content-length": true, "connection": true, "transfer-encoding": true, "te": true, "trailer": true, "upgrade": true, "keep-alive": true, "proxy-connection": true, "content-type": true, "accept": true}

func credentialHeaders(value any) (map[string]string, error) {
	invalid := errors.New("Invalid authentication headers")
	headers, ok := isRecord(value)
	if !ok || len(headers) == 0 || len(headers) > 30 {
		return nil, invalid
	}
	seen := map[string]bool{}
	out := map[string]string{}
	for name, raw := range headers {
		lower := strings.ToLower(name)
		text, isString := raw.(string)
		if seen[lower] || !headerNamePattern.MatchString(name) || !isString || strings.ContainsAny(text, "\r\n") || forbiddenCredentialHeaders[lower] || strings.HasPrefix(lower, "mcp-") {
			return nil, invalid
		}
		seen[lower] = true
		out[name] = text
	}
	return out, nil
}

func credentialName(value any) (string, error) {
	name, ok := value.(string)
	trimmed := text.Trim(name)
	if !ok || trimmed == "" || len([]rune(trimmed)) > 128 {
		return "", errors.New("Credential name is required")
	}
	return trimmed, nil
}

func (c *ResourceClient) credentialDetail(response *http.Response, connectorID, credentialID string) (*CredentialDetail, error) {
	var credential map[string]any
	if err := readJSONBody(response, &credential); err != nil {
		return nil, errors.New("Invalid credential detail")
	}
	etag := response.Header.Get("ETag")
	if _, err := revisionHeader(etag, "resource_revision_unavailable"); err != nil {
		return nil, err
	}
	connector, err := store.ResourceID(connectorID)
	if err != nil {
		return nil, err
	}
	expectedCredential := ""
	if credentialID != "" {
		if expectedCredential, err = store.ResourceID(credentialID); err != nil {
			return nil, err
		}
	}
	revision, ok := safeInteger(credential["revision"])
	id, _ := credential["id"].(string)
	if credential == nil || credential["connector_id"] != connector || (credentialID != "" && id != expectedCredential) || userIDOf(credential) != c.userID || !ok || etag != `"`+itoa(revision)+`"` {
		return nil, errors.New("Invalid credential detail")
	}
	if _, err := store.ResourceID(id); err != nil {
		return nil, err
	}
	return &CredentialDetail{Credential: credential, ETag: etag}, nil
}

// Credentials 列出自己在某个连接器上的凭证。
func (c *ResourceClient) Credentials(ctx context.Context, id string) ([]map[string]any, error) {
	path, err := c.credentialPath(id, "")
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, path, http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	connector, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	envelope, _ := raw.(map[string]any)
	items, ok := envelope["items"].([]any)
	if !ok {
		return nil, errors.New("Invalid credentials")
	}
	result := struct{ Items []map[string]any }{Items: []map[string]any{}}
	for _, entry := range items {
		item, isObject := entry.(map[string]any)
		if !isObject {
			return nil, errors.New("Invalid credentials")
		}
		result.Items = append(result.Items, item)
	}
	for _, item := range result.Items {
		if item["connector_id"] != connector || userIDOf(item) != c.userID {
			return nil, errors.New("Invalid credentials")
		}
	}
	return result.Items, nil
}

// Credential 读一条凭证的详情。
func (c *ResourceClient) Credential(ctx context.Context, id, credentialID string) (*CredentialDetail, error) {
	path, err := c.credentialPath(id, credentialID)
	if err != nil {
		return nil, err
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{})
	if err != nil {
		return nil, err
	}
	return c.credentialDetail(response, id, credentialID)
}

// CreateCredential 新建一条 http header 凭证；input 形如 { name, http_headers }。
func (c *ResourceClient) CreateCredential(ctx context.Context, id string, input any) (*CredentialDetail, error) {
	record, _ := isRecord(input)
	name, err := credentialName(record["name"])
	if err != nil {
		return nil, err
	}
	headers, err := credentialHeaders(record["http_headers"])
	if err != nil {
		return nil, err
	}
	path, err := c.credentialPath(id, "")
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(map[string]any{"name": name, "http_headers": headers})
	if err != nil {
		return nil, err
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: http.MethodPost, Body: encoded})
	if err != nil {
		return nil, err
	}
	return c.credentialDetail(response, id, "")
}

// UpdateCredential 改名或换 header；input 形如 { name?, http_headers? }。
func (c *ResourceClient) UpdateCredential(ctx context.Context, id, credentialID string, input any, etag string) (*CredentialDetail, error) {
	record, _ := isRecord(input)
	body := map[string]any{}
	if value, present := record["name"]; present {
		name, err := credentialName(value)
		if err != nil {
			return nil, err
		}
		body["name"] = name
	}
	if value, present := record["http_headers"]; present {
		headers, err := credentialHeaders(value)
		if err != nil {
			return nil, err
		}
		body["http_headers"] = headers
	}
	if len(body) == 0 {
		return nil, errors.New("Credential change is empty")
	}
	headers, err := revisionHeader(etag, "")
	if err != nil {
		return nil, err
	}
	path, err := c.credentialPath(id, credentialID)
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: http.MethodPatch, Headers: headers, Body: encoded})
	if err != nil {
		return nil, err
	}
	return c.credentialDetail(response, id, credentialID)
}

// RevokeCredential 删一条凭证。
func (c *ResourceClient) RevokeCredential(ctx context.Context, id, credentialID, etag string) error {
	headers, err := revisionHeader(etag, "")
	if err != nil {
		return err
	}
	path, err := c.credentialPath(id, credentialID)
	if err != nil {
		return err
	}
	response, err := c.api.Fetch(ctx, path, RequestOptions{Method: http.MethodDelete, Headers: headers})
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, response.Body)
	response.Body.Close()
	return nil
}

func (c *ResourceClient) connectorTarget(id, credentialID string) (string, error) {
	if credentialID != "" {
		return c.credentialPath(id, credentialID)
	}
	return endpoint("connector", id)
}

// TestConnector 让服务端试连一次连接器（或某条凭证）。
func (c *ResourceClient) TestConnector(ctx context.Context, id, credentialID string) (any, error) {
	path, err := c.connectorTarget(id, credentialID)
	if err != nil {
		return nil, err
	}
	var result any
	if err := c.api.Request(ctx, path+"/test", http.MethodPost, nil, &result); err != nil {
		return nil, err
	}
	return result, nil
}

// Tools 列出连接器（或某条凭证）上的工具。
func (c *ResourceClient) Tools(ctx context.Context, id, credentialID string) ([]any, error) {
	path, err := c.connectorTarget(id, credentialID)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, path+"/tools", http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	envelope, _ := raw.(map[string]any)
	items, ok := envelope["items"].([]any)
	if !ok {
		return nil, errors.New("Invalid connector tools")
	}
	return items, nil
}

// AuthorizeConnector 发起 OAuth 授权：新凭证带名字，已有凭证带 ETag。
func (c *ResourceClient) AuthorizeConnector(ctx context.Context, id, name, credentialID, etag string) (map[string]any, error) {
	path, err := c.connectorTarget(id, credentialID)
	if err != nil {
		return nil, err
	}
	options := RequestOptions{Method: http.MethodPost}
	if credentialID != "" {
		if options.Headers, err = revisionHeader(etag, ""); err != nil {
			return nil, err
		}
	} else {
		trimmed, err := credentialName(name)
		if err != nil {
			return nil, err
		}
		if options.Body, err = json.Marshal(map[string]any{"name": trimmed}); err != nil {
			return nil, err
		}
	}
	response, err := c.api.Fetch(ctx, path+"/oauth/authorizations", options)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := readJSONBody(response, &raw); err != nil {
		return nil, err
	}
	result, _ := raw.(map[string]any)
	resultID, _ := result["id"].(string)
	if _, err := store.ResourceID(resultID); err != nil {
		return nil, err
	}
	if err := httpURL(result["authorization_url"]); err != nil {
		return nil, err
	}
	return result, nil
}

// Authorization 查一次授权的状态；服务端新增的状态原样透传，界面只对认识的终态收尾，其余继续轮询。
func (c *ResourceClient) Authorization(ctx context.Context, id string) (map[string]any, error) {
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, "/api/v1/connector-authorizations/"+resourceID, http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	result, _ := raw.(map[string]any)
	status, _ := result["status"].(string)
	if result == nil || result["id"] != id || status == "" {
		return nil, errors.New("Invalid authorization status")
	}
	return result, nil
}
