package vmnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type netLink struct {
	Name   string `json:"ifname"`
	Alias  string `json:"ifalias"`
	Index  int    `json:"ifindex"`
	Peer   int    `json:"link_index"`
	PeerNS *int   `json:"link_netnsid"`
	Info   struct {
		Kind string `json:"info_kind"`
	} `json:"linkinfo"`
}

func (m *Manager) links(ctx context.Context, ns string) (map[string]netLink, error) {
	args := []string{"-j", "-d"}
	if ns != "" {
		args = append(args, "-n", ns)
	}
	args = append(args, "link", "show")
	raw, err := m.run(ctx, "ip", args, "")
	if err != nil {
		return nil, err
	}
	var list []netLink
	if err = json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	out := make(map[string]netLink, len(list))
	for _, l := range list {
		if l.Name == "" || l.Index <= 0 || out[l.Name].Index != 0 {
			return nil, errors.New("无效网络接口清单")
		}
		out[l.Name] = l
	}
	if out["lo"].Index == 0 {
		return nil, errors.New("网络接口清单缺少回环接口")
	}
	return out, nil
}
func (m *Manager) ownedTable(ctx context.Context, id string) (bool, error) {
	type table struct{ Family, Name, Comment string }
	type listing struct {
		Entries []struct {
			Table *table `json:"table"`
		} `json:"nftables"`
	}
	name := "mafc_" + id[:16]
	query := func(args ...string) (*table, error) {
		raw, err := m.run(ctx, "nft", args, "")
		if err != nil {
			return nil, err
		}
		var v listing
		if json.Unmarshal(raw, &v) != nil || v.Entries == nil {
			return nil, errors.New("防火墙表清单无效")
		}
		for _, e := range v.Entries {
			if t := e.Table; t != nil && t.Family == "inet" && t.Name == name {
				return t, nil
			}
		}
		return nil, nil
	}
	t, err := query("-j", "list", "tables")
	if err != nil || t == nil {
		return false, err
	}
	t, err = query("-j", "list", "table", "inet", name)
	if err != nil {
		return false, err
	}
	if t == nil || t.Comment != "monkeyai-firecracker-"+id {
		return false, errors.New("防火墙归属不符")
	}
	return true, nil
}
func (m *Manager) pairedNamespace(ctx context.Context, ns string, h, p netLink) (bool, error) {
	if h.Index == 0 || p.Index == 0 || h.Peer != p.Index || p.Peer != h.Index || h.PeerNS == nil || p.Info.Kind != "veth" {
		return false, nil
	}
	raw, err := m.run(ctx, "ip", []string{"-j", "netns", "list"}, "")
	if err != nil {
		return false, err
	}
	var names []struct {
		Name string
		ID   *int
	}
	if err := json.Unmarshal(raw, &names); err != nil {
		return false, err
	}
	for _, n := range names {
		if n.Name == ns && n.ID != nil && *n.ID == *h.PeerNS {
			return true, nil
		}
	}
	return false, nil
}

// 先核对所有可见对象，再拆连接，最后移除防火墙。中断时保留登记，下次从内核实际状态继续。
func (m *Manager) cleanup(ctx context.Context, all map[string]record, r record) error {
	id := r.ID
	host, peer, ns := "mfh"+id[:10], "mfp"+id[:10], filepath.Base(r.Lease.Namespace)
	owner := "monkeyai:" + id
	links, err := m.links(ctx, "")
	if err != nil {
		return err
	}
	h, p := links[host], links[peer]
	if h.Index != 0 && ((h.Alias != "" && h.Alias != owner) || h.Info.Kind != "veth") {
		return fmt.Errorf("接口 %s 不属于当前环境", host)
	}
	if p.Index != 0 && (h.Index == 0 || h.PeerNS != nil || p.PeerNS != nil || h.Peer != p.Index || p.Peer != h.Index || p.Info.Kind != "veth") {
		return fmt.Errorf("接口 %s 不属于当前环境", peer)
	}
	info, err := os.Lstat(r.Lease.Namespace)
	hasNS := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	legacy := false
	if hasNS {
		if !info.Mode().IsRegular() {
			return errors.New("命名空间路径类型异常")
		}
		inside, err := m.links(ctx, ns)
		if err != nil {
			return err
		}
		paired, err := m.pairedNamespace(ctx, ns, h, inside[peer])
		if err != nil {
			return err
		}
		legacy = inside["lo"].Alias == "" && h.Alias == owner && paired
		if inside["lo"].Alias != owner && !legacy {
			return errors.New("命名空间无可验证的环境归属")
		}
		for name, l := range inside {
			if name == "lo" || name == peer && paired || name == "tap0" && l.Info.Kind == "tun" {
				continue
			}
			return fmt.Errorf("命名空间存在未确认接口 %s", name)
		}
		if h.Index != 0 && p.Index == 0 && !paired {
			return errors.New("未确认跨命名空间的 veth 对端")
		}
		pids, err := m.run(ctx, "ip", []string{"netns", "pids", ns}, "")
		if err != nil {
			return err
		}
		if strings.TrimSpace(string(pids)) != "" {
			return errors.New("网络命名空间仍有进程")
		}
	} else if h.Index != 0 && p.Index == 0 {
		return errors.New("未确认 veth 对端")
	}
	if h.Index != 0 && p.Index != 0 && h.Alias != owner {
		return errors.New("宿主 veth 缺少环境标记")
	}
	table, err := m.ownedTable(ctx, id)
	if err != nil {
		return err
	}
	if legacy {
		if _, err := m.run(ctx, "ip", []string{"-n", ns, "link", "set", "dev", "lo", "alias", owner}, ""); err != nil {
			return err
		}
	}
	if r.Ready {
		r.Ready = false
		all[id] = r
		if err := m.save(all); err != nil {
			return err
		}
	}
	if h.Index != 0 {
		if _, err := m.run(ctx, "ip", []string{"link", "delete", host}, ""); err != nil {
			return err
		}
	}
	if hasNS {
		if _, err := m.run(ctx, "ip", []string{"netns", "delete", ns}, ""); err != nil {
			return err
		}
	}
	if table {
		if _, err := m.run(ctx, "nft", []string{"delete", "table", "inet", "mafc_" + id[:16]}, ""); err != nil {
			return err
		}
	}
	delete(all, id)
	return m.save(all)
}
