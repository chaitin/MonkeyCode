// [INPUT]: 依赖当前账号 OAuth、云环境 HTTP 接口和设备身份校验。
// [OUTPUT]: 读取账号环境与预付账务，按原键提交规格、镜像、宿主、目标代次及 runtime 版本。
// [POS]: 云电脑控制面传输；只投影客户端字段，不暴露宿主路径，不自动重做业务操作。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var ErrEnvironmentInput = errors.New("invalid_environment_input")
var ErrEnvironmentResponse = errors.New("invalid_environment_response")
var environmentRequestKey = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$`)

type Environment struct {
	Usage *struct {
		At          string   `json:"at"`
		CPUCores    *float64 `json:"cpu_cores,omitempty"`
		MemoryBytes *uint64  `json:"memory_bytes,omitempty"`
	} `json:"usage,omitempty"`
	UsageStale         bool                `json:"usage_stale,omitempty"`
	RuntimeVersion     string              `json:"runtime_version,omitempty"`
	Billing            *EnvironmentBilling `json:"billing,omitempty"`
	ID                 string              `json:"id"`
	UserID             string              `json:"user_id"`
	Name               string              `json:"name"`
	MachineID          *string             `json:"machine_id"`
	Generation         uint64              `json:"generation"`
	ObservedGeneration uint64              `json:"observed_generation"`
	Desired            string              `json:"desired"`
	Phase              string              `json:"phase"`
	Stale              bool                `json:"stale"`
	RuntimeReady       bool                `json:"runtime_ready"`
	Connectable        bool                `json:"connectable"`
	StorageRetained    bool                `json:"storage_retained"`
	WorkloadVerified   bool                `json:"workload_verified"`
	Reason             string              `json:"reason"`
	Spec               struct {
		Resource struct {
			CPUMillis   uint64 `json:"cpu_millis"`
			MemoryBytes uint64 `json:"memory_bytes"`
		} `json:"resource"`
	} `json:"spec"`
}
type EnvironmentOperation struct {
	Kind          string  `json:"kind,omitempty"`
	TargetVersion string  `json:"target_version,omitempty"`
	ID            string  `json:"id"`
	EnvironmentID string  `json:"environment_id"`
	Generation    uint64  `json:"generation"`
	Desired       string  `json:"desired"`
	Status        string  `json:"status"`
	Reason        string  `json:"reason"`
	CreatedAt     string  `json:"created_at"`
	FinishedAt    *string `json:"finished_at"`
}
type EnvironmentPage[T any] struct {
	Items    []T `json:"items"`
	Page     int `json:"page"`
	PageSize int `json:"page_size"`
}
type EnvironmentReceipt struct {
	Environment Environment          `json:"environment"`
	Operation   EnvironmentOperation `json:"operation"`
}

// 缺失的 false/0 不能冒充有效观察，尤其不能把未提供的 stale 当成新鲜报告。
func (e *Environment) UnmarshalJSON(data []byte) error {
	type wire Environment
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil {
		return ErrEnvironmentResponse
	}
	for _, key := range []string{"id", "user_id", "name", "generation", "observed_generation", "desired", "phase", "stale", "runtime_ready", "connectable", "storage_retained", "workload_verified", "reason", "spec"} {
		if len(fields[key]) == 0 || string(fields[key]) == "null" {
			return ErrEnvironmentResponse
		}
	}
	if _, exists := fields["machine_id"]; !exists {
		return ErrEnvironmentResponse
	}
	return json.Unmarshal(data, (*wire)(e))
}

func validEnvironmentName(name string) bool {
	return len(name) > 0 && len(name) <= 128 && utf8.ValidString(name) && strings.TrimSpace(name) == name && !strings.ContainsFunc(name, unicode.IsControl)
}
func (e Environment) valid(userID string) bool {
	return tunnel.ValidUUID(e.ID) && e.UserID == userID && tunnel.ValidUUID(userID) && validEnvironmentName(e.Name) &&
		(e.MachineID == nil || tunnel.ValidUUID(*e.MachineID)) && e.Generation > 0 && e.Generation <= tunnel.MaxSafeInteger && e.ObservedGeneration <= e.Generation &&
		slices.Contains([]string{"running", "stopped", "deleted"}, e.Desired) &&
		slices.Contains([]string{"pending", "preparing", "starting", "running", "stopping", "stopped", "deleting", "deleted", "failed"}, e.Phase) &&
		e.Spec.Resource.CPUMillis > 0 && e.Spec.Resource.CPUMillis <= tunnel.MaxSafeInteger && e.Spec.Resource.MemoryBytes > 0 && e.Spec.Resource.MemoryBytes <= tunnel.MaxSafeInteger &&
		(!e.Connectable || (e.MachineID != nil && e.RuntimeReady && !e.Stale && e.Desired == "running" && e.Phase == "running" && e.ObservedGeneration == e.Generation))
}
func (o EnvironmentOperation) valid(id string) bool {
	_, createdErr := time.Parse(time.RFC3339Nano, o.CreatedAt)
	if createdErr != nil {
		return false
	}
	if o.FinishedAt != nil {
		if _, err := time.Parse(time.RFC3339Nano, *o.FinishedAt); err != nil {
			return false
		}
	}
	return tunnel.ValidUUID(o.ID) && o.EnvironmentID == id && o.Generation > 0 && o.Generation <= tunnel.MaxSafeInteger &&
		slices.Contains([]string{"running", "stopped", "deleted"}, o.Desired) && slices.Contains([]string{"pending", "succeeded", "failed", "superseded"}, o.Status)
}

func (a *API) environmentJSON(ctx context.Context, path, method string, body any, out any) error {
	var payload []byte
	if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			return ErrEnvironmentInput
		}
	}
	response, err := a.Fetch(ctx, path, RequestOptions{Method: method, Body: payload, NoRedirect: true, Headers: http.Header{"Cache-Control": {"no-store"}}})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	want := http.StatusOK
	if method != http.MethodGet {
		want = http.StatusAccepted
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
	if err != nil || response.StatusCode != want || len(data) > 1<<20 || json.Unmarshal(data, out) != nil {
		return ErrEnvironmentResponse
	}
	return nil
}

func environmentPagePath(path string, page, size int) (string, error) {
	if page < 1 || page > 100000 || size < 1 || size > 100 {
		return "", ErrEnvironmentInput
	}
	return path + "?page=" + strconv.Itoa(page) + "&page_size=" + strconv.Itoa(size), nil
}
func (a *API) ListEnvironments(ctx context.Context, userID string, page, size int) (EnvironmentPage[Environment], error) {
	var out EnvironmentPage[Environment]
	path, err := environmentPagePath("/api/v1/environments", page, size)
	if err != nil {
		return out, err
	}
	if err = a.environmentJSON(ctx, path, http.MethodGet, nil, &out); err != nil {
		return out, err
	}
	if out.Items == nil || out.Page != page || out.PageSize != size || len(out.Items) > size {
		return out, ErrEnvironmentResponse
	}
	seen := map[string]bool{}
	for _, e := range out.Items {
		if !e.valid(userID) || seen[e.ID] {
			return out, ErrEnvironmentResponse
		}
		seen[e.ID] = true
	}
	return out, nil
}
func (a *API) GetEnvironment(ctx context.Context, userID, id string) (Environment, error) {
	var out Environment
	if !tunnel.ValidUUID(id) {
		return out, ErrEnvironmentInput
	}
	err := a.environmentJSON(ctx, "/api/v1/environments/"+id, http.MethodGet, nil, &out)
	if err == nil && (!out.valid(userID) || out.ID != id) {
		err = ErrEnvironmentResponse
	}
	return out, err
}
func (a *API) EnvironmentOperations(ctx context.Context, id string, page, size int) (EnvironmentPage[EnvironmentOperation], error) {
	var out EnvironmentPage[EnvironmentOperation]
	if !tunnel.ValidUUID(id) {
		return out, ErrEnvironmentInput
	}
	path, err := environmentPagePath("/api/v1/environments/"+id+"/operations", page, size)
	if err != nil {
		return out, err
	}
	if err = a.environmentJSON(ctx, path, http.MethodGet, nil, &out); err != nil {
		return out, err
	}
	if out.Items == nil || out.Page != page || out.PageSize != size || len(out.Items) > size {
		return out, ErrEnvironmentResponse
	}
	for _, o := range out.Items {
		if !o.valid(id) {
			return out, ErrEnvironmentResponse
		}
	}
	return out, nil
}

type EnvironmentChange struct {
	Action               string  `json:"action"`
	ID                   string  `json:"id"`
	Name                 string  `json:"name"`
	RequestKey           string  `json:"request_key"`
	Generation           uint64  `json:"generation"`
	SpecificationID      *string `json:"specification_id"`
	SpecificationVersion *uint64 `json:"specification_version"`
	HostID               *string `json:"host_id"`
	ImageID              *string `json:"image_id"`
	Version              string  `json:"version"`
}

func (a *API) MutateEnvironment(ctx context.Context, userID string, change EnvironmentChange) (EnvironmentReceipt, error) {
	action, id, name, key, generation := change.Action, change.ID, change.Name, change.RequestKey, change.Generation
	var out EnvironmentReceipt
	if !environmentRequestKey.MatchString(key) {
		return out, ErrEnvironmentInput
	}
	path, method, desired := "/api/v1/environments", http.MethodPost, "running"
	body := map[string]any{"request_key": key}
	if action == "create" {
		if !validEnvironmentName(name) {
			return out, ErrEnvironmentInput
		}
		body["name"] = name
		// 历史创建只带名称。原键重放必须保留该请求体。
		if change.SpecificationID != nil || change.SpecificationVersion != nil || change.HostID != nil || change.ImageID != nil {
			if change.SpecificationID == nil || !tunnel.ValidUUID(*change.SpecificationID) || change.SpecificationVersion == nil || *change.SpecificationVersion == 0 || *change.SpecificationVersion > tunnel.MaxSafeInteger {
				return out, ErrEnvironmentInput
			}
			body["specification_id"], body["specification_version"] = *change.SpecificationID, *change.SpecificationVersion
			if change.ImageID != nil {
				if !tunnel.ValidUUID(*change.ImageID) {
					return out, ErrEnvironmentInput
				}
				body["image_id"] = *change.ImageID
			}
			if change.HostID != nil {
				if !tunnel.ValidUUID(*change.HostID) {
					return out, ErrEnvironmentInput
				}
				body["host_id"] = *change.HostID
			}
		}
	} else {
		if !tunnel.ValidUUID(id) || generation == 0 || generation > tunnel.MaxSafeInteger {
			return out, ErrEnvironmentInput
		}
		body["generation"] = generation
		path += "/" + id
		switch action {
		case "upgrade":
			if !environmentRuntimeVersion.MatchString(change.Version) {
				return out, ErrEnvironmentInput
			}
			path += "/runtime/upgrade"
			desired = "stopped"
			body["version"] = change.Version
		case "start":
			path += "/start"
		case "stop":
			path += "/stop"
			desired = "stopped"
		case "delete":
			method = http.MethodDelete
			desired = "deleted"
		default:
			return out, ErrEnvironmentInput
		}
	}
	err := a.environmentJSON(ctx, path, method, body, &out)
	// 幂等重试可返回历史操作和更晚的环境目标，不能要求两个代次相等。
	if err == nil && (!out.Environment.valid(userID) || !out.Operation.valid(out.Environment.ID) || out.Operation.Desired != desired || (action == "upgrade" && (out.Operation.Kind != "runtime_upgrade" || out.Operation.TargetVersion != change.Version)) || out.Operation.Generation > out.Environment.Generation || (action != "create" && out.Environment.ID != id)) {
		err = ErrEnvironmentResponse
	}
	return out, err
}
