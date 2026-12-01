/**
 * [INPUT]: 依赖 API 的认证请求、store 的资源标识和技能打包。
 * [OUTPUT]: 提供资源读写的正式详情或审核单、含知识库的逐项共享回执和连接器凭证接口；输入校验、公开预览与技能上传由同包独立文件实现。
 * [POS]: 控制面资源客户端；编辑详情核对所有权，修改和删除由个人资源接口在事务中核对所有者和版本。知识库内容校验独立权限，上传计数限于本账号客户端。 作者首版草稿按审核单校验；正式版按 ETag 校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 资源读写（与 server/resource-client.ts 对应）；只读预览走公开接口，编辑器持有的 ETag 原样提交，冲突时不自动覆盖。

var resourcePaths = map[string]string{"rule": "rules", "skill": "skills", "connector": "connectors", "expert": "experts"}
var shareableResources = map[string]bool{"rule": true, "skill": true, "connector": true, "expert": true, "kb": true}
var etagPattern = regexp.MustCompile(`^"[1-9]\d*"$`)
var headerNamePattern = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")

// ResourceDetail 是带版本的资源详情。
type ResourceDetail struct {
	Resource map[string]any `json:"resource,omitempty"`
	ETag     string         `json:"etag,omitempty"`
	*ApprovalReceipt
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

// ResourceClient 读写账号资源；普通资源校验创建者，知识库区分内容与整库权限。
type ResourceClient struct {
	importUploads sync.Map // 当前账号的在途上传，以库路径和上传键隔离。
	api           *API
	userID        string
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

func (c *ResourceClient) detail(response *http.Response, id string, editing bool) (*ResourceDetail, error) {
	var resource map[string]any
	if err := readJSONBody(response, &resource); err != nil {
		return nil, errors.New("Invalid resource detail")
	}
	etag := response.Header.Get("ETag")
	if editing && etag == "" && IsOwnerCreationDraft(resource, id, c.userID) {
		return &ResourceDetail{Resource: resource}, nil
	}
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
	return c.get(ctx, kind, id, false)
}

// GetForEdit 允许作者打开首版草稿，其他读取者继续要求正式版本。
func (c *ResourceClient) GetForEdit(ctx context.Context, kind, id string) (*ResourceDetail, error) {
	return c.get(ctx, kind, id, true)
}

func (c *ResourceClient) get(ctx context.Context, kind, id string, editing bool) (*ResourceDetail, error) {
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
	return c.detail(response, resourceID, editing)
}

// Save 新建（id 为空）或更新一个资源；更新时带编辑器持有的 ETag。
func (c *ResourceClient) Save(ctx context.Context, kind string, input any, id, etag string) (*ResourceDetail, error) {
	return c.SaveWithApproval(ctx, kind, input, id, etag, "")
}

// SaveWithApproval 核对首版草稿的审核单。正式资源的更新沿用打开编辑器时的版本。
func (c *ResourceClient) SaveWithApproval(ctx context.Context, kind string, input any, id, etag, approvalID string) (*ResourceDetail, error) {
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
		method = http.MethodPut
		if resourceID, err = store.ResourceID(id); err != nil {
			return nil, err
		}
		if etag == "" && approvalID != "" {
			if _, err := store.ResourceID(approvalID); err != nil {
				return nil, err
			}
			current, readErr := c.GetForEdit(ctx, kind, resourceID)
			if readErr != nil {
				return nil, readErr
			}
			if !IsOwnerCreationDraft(current.Resource, resourceID, c.userID) || current.Resource["approval_id"] != approvalID {
				return nil, errors.New("resource_revision_required")
			}
		} else if headers, err = revisionHeader(etag, ""); err != nil {
			return nil, err
		}
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if _, changed := body["knowledge_base_ids"]; kind == "expert" && changed {
		if err := c.requireExpertFeature(ctx, "knowledge"); err != nil {
			return nil, err
		}
	}
	if _, changed := body["avatar"]; kind == "expert" && changed {
		if err := c.requireExpertAvatarSupport(ctx); err != nil {
			return nil, err
		}
	}
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: method, Headers: headers, Body: encoded})
	if err != nil {
		var failure *Error
		if errors.As(err, &failure) && strings.HasPrefix(failure.Code, "expert_avatar_") {
			failure.Message = failure.Code
		}
		return nil, err
	}
	return c.writeDetail(response, resourceID)
}

// Delete 删一个自己拥有的资源。
func (c *ResourceClient) Delete(ctx context.Context, kind, id, etag string) error {
	headers, err := revisionHeader(etag, "")
	if err != nil {
		return err
	}
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return err
	}
	path, err := endpoint(kind, resourceID)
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

// sharingResource：共享按用户或分组追加或撤销，不使用编辑资源时的 If-Match 版本锁。
func (c *ResourceClient) sharingResource(ctx context.Context, kind, id string) (map[string]any, error) {
	if !shareableResources[kind] {
		return nil, errors.New("Resource type cannot be shared")
	}
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	var path string
	if kind == "kb" {
		path, err = knowledgePath(resourceID, "")
	} else {
		path, err = endpoint(kind, resourceID)
	}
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
type ShareResult struct {
	Results                []ShareOutcome `json:"results,omitempty"`
	UnsharedKnowledgeBases []struct {
		ID     string `json:"id"`
		Name   string `json:"name"`
		Reason string `json:"reason"`
	} `json:"unshared_knowledge_bases,omitempty"`
}

func (c *ResourceClient) Share(ctx context.Context, kind, id string, userIDs, groupIDs []string, remove bool) (*ShareResult, error) {
	if !shareableResources[kind] {
		return nil, errors.New("Resource type cannot be shared")
	}
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	targets, err := ValidateShareTargets(userIDs, groupIDs, c.userID, remove)
	if err != nil {
		return nil, err
	}
	if _, err := c.sharingResource(ctx, kind, resourceID); err != nil {
		return nil, err
	}
	method := http.MethodPost
	if remove {
		method = http.MethodDelete
	}
	return c.api.ChangeShares(ctx, method, kind, resourceID, targets)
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
