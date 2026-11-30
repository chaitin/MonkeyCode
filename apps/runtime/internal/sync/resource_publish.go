// [INPUT]: 已校验的控制面目录、个人规则写入回执、删除回执及本机缓存。
// [OUTPUT]: 发布技能、规则、专家与连接器目录；从保存回执发布个人规则，从删除回执撤下资源。
// [POS]: ResourceSync 的目录投影；网络刷新与写入回执共用目录及离线缓存。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 调用方持有 mu。刷新、创建和删除共用同一目录实例。
func (r *ResourceSync) catalogLocked(kind string) *controlplane.Catalog {
	catalog := r.catalogs[kind]
	if catalog == nil {
		catalog = &controlplane.Catalog{}
		r.catalogs[kind] = catalog
	}
	return catalog
}

// PublishSavedRule 复用已校验的个人详情。旧服务端回执缺少正文时由调用方刷新规则目录。
func (r *ResourceSync) PublishSavedRule(detail *controlplane.ResourceDetail) bool {
	resource := detail.Resource
	content, hasContent := resource["content"].(string)
	name, hasName := resource["name"].(string)
	if !hasContent || !hasName || name == "" {
		return false
	}
	// 规则目录的内容版本是 JSON 字符串（含引号）的 SHA-256。
	encoded, _ := json.Marshal(content)
	row := map[string]any{"id": resource["id"], "name": name, "content": content, "sha256": fmt.Sprintf("sha256:%x", sha256.Sum256(encoded))}
	for _, key := range []string{"revision", "ownership_type", "user", "name_i18n", "description_i18n", "shared_users", "shared_groups"} {
		if value, ok := resource[key]; ok {
			row[key] = value
		}
	}
	r.mu.Lock()
	catalog := r.catalogLocked("rules")
	catalog.IncludeSaved("rules", row)
	r.publishDirectoryLocked("rules", catalog, false)
	return true
}

func (r *ResourceSync) ForgetDeleted(kind, id string) {
	r.mu.Lock()
	catalog := r.catalogLocked(kind)
	catalog.Forget(kind, id)
	r.publishDirectoryLocked(kind, catalog, false)
}

