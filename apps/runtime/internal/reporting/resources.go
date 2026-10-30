/**
 * [INPUT]: 依赖引擎资源快照、已生效配置的服务键与本轮冻结的服务归属。
 * [OUTPUT]: 核对服务归属后补充 MCP 工具身份；保存失败时暂存发现结果，供后台、封存与重启恢复重试。
 * [POS]: 工具发现到统计身份的边界；不改变开轮资源快照、服务归属或已封存报告。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// DiscoverTools 允许配置热更新后的工具发现，但服务归属必须与开轮时一致。
// servers 必须来自 snapshot.Revision 对应的已生效配置。
func (s *Service) DiscoverTools(id string, snapshot *engine.ResourceSnapshot, servers map[string]string) error {
	if s == nil || snapshot == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	previous := s.states[id]
	if !s.capturingLocked(previous) || previous.Pending == nil || previous.Terminal != nil || snapshot.Revision < previous.Pending.ResourceRevision {
		return nil
	}
	current := map[string]Resource{}
	for _, item := range snapshot.Items {
		if strings.HasPrefix(item.ID, "mcp-server/") {
			name, resource := mcpServerIdentity(item, servers)
			current["mcp/"+name] = resource
		}
	}
	mcpAliases(current, servers)
	for key, resource := range current {
		opening, known := previous.Pending.Resources[key]
		if !known || opening.ID != resource.ID || opening.Kind != resource.Kind {
			delete(current, key)
		}
	}
	additions := mcpToolIdentities(snapshot, current)
	for key := range additions {
		if _, known := previous.Pending.Resources[key]; known {
			delete(additions, key)
		}
	}
	if len(additions) == 0 {
		return nil
	}
	discovery := s.discoveries[id]
	if !discovery.matches(previous.Pending) {
		discovery = &toolDiscovery{Turn: previous.Pending.Turn.Index, StartedAt: previous.Pending.Turn.StartedAt, Resources: map[string]Resource{}}
	}
	for key, resource := range additions {
		discovery.Resources[key] = resource
	}
	s.discoveries[id] = discovery
	if err := s.persistDiscoveryLocked(id); err != nil {
		s.notifyBuild()
		return err
	}
	return nil
}

type toolDiscovery struct {
	Turn      int64               `json:"turn"`
	StartedAt string              `json:"started_at"`
	Resources map[string]Resource `json:"resources"`
}

func (d *toolDiscovery) matches(p *pending) bool {
	return d != nil && p != nil && d.Turn == p.Turn.Index && d.StartedAt == p.Turn.StartedAt
}

func (s *Service) discoveryPath(id string) string {
	return filepath.Join(s.folder(id), "tool-discovery.json")
}

func (s *Service) clearDiscoveryLocked(id string) {
	delete(s.discoveries, id)
	_ = os.Remove(s.discoveryPath(id)) // 旧文件按轮次与开始时间隔离，不会进入之后的轮次。
}

// mergeDiscoveryLocked 只在冻结终态前调用；回退文件只保存已核实身份，不保存工具参数或输出。
func (s *Service) mergeDiscoveryLocked(id string, p *pending) error {
	merge := func(d *toolDiscovery) {
		if !d.matches(p) {
			return
		}
		if p.Resources == nil {
			p.Resources = map[string]Resource{}
		}
		for key, resource := range d.Resources {
			p.Resources[key] = resource
		}
	}
	if discovery := s.discoveries[id]; discovery.matches(p) {
		merge(discovery)
		return nil
	}
	var saved toolDiscovery
	if err := readJSON(s.discoveryPath(id), &saved); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	merge(&saved)
	return nil
}

func (s *Service) persistDiscoveryLocked(id string) error {
	previous := s.states[id]
	if previous == nil || previous.Excluded || previous.Purged || previous.Terminal != nil || !s.discoveries[id].matches(previous.Pending) {
		s.clearDiscoveryLocked(id)
		return nil
	}
	next := cloneState(previous)
	if err := s.mergeDiscoveryLocked(id, next.Pending); err != nil {
		return err
	}
	if err := s.save(id, next); err != nil {
		// state.json 暂时不可写时保留独立恢复文件；两处均失败仍保留内存重试。
		return errors.Join(err, durableJSON(s.discoveryPath(id), s.discoveries[id]))
	}
	s.clearDiscoveryLocked(id)
	return nil
}

func (s *Service) retryDiscoveriesLocked() {
	for id := range s.discoveries {
		if err := s.persistDiscoveryLocked(id); err != nil {
			s.errorCode = "local_write_failed"
		}
	}
}

func mcpServerIdentity(item engine.ResourceItem, servers map[string]string) (string, Resource) {
	name, _ := url.PathUnescape(strings.TrimPrefix(item.ID, "mcp-server/"))
	key := servers[name]
	if key == "" {
		key = name
	}
	r := resourceItem(item)
	r.Kind, r.ID, r.Source = "local_mcp", "connector:local:"+key, ptr("local")
	if id, ok := store.ConnectorIDOfKey(key); ok && validID(id) {
		r.ID, r.Kind, r.Source = strings.ToLower(id), "connector", ptr("server")
	}
	return name, r
}

// mcpAliases 让模型命名空间沿用稳定服务的归属，只扩展本机身份表。
func mcpAliases(resources map[string]Resource, servers map[string]string) {
	byKey := map[string]Resource{}
	for name, key := range servers {
		if resource, ok := resources["mcp/"+name]; ok && key != "" {
			byKey[key] = resource
		}
	}
	for name, key := range servers {
		if resource, ok := byKey[key]; ok {
			resources["mcp/"+name] = resource
		}
	}
}

func mcpToolIdentities(snapshot *engine.ResourceSnapshot, resources map[string]Resource) map[string]Resource {
	identities := map[string]Resource{}
	if snapshot == nil {
		return identities
	}
	names := map[string][]string{}
	for key, resource := range resources {
		if strings.HasPrefix(key, "mcp/") {
			names[resource.ID] = append(names[resource.ID], strings.TrimPrefix(key, "mcp/"))
		}
	}
	for _, item := range snapshot.Items {
		if !strings.HasPrefix(item.ID, "mcp-tool/") || item.Name == "" {
			continue
		}
		parts := strings.SplitN(strings.TrimPrefix(item.ID, "mcp-tool/"), "/", 2)
		if len(parts) != 2 {
			continue
		}
		server, err := url.PathUnescape(parts[0])
		resource, known := resources["mcp/"+server]
		if err != nil || !known {
			continue
		}
		for _, name := range names[resource.ID] {
			identities["mcp-tool/"+name+"/"+item.Name] = resourceItem(item)
		}
	}
	return identities
}
