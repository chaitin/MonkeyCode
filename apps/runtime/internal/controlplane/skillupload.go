/**
 * [INPUT]: 依赖 API 认证传输、资源版本与所有权校验，以及 store 技能预检和 ZIP 规范化。
 * [OUTPUT]: 提供技能创建、导入与替换；ErrSkillPackageRejected 保留服务端拒绝分类和有界原因摘要。 上传请求使用两分钟预算。
 * [POS]: ResourceClient 的技能上传边界；校验失败不上传，明确拒绝不丢失具体原因，不透传响应正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"bytes"
	"context"
	"errors"
	"mime/multipart"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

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
	response, err := c.fetchDetail(ctx, path, RequestOptions{Method: method, Headers: headers, Body: body.Bytes(), Timeout: 2 * time.Minute})
	if err != nil {
		// 只保留已净化的 message 摘要；不透传 JSON 正文、references 或堆栈。
		var failure *Error
		if errors.As(err, &failure) && (failure.Status == http.StatusBadRequest || failure.Status == http.StatusRequestEntityTooLarge) {
			return nil, &skillPackageRejection{status: failure.Status, detail: failure.Detail}
		}
		return nil, err
	}
	return c.detail(response, resourceID)
}

// ErrSkillPackageRejected 标记明确的服务端拒绝；具体原因由安全摘要补充。
var ErrSkillPackageRejected = errors.New("skill_package_rejected")

type skillPackageRejection struct {
	status int
	detail string
}

func (e *skillPackageRejection) Error() string {
	if e.detail != "" {
		return "skill_package_rejected: " + e.detail
	}
	if e.status == http.StatusRequestEntityTooLarge {
		return "skill_upload_too_large"
	}
	return ErrSkillPackageRejected.Error()
}

func (e *skillPackageRejection) Unwrap() error { return ErrSkillPackageRejected }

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