// 调用方持有 mu；发布完成后释放。
func (r *ResourceSync) publishDirectoryLocked(kind string, catalog *controlplane.Catalog, fetched bool) bool {
	if r.stopped || catalog.Current() == nil {
		r.mu.Unlock()
		return false
	}
	wasReady := r.published[kind]
	bundle := catalog.Current()
	before := r.stateJSON()
	// 与可见目录在同一把锁内更新，不能等异步 OnChanged 再使旧索引失效。
	if kind == "skills" || kind == "experts" {
		r.expertDirectoryEpoch++
	}
	switch kind {
	case "rules":
		r.rules = []ServerRule{}
		for _, item := range listOf(bundle["rules"]) {
			var rule struct {
				ID              string                 `json:"id"`
				Name            string                 `json:"name"`
				NameI18n        controlplane.Localized `json:"name_i18n"`
				DescriptionI18n controlplane.Localized `json:"description_i18n"`
				Content         string                 `json:"content"`
				SHA256          string                 `json:"sha256"`
				Required        bool                   `json:"required"`
				OwnershipType   string                 `json:"ownership_type"`
				User            any                    `json:"user"`
				SharedUsers     any                    `json:"shared_users"`
				SharedGroups    any                    `json:"shared_groups"`
				Revision        any                    `json:"revision"`
				Scope           string                 `json:"scope"`
			}
			if decode(item, &rule) != nil {
				continue
			}
			row := r.row(rule.ID, rule.Name, rule.OwnershipType, rule.User, rule.SharedUsers, rule.SharedGroups, rule.Revision, rule.Scope, "rule", rule.SHA256, "")
			row.Required = rule.Required
			row.NameI18n, row.DescriptionI18n = rule.NameI18n, rule.DescriptionI18n
			r.rules = append(r.rules, ServerRule{ResourceRow: row, Content: rule.Content})
		}
		// 冷启动仅有创建回执时，单行可见但目录尚未完整，不能写成离线全量缓存。
		if _, complete := bundle["version"].(string); !complete {
			break
		}
		serialized, _ := json.Marshal(bundle)
		if string(serialized) != r.rulesCache {
			if err := store.WriteJSON(rulesCacheFile(r.o.ProfileDir), bundle); err != nil {
				r.log("rule directory cache write failed: " + err.Error())
			} else {
				r.rulesCache = string(serialized)
			}
		}
	case "connectors":
		next := []map[string]any{}
		for _, item := range listOf(bundle["connectors"]) {
			connector, ok := item.(map[string]any)
			if !ok {
				continue
			}
			copied := map[string]any{}
			for key, value := range connector {
				copied[key] = value
			}
			ownershipType, _ := connector["ownership_type"].(string)
			scope, _ := connector["scope"].(string)
			copied["scope"] = Category(ownershipType, connector["user"], scope, "server", r.o.UserID)
			copied["origin"] = "server"
			next = append(next, copied)
		}
		for _, connector := range next {
			if reason := unsupportedGateway(connector); reason != "" {
				id, _ := connector["id"].(string)
				r.reportLocked("connector "+id, fmt.Sprintf("连接器 %s 不可调用：%s", id, reason))
			}
		}
		previous, _ := json.Marshal(r.connections)
		current, _ := json.Marshal(next)
		if string(previous) != string(current) {
			for i := range r.experts {
				r.experts[i].Manifest = nil
				r.experts[i].Prepared = false
			}
		}
		r.connections = next
	case "skills":
		r.allowedMu.Lock()
		for id, skill := range r.skillSources {
			delete(r.allowedPackages, "skill/server/"+id)
			r.retiredSkillNames[id] = skill.Name
		}
		r.allowedMu.Unlock()
		r.skillSources = map[string]AgentSkill{}
		r.skillOrder = nil
		r.skills = []ServerSkill{}
		for _, item := range listOf(bundle["skills"]) {
			var skill AgentSkill
			if decode(item, &skill) != nil {
				continue
			}
			r.skillSources[skill.ID] = skill
			r.skillOrder = append(r.skillOrder, skill.ID)
			source := r.sourceLocked(skill, "")
			r.allowedMu.Lock()
			r.allowedPackages[source.ResourceID] = source
			r.allowedMu.Unlock()
			cached := r.packages.Cached(source)
			if cached != nil {
				r.preparedSkills[skill.ID] = *cached
			} else {
				delete(r.preparedSkills, skill.ID)
			}
			row := ServerSkill{ResourceRow: r.row(skill.ID, skill.Name, skill.OwnershipType, skill.User, skill.SharedUsers, skill.SharedGroups, skill.Revision, skill.Scope, "skill", skill.PackageSHA256, skill.Description), Tags: []Tag{}}
			row.NameI18n, row.DescriptionI18n = skill.NameI18n, skill.DescriptionI18n
			if skill.Tags != nil {
				row.Tags = skill.Tags
			}
			if cached != nil {
				dir := cached.Path
				row.PackageDir = &dir
			}
			row.CommandName = skill.CommandName
			row.Invokable = skill.Invokable
			if row.CommandName == nil && cached != nil {
				name := cached.CommandName
				row.CommandName = &name
			}
			if row.Invokable == nil && cached != nil {
				invokable := cached.Invokable
				row.Invokable = &invokable
			}
			r.skills = append(r.skills, row)
		}
		for id, prepared := range r.preparedSkills {
			if skill, ok := r.skillSources[id]; !ok || skill.PackageSHA256 != prepared.Version {
				delete(r.preparedSkills, id)
			}
		}
	case "experts":
		previous := map[string]ServerExpert{}
		for _, expert := range r.experts {
			previous[expert.ID] = expert
		}
		r.experts = []ServerExpert{}
		for _, item := range listOf(bundle["experts"]) {
			var expert struct {
				ID              string                 `json:"id"`
				Name            string                 `json:"name"`
				Description     string                 `json:"description"`
				NameI18n        controlplane.Localized `json:"name_i18n"`
				DescriptionI18n controlplane.Localized `json:"description_i18n"`
				Tags            []Tag                  `json:"tags"`
				AvatarPath      string                 `json:"avatar_path"`
				Version         string                 `json:"version"`
				Available       bool                   `json:"available"`
				Issues          []map[string]any       `json:"issues"`
				OwnershipType   string                 `json:"ownership_type"`
				User            any                    `json:"user"`
				SharedUsers     any                    `json:"shared_users"`
				SharedGroups    any                    `json:"shared_groups"`
				Revision        any                    `json:"revision"`
				Scope           string                 `json:"scope"`
			}
			if decode(item, &expert) != nil {
				continue
			}
			old, hadOld := previous[expert.ID]
			same := hadOld && old.Version == expert.Version
			issues := expert.Issues
			if issues == nil {
				issues = []map[string]any{}
			}
			available := expert.Available
			if !available {
				blocking := false
				allRecoverable := true
				for _, issue := range issues {
					if b, _ := issue["blocking"].(bool); b {
						blocking = true
						code, _ := issue["code"].(string)
						if code != "authorization_required" && code != "credential_selection_required" {
							allRecoverable = false
						}
					}
				}
				available = blocking && allRecoverable
			}
			if !same || !available {
				r.allowedMu.Lock()
				for key := range r.allowedPackages {
					if strings.HasPrefix(key, "expert/"+expert.ID+"/") {
						delete(r.allowedPackages, key)
					}
				}
				r.allowedMu.Unlock()
			}
			row := ServerExpert{ResourceRow: r.row(expert.ID, expert.Name, expert.OwnershipType, expert.User, expert.SharedUsers, expert.SharedGroups, expert.Revision, expert.Scope, "expert", expert.Version, expert.Description), Available: available, Issues: issues, Tags: expert.Tags, AvatarPath: expert.AvatarPath}
			row.NameI18n, row.DescriptionI18n = expert.NameI18n, expert.DescriptionI18n
			if same {
				row.Manifest = old.Manifest
				row.Prepared = old.Prepared
			}
			r.experts = append(r.experts, row)
		}
		ids := map[string]bool{}
		for _, expert := range r.experts {
			ids[expert.ID] = true
		}
		r.allowedMu.Lock()
		for key := range r.allowedPackages {
			if strings.HasPrefix(key, "expert/") {
				parts := strings.Split(key, "/")
				if len(parts) < 2 || !ids[parts[1]] {
					delete(r.allowedPackages, key)
				}
			}
		}
		r.allowedMu.Unlock()
		kept := []ExpertPackage{}
		for _, pkg := range r.expertSkills {
			if ids[pkg.ExpertID] {
				kept = append(kept, pkg)
			}
		}
		r.expertSkills = kept
		r.saveExpertPackagesLocked()
	}
	r.mu.Unlock()
	r.packages.Invalidate()
	r.mu.Lock()
	r.published[kind] = r.published[kind] || fetched
	if kind == "experts" || kind == "connectors" {
		r.restoreManifestsLocked()
	}
	changed := (!wasReady && fetched) || before != r.stateJSON()
	r.mu.Unlock()
	// 每个目录各自发布；慢的无关目录从不拖累规则
	if changed && r.OnChanged != nil {
		r.OnChanged(kind)
	}
	return changed
}
