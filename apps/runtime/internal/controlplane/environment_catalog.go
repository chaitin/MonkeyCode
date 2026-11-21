// [INPUT]: 依赖账号 OAuth、镜像目录、全局规格、授权宿主与实例 runtime 查询接口。
// [OUTPUT]: 提供镜像、规格版本、宿主单价、预付账务和可更新版本。保留镜像目录 HTTP 错误及每个镜像的架构数组，允许空数组。
// [POS]: 云电脑控制面只读目录；创建和升级使用查询结果锁定目标。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var environmentRuntimeVersion = regexp.MustCompile(`^[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}$`)
var environmentHourlyRate = regexp.MustCompile(`^\d{1,18}(?:\.\d{1,6})?$`)

type EnvironmentBilling struct {
	Enabled        *bool  `json:"enabled,omitempty"`
	State          string `json:"state"`
	HourlyCredits  string `json:"hourly_credits"`
	SettledCredits string `json:"settled_credits"`
	PrepaidUntil   string `json:"prepaid_until,omitempty"`
	StopReason     string `json:"stop_reason,omitempty"`
	Budget         *struct {
		Balance    string `json:"balance"`
		LowBalance bool   `json:"low_balance"`
	} `json:"budget,omitempty"`
}
type EnvironmentSpecification struct {
	ID          string `json:"id"`
	Version     uint64 `json:"version"`
	CPUMillis   uint64 `json:"cpu_millis"`
	MemoryBytes uint64 `json:"memory_bytes"`
}
type EnvironmentCatalog struct {
	Revision *uint64                    `json:"revision"`
	Items    []EnvironmentSpecification `json:"items"`
}

func (a *API) EnvironmentSpecifications(ctx context.Context) (EnvironmentCatalog, error) {
	var out EnvironmentCatalog
	if err := a.environmentJSON(ctx, "/api/v1/environment-specifications", http.MethodGet, nil, &out); err != nil {
		return out, err
	}
	if out.Revision == nil || *out.Revision > tunnel.MaxSafeInteger || out.Items == nil || len(out.Items) > 100 {
		return out, ErrEnvironmentResponse
	}
	seen := map[string]bool{}
	for _, item := range out.Items {
		if !tunnel.ValidUUID(item.ID) || seen[item.ID] || item.Version == 0 || item.Version > tunnel.MaxSafeInteger || item.CPUMillis < 100 || item.CPUMillis > 256000 || item.MemoryBytes < 256<<20 || item.MemoryBytes > 1024<<30 {
			return out, ErrEnvironmentResponse
		}
		seen[item.ID] = true
	}
	return out, nil
}

type EnvironmentImage struct {
	ID            string   `json:"id"`
	DisplayName   string   `json:"display_name"`
	Architectures []string `json:"architectures"`
	IsDefault     *bool    `json:"is_default"`
}

func (a *API) EnvironmentImages(ctx context.Context) ([]EnvironmentImage, error) {
	var out struct {
		Items []EnvironmentImage `json:"items"`
	}
	if err := a.environmentJSON(ctx, "/api/v1/system-images", http.MethodGet, nil, &out); err != nil {
		return nil, err
	}
	if out.Items == nil {
		return nil, ErrEnvironmentResponse
	}
	seen := make(map[string]bool, len(out.Items))
	for _, item := range out.Items {
		if !tunnel.ValidUUID(item.ID) || seen[item.ID] || strings.TrimSpace(item.DisplayName) == "" || item.IsDefault == nil ||
			item.Architectures == nil || slices.Contains(item.Architectures, "") {
			return nil, ErrEnvironmentResponse
		}
		seen[item.ID] = true
	}
	return out.Items, nil
}

type EnvironmentHost struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Architecture string `json:"architecture"`
	Available    bool   `json:"available"`
	Reason       string `json:"reason,omitempty"`
	Billing      struct {
		Enabled *bool  `json:"enabled,omitempty"`
		CPU     string `json:"cpu_credits_per_core_hour"`
		Memory  string `json:"memory_credits_per_gib_hour"`
	} `json:"billing"`
}

func (a *API) EnvironmentHosts(ctx context.Context, page, size int) (EnvironmentPage[EnvironmentHost], error) {
	var out EnvironmentPage[EnvironmentHost]
	path, err := environmentPagePath("/api/v1/environment-hosts", page, size)
	if err != nil {
		return out, err
	}
	if err = a.environmentJSON(ctx, path, http.MethodGet, nil, &out); err != nil {
		return out, err
	}
	if out.Items == nil || out.Page != page || out.PageSize != size || len(out.Items) > size {
		return out, ErrEnvironmentResponse
	}
	for _, h := range out.Items {
		if !tunnel.ValidUUID(h.ID) || !environmentHourlyRate.MatchString(h.Billing.CPU) || !environmentHourlyRate.MatchString(h.Billing.Memory) {
			return out, ErrEnvironmentResponse
		}
	}
	return out, nil
}

type EnvironmentRuntimeInfo struct {
	CurrentVersion  string                `json:"current_version"`
	LatestVersion   string                `json:"latest_version"`
	CanUpdate       bool                  `json:"can_update"`
	UpdateAvailable bool                  `json:"update_available"`
	Reason          string                `json:"reason,omitempty"`
	Operation       *EnvironmentOperation `json:"operation,omitempty"`
}

func (a *API) EnvironmentRuntime(ctx context.Context, id string) (EnvironmentRuntimeInfo, error) {
	var out EnvironmentRuntimeInfo
	if !tunnel.ValidUUID(id) {
		return out, ErrEnvironmentInput
	}
	if err := a.environmentJSON(ctx, "/api/v1/environments/"+id+"/runtime", http.MethodGet, nil, &out); err != nil {
		return out, err
	}
	if (out.Operation != nil && (!out.Operation.valid(id) || out.Operation.Kind != "runtime_upgrade")) || (out.CanUpdate && !environmentRuntimeVersion.MatchString(out.LatestVersion)) {
		return out, ErrEnvironmentResponse
	}
	return out, nil
}
