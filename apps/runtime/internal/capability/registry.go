// [INPUT]: 依赖能力清单、注册连接及变更订阅。
// [OUTPUT]: 提供能力和 MCP 服务查找、存活归属与逐服务远程工具快照。
// [POS]: 能力登记边界；连接断开注销其服务；每次注册和该次重置状态共同决定可用性。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package capability

import (
	"encoding/json"
	"maps"
	"slices"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

// 在线能力的登记（docs/RUNTIME-ARCHITECTURE.md 4.2）。能力挂在注册它的连接上：同 id 再注册即更新，连接断开即注销。
// 任何变化都让 revision 加一；会话资源以它判断要不要热更新。

// Registered 是一项在线能力。
type Registered struct {
	Manifest *Manifest
	// Owner 是注册它的连接，生命周期请求发给它
	Owner       *jsonrpc.Conn
	ResetFailed bool
}

// ConflictError：服务名被别的能力占了。
type ConflictError struct{ Server string }

func (e *ConflictError) Error() string { return "capability_server_conflict" }

// Status 是一项能力的公开状态。
type Status struct {
	ID      string   `json:"id"`
	Version string   `json:"version"`
	Servers []string `json:"servers"`
	// State 为 degraded 时依赖的能力不在线
	State       string              `json:"state"`
	Missing     []string            `json:"missing,omitempty"`
	RemoteTools map[string][]string `json:"remoteTools,omitempty"`
}

// Snapshot 是全部在线能力与注册表 revision。
type Snapshot struct {
	Revision     int64    `json:"revision"`
	Capabilities []Status `json:"capabilities"`
}

// Registry 登记在线能力。
type Registry struct {
	mu        sync.Mutex
	entries   map[string]*Registered
	order     []string
	listeners []func()
	revision  int64
}

// NewRegistry 建空的登记表。
func NewRegistry() *Registry {
	return &Registry{entries: map[string]*Registered{}}
}

// OnChanged 登记变化回调；回调在锁外调用。
func (r *Registry) OnChanged(listener func()) {
	r.mu.Lock()
	r.listeners = append(r.listeners, listener)
	r.mu.Unlock()
}

// Revision 是当前的注册表版本。
func (r *Registry) Revision() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.revision
}

// Register 注册或更新一项能力。
func (r *Registry) Register(manifest *Manifest, owner *jsonrpc.Conn) error {
	r.mu.Lock()
	// 服务名在所有能力之间唯一：引擎配置和 /cap/<name> 都按名字找服务
	for id, entry := range r.entries {
		if id == manifest.ID {
			continue
		}
		for _, server := range manifest.Provides.MCP {
			for _, other := range entry.Manifest.Provides.MCP {
				if other.Name == server.Name {
					r.mu.Unlock()
					return &ConflictError{Server: server.Name}
				}
			}
		}
	}
	previous := r.entries[manifest.ID]
	r.entries[manifest.ID] = &Registered{Manifest: manifest, Owner: owner}
	if previous == nil {
		r.order = append(r.order, manifest.ID)
	}
	if previous != nil && !previous.ResetFailed && previous.Owner == owner && sameManifest(previous.Manifest, manifest) {
		r.mu.Unlock()
		return nil
	}
	r.changed()
	return nil
}

// SetResetFailed 只发布当前注册实例的重置结果；旧请求晚到不得改变新实例状态。
func (r *Registry) SetResetFailed(entry *Registered, failed bool) {
	r.mu.Lock()
	id := entry.Manifest.ID
	if r.entries[id] != entry || entry.ResetFailed == failed {
		r.mu.Unlock()
		return
	}
	next := *entry
	next.ResetFailed = failed
	r.entries[id] = &next
	r.changed()
}

func sameManifest(a, b *Manifest) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}

// Owns 判断这项能力是不是这条连接注册的。
func (r *Registry) Owns(id string, owner *jsonrpc.Conn) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	entry := r.entries[id]
	return entry != nil && entry.Owner == owner
}

// Unregister 注销；只有注册它的连接能注销。
func (r *Registry) Unregister(id string, owner *jsonrpc.Conn) bool {
	r.mu.Lock()
	entry := r.entries[id]
	if entry == nil || entry.Owner != owner {
		r.mu.Unlock()
		return false
	}
	r.remove(id)
	r.changed()
	return true
}

// DropOwner：连接断开，它注册的能力全部下线。
func (r *Registry) DropOwner(owner *jsonrpc.Conn) {
	r.mu.Lock()
	dropped := false
	for _, id := range append([]string{}, r.order...) {
		if r.entries[id].Owner == owner {
			r.remove(id)
			dropped = true
		}
	}
	if !dropped {
		r.mu.Unlock()
		return
	}
	r.changed()
}

func (r *Registry) remove(id string) {
	delete(r.entries, id)
	for i, item := range r.order {
		if item == id {
			r.order = append(r.order[:i], r.order[i+1:]...)
			break
		}
	}
}

// Get 按 id 找能力。
func (r *Registry) Get(id string) *Registered {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.entries[id]
}

// List 是全部在线能力（按注册先后）。
func (r *Registry) List() []*Registered {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*Registered, 0, len(r.order))
	for _, id := range r.order {
		out = append(out, r.entries[id])
	}
	return out
}

// Server 按服务名找服务及其能力。
func (r *Registry) Server(name string) (*Registered, *MCPServer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, id := range r.order {
		entry := r.entries[id]
		for i := range entry.Manifest.Provides.MCP {
			if entry.Manifest.Provides.MCP[i].Name == name {
				return entry, &entry.Manifest.Provides.MCP[i]
			}
		}
	}
	return nil, nil
}

func (r *Registry) status(id string) *Status {
	entry := r.entries[id]
	if entry == nil {
		return nil
	}
	manifest := entry.Manifest
	var missing []string
	if manifest.Requires != nil {
		for _, required := range manifest.Requires.Capabilities {
			if _, online := r.entries[required]; !online {
				missing = append(missing, required)
			}
		}
	}
	state := "ready"
	if len(missing) > 0 {
		state = "degraded"
	}
	status := &Status{ID: id, Version: manifest.Version, Servers: manifest.ServerNames(), State: state, Missing: missing, RemoteTools: make(map[string][]string)}
	for _, server := range manifest.Provides.MCP {
		if server.Remote != nil {
			status.RemoteTools[server.Name] = slices.Sorted(maps.Keys(server.Remote.Tools))
		}
	}
	return status
}

// Snapshot 是公开状态的快照。
func (r *Registry) Snapshot() Snapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := Snapshot{Revision: r.revision, Capabilities: []Status{}}
	for _, id := range r.order {
		out.Capabilities = append(out.Capabilities, *r.status(id))
	}
	return out
}

// changed 在持锁时调用：加版本、释放锁、通知。
func (r *Registry) changed() {
	r.revision++
	listeners := append([]func(){}, r.listeners...)
	r.mu.Unlock()
	for _, listener := range listeners {
		listener()
	}
}
