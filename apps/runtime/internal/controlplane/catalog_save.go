// [INPUT]: 经所有权与版本校验的写入回执、分页开始与完成时的快照。
// [OUTPUT]: IncludeSaved 发布已创建或编辑的行，保留在途读取期间确认的较新版本。
// [POS]: Catalog 的写入投影；分页缓存保留服务端原文以便验证下一轮分页。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"maps"
	"slices"
)

func (c *Catalog) IncludeSaved(key string, row map[string]any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	id, _ := row["id"].(string)
	if id == "" || c.deletedIDs[id] {
		return
	}
	c.Value = mergeSavedRows(key, nil, Document{key: []any{row}}, c.Value)
	c.saveRevision++
}

// before 记录开始读取时的版本。只合入此后确认的写入，更新时保留目录独有的字段。
func mergeSavedRows(key string, before, current, fetched Document) Document {
	prior := map[string]int{}
	beforeRows, _ := before[key].([]any)
	for _, item := range beforeRows {
		row, _ := item.(map[string]any)
		id, _ := row["id"].(string)
		prior[id], _ = integer(row["revision"])
	}
	rows, _ := fetched[key].([]any)
	positions := map[string]int{}
	for i, item := range rows {
		row, _ := item.(map[string]any)
		id, _ := row["id"].(string)
		positions[id] = i
	}
	next := slices.Clone(rows)
	var added []any
	currentRows, _ := current[key].([]any)
	for _, item := range currentRows {
		row, _ := item.(map[string]any)
		id, _ := row["id"].(string)
		revision, _ := integer(row["revision"])
		if id == "" || revision <= prior[id] {
			continue
		}
		pos, listed := positions[id]
		if !listed {
			added = append(added, row)
			continue
		}
		remote, _ := rows[pos].(map[string]any)
		remoteRevision, _ := integer(remote["revision"])
		if revision > remoteRevision {
			merged := maps.Clone(remote)
			maps.Copy(merged, row)
			// required 随目录授权改变，不由个人资源的写入回执裁定。
			if required, ok := remote["required"]; ok {
				merged["required"] = required
			}
			next[pos] = merged
		}
	}
	result := maps.Clone(fetched)
	if result == nil {
		result = Document{}
	}
	if len(added) > 0 {
		next = append(added, next...)
	}
	result[key] = next
	if _, ok := result["total_count"]; ok {
		result["total_count"] = len(next)
	}
	return result
}
