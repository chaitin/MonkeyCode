/**
 * [INPUT]: 依赖引擎资源快照与会话元信息。
 * [OUTPUT]: 提供含标题及来源的会话快照、带输入正文与标题快照的轮次类型，以及资源身份归一（MCP 服务按服务键认连接器与本机服务）。
 * [POS]: 上报协议边界；字段白名单与服务端摘要算法一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package reporting 汇总一期统计，并通过 OAuth 交付不可变报告。
// 轮次只带截断后的用户输入正文和封存时的标题；不含模型输出、工具参数、工具输出、路径或原始错误。
package reporting

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type Device struct {
	MachineID       string `json:"-"`
	DeviceName      string `json:"device_name"`
	Platform        string `json:"platform"`
	OSVersion       string `json:"os_version"`
	Arch            string `json:"arch"`
	ClientVersion   string `json:"client_version"`
	ClientType      string `json:"client_type"`
	Locale          string `json:"locale,omitempty"`
	SystemLocale    string `json:"system_locale,omitempty"`
	Timezone        string `json:"timezone,omitempty"`
	RuntimeVersion  string `json:"runtime_version,omitempty"`
	EngineVersion   string `json:"engine_version,omitempty"`
	ElectronVersion string `json:"electron_version,omitempty"`
}

type Client struct {
	Type           string `json:"type"`
	MachineID      string `json:"machine_id"`
	Version        string `json:"version"`
	EngineVersion  string `json:"engine_version,omitempty"`
	RuntimeVersion string `json:"runtime_version,omitempty"`
}
type Session struct {
	StateSeq        int64   `json:"state_seq"`
	Client          Client  `json:"client"`
	SessionType     string  `json:"session_type"`
	ParentSessionID string  `json:"parent_session_id,omitempty"`
	Title           *string `json:"title,omitempty"`
	TitleSource     string  `json:"title_source,omitempty"`
	ExpertID        string  `json:"expert_id,omitempty"`
	ModelID         string  `json:"model_id,omitempty"`
	Mode            string  `json:"mode"`
	WorkspaceKind   string  `json:"workspace_kind"`
	StartedAt       string  `json:"started_at"`
	DeletedAt       string  `json:"client_deleted_at,omitempty"`
}

// 字段顺序与 omitempty 对齐服务端 normalizedSnapshotItem。
// encoding/json 的默认 HTML 转义属于摘要契约。
type Resource struct {
	ID        string  `json:"id"`
	Kind      string  `json:"kind"`
	Name      *string `json:"name,omitempty"`
	Source    *string `json:"source,omitempty"`
	Version   *string `json:"version,omitempty"`
	Digest    *string `json:"digest,omitempty"`
	Enabled   bool    `json:"enabled"`
	Available bool    `json:"available"`
	Status    *string `json:"status,omitempty"`
	Reason    *string `json:"reason,omitempty"`
}
type Snapshot struct {
	ID           string     `json:"snapshot_id"`
	Revision     int64      `json:"revision"`
	StateVersion int64      `json:"state_version"`
	Items        []Resource `json:"items"`
}
type Origin struct {
	ClientType string `json:"client_type"`
	MachineID  string `json:"machine_id,omitempty"`
}
type Input struct {
	Kind           string `json:"kind"`
	Origin         Origin `json:"origin"`
	CommandSkillID string `json:"command_skill_id,omitempty"`
	Attachments    int    `json:"attachments"`
	CanvasNodes    int    `json:"canvas_nodes"`
	Steers         int    `json:"steers"`
	// 开启本轮的输入正文：用户输入、一次性或子代理会话收到的提示词、通知内容；去掉 NUL、附件与画布节点行，超过 maxInputTextChars 截断。
	Text          string `json:"text,omitempty"`
	TextTruncated bool   `json:"text_truncated,omitempty"`
}
type Files struct {
	Created int `json:"created"`
	Updated int `json:"updated"`
	Deleted int `json:"deleted"`
}
type Permissions struct {
	Asked   int `json:"asked"`
	Allowed int `json:"allowed"`
	Denied  int `json:"denied"`
}
type Tool struct {
	Category   string `json:"category"`
	Name       string `json:"name,omitempty"`
	ResourceID string `json:"resource_id,omitempty"`
	Origin     string `json:"resource_origin,omitempty"`
	Version    string `json:"resource_version,omitempty"`
	Target     string `json:"target,omitempty"`
	Calls      int    `json:"calls"`
	Failed     int    `json:"failed"`
	Duration   int64  `json:"duration_ms"`
}
type Skill struct {
	ID      string `json:"skill_id,omitempty"`
	Name    string `json:"name,omitempty"`
	Origin  string `json:"origin,omitempty"`
	Version string `json:"version,omitempty"`
	Digest  string `json:"digest,omitempty"`
	Trigger string `json:"trigger"`
	OK      bool   `json:"ok"`
	Reason  string `json:"reason,omitempty"`
}
type Turn struct {
	Index      int64  `json:"turn_index"`
	InputSeq   int64  `json:"input_seq"`
	StartedAt  string `json:"started_at"`
	EndedAt    string `json:"ended_at"`
	StopReason string `json:"stop_reason"`
	ErrorCode  string `json:"error_code,omitempty"`
	Recovered  bool   `json:"recovered"`
	// 封存本轮时会话采用的标题及来源；会话当前名称仍以会话 PUT 为准。
	Title         *string          `json:"title,omitempty"`
	TitleSource   string           `json:"title_source,omitempty"`
	ModelID       string           `json:"model_id,omitempty"`
	Thinking      *engine.Thinking `json:"thinking,omitempty"`
	SnapshotID    string           `json:"resources_snapshot_id"`
	ClientVersion string           `json:"client_version"`
	EngineVersion string           `json:"engine_version,omitempty"`
	Usage         *engine.Usage    `json:"usage"`
	SubagentUsage *engine.Usage    `json:"subagent_usage"`
	ContextUsed   *int64           `json:"context_used,omitempty"`
	ContextWindow *int64           `json:"context_window,omitempty"`
	Input         Input            `json:"input"`
	Files         Files            `json:"files_changed"`
	Permissions   Permissions      `json:"permissions"`
	Compactions   int              `json:"compactions"`
	Truncated     bool             `json:"truncated"`
	Tools         []Tool           `json:"tools"`
	Skills        []Skill          `json:"skill_events"`
}
type pending struct {
	Turn   Turn  `json:"turn"`
	Offset int64 `json:"offset"`
	// 身份表只用于本机恢复，不能作为任意扩展字段上传。
	Resources map[string]Resource `json:"resources"`
	Command   *Skill              `json:"command,omitempty"`
}

func validID(id string) bool { _, err := uuid.Parse(id); return len(id) == 36 && err == nil }
func serverID(id string) string {
	if validID(id) {
		return strings.ToLower(id)
	}
	if i := strings.Index(id, "/server/"); i >= 0 && validID(id[i+8:]) {
		return strings.ToLower(id[i+8:])
	}
	return ""
}
func ptr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
func stamp() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func safeCode(s string) string {
	switch store.EngineErrorReason(s) {
	// upstream_rejected、tool_name_rejected 只用于界面提示：服务端的轮次校验放开之前不上报，免得整轮被拒、该会话的上报暂停
	case "upstream_unauthorized", "upstream_rate_limited", "upstream_unavailable":
		return store.EngineErrorReason(s)
	}
	return ""
}
func machineReason(s string) *string {
	if len(s) > 80 || strings.IndexFunc(s, func(r rune) bool { return r != '_' && (r < 'a' || r > 'z') }) >= 0 {
		return nil
	}
	return ptr(s)
}

// NormalizeSnapshot 统一资源开启状态和使用记录的身份。
// servers 是引擎服务名 → 服务键：服务端连接器（server/<id>）使用目录 UUID，其余归为 local_mcp 并用服务键（用户填写的名字）。
func NormalizeSnapshot(raw *engine.ResourceSnapshot, servers map[string]string, expertID string) (Snapshot, map[string]Resource, error) {
	snap := Snapshot{Items: []Resource{}}
	identities := map[string]Resource{}
	if raw != nil {
		snap.Revision, snap.StateVersion = raw.Revision, raw.StateVersion
		for _, item := range raw.Items {
			r := Resource{ID: item.ID, Kind: item.Kind, Name: ptr(item.Name), Source: ptr(item.Source), Version: ptr(item.Version), Digest: ptr(item.Digest), Enabled: item.Enabled, Available: item.Available, Status: machineReason(item.Status), Reason: machineReason(item.Reason)}
			switch {
			case strings.HasPrefix(item.ID, "mcp-tool/"):
				parts := strings.SplitN(strings.TrimPrefix(item.ID, "mcp-tool/"), "/", 2)
				if len(parts) == 2 {
					server, _ := url.PathUnescape(parts[0])
					identities["mcp-tool/"+server+"/"+item.Name] = r
				}
				continue // 按服务统计开启状态，不把每个工具重复算作连接器。
			case strings.HasPrefix(item.ID, "mcp-server/"):
				name, _ := url.PathUnescape(strings.TrimPrefix(item.ID, "mcp-server/"))
				key := servers[name]
				if key == "" {
					key = name
				}
				r.Kind = "local_mcp"
				r.ID = "connector:local:" + key
				r.Source = ptr("local")
				if id, ok := store.ConnectorIDOfKey(key); ok && validID(id) {
					r.ID = strings.ToLower(id)
					r.Kind = "connector"
					r.Source = ptr("server")
				}
				identities["mcp/"+name] = r
			case strings.HasPrefix(item.ID, "builtin-tool/"):
				// Skill 与 SkillSearch 是调度工具，不是可开启的技能包。
				if item.Name == "Skill" || item.Name == "SkillSearch" {
					continue
				}
				r.Kind = "builtin"
				r.ID = "builtin:" + item.Name
				switch item.Name {
				case "Workflow":
					r.Kind = "workflow"
				case "Agent":
					r.Kind = "agent"
				}
				identities["tool/"+item.Name] = r
			case strings.HasPrefix(item.ID, "expert-skill/"):
				r.ID = "skill:expert:" + expertID + ":" + item.Name
			default:
				if id := serverID(item.ID); id != "" {
					r.ID = id
				} else {
					r.ID = strings.ReplaceAll(item.ID, "/", ":")
				}
			}
			identities[item.ID] = r
			snap.Items = append(snap.Items, r)
		}
	}
	if len(snap.Items) > maxSnapshotItems {
		return snap, nil, fmt.Errorf("reporting_snapshot_too_large")
	}
	sort.Slice(snap.Items, func(i, j int) bool { return snap.Items[i].ID < snap.Items[j].ID })
	for i := 1; i < len(snap.Items); i++ {
		if snap.Items[i-1].ID == snap.Items[i].ID {
			return snap, nil, fmt.Errorf("reporting_duplicate_resource")
		}
	}
	data, err := json.Marshal(snap.Items)
	if err != nil {
		return snap, nil, err
	}
	sum := sha256.Sum256(data)
	snap.ID = "sha256:" + hex.EncodeToString(sum[:])
	return snap, identities, nil
}
func sessionMetadata(info *store.SessionInfo, client Client) Session {
	kind := "folder"
	if info.ProjectID != "" {
		kind = "project"
	} else if info.IsDefaultWorkspace != nil && *info.IsDefaultWorkspace {
		kind = "chat"
	}
	parent := ""
	if info.Parent != nil {
		parent = info.Parent.SessionID
	}
	metadata := Session{Client: client, SessionType: "conversation", ParentSessionID: parent, ExpertID: serverID(info.ExpertID), ModelID: serverID(info.Model), Mode: info.Mode, WorkspaceKind: kind, StartedAt: info.CreatedAt}
	if info.Title != nil {
		// 上报快照拥有标题副本；本机会话改名不能改写同一 state_seq 的内容。服务端拒绝 NUL，在此一并去掉。
		title := strings.ReplaceAll(*info.Title, "\x00", "")
		metadata.Title = &title
		metadata.TitleSource = info.TitleSource
	}
	return metadata
}
