// [INPUT]: 已确认删除的 UUID、分页目录与并发刷新的服务端快照。
// [OUTPUT]: Forget 从当前目录撤下资源，屏蔽在途 GET 返回的旧行。
// [POS]: Catalog 的删除投影；服务端首次确认缺项后回收该编号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import "maps"

func (c *Catalog) Forget(key, id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.deletedIDs == nil {
		c.deletedIDs = map[string]bool{}
	}
	c.deletedIDs[id] = true
	c.Value = c.withoutDeleted(key, c.Value, false)
}

// 已持有 mu。页面缓存保留原文，以便 304 和分页总数继续按服务端数据核对。
func (c *Catalog) withoutDeleted(key string, value Document, refreshed bool) Document {
	if len(c.deletedIDs) == 0 || value == nil {
		return value
	}
	rows, ok := value[key].([]any)
	if !ok {
		return value
	}
	kept := make([]any, 0, len(rows))
	stillListed := map[string]bool{}
	for _, row := range rows {
		object, _ := row.(map[string]any)
		id, _ := object["id"].(string)
		if c.deletedIDs[id] {
			stillListed[id] = true
		} else {
			kept = append(kept, row)
		}
	}
	if refreshed {
		c.deletedIDs = stillListed
	}
	out := maps.Clone(value)
	out[key] = kept
	if _, ok := out["total_count"]; ok {
		out["total_count"] = len(kept)
	}
	return out
}
