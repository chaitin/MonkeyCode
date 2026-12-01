/**
 * [INPUT]: 依赖账号资源目录、控制面专家清单、SkillPackages 和本机缓存文件。
 * [OUTPUT]: 按需准备技能及专家依赖，合并相同专家清单读取。区分目录读取失败、准备取消和目录确认的专家不可用。保存成功后更新依赖缓存指纹。
 * [POS]: sync 的执行准备逻辑。资源目录提供可用依赖，技能包下载和校验由 SkillPackages 执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	gosync "sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

var ErrExpertUnavailable = errors.New("expert_unavailable")

func (r *ResourceSync) sourceLocked(skill AgentSkill, expertID string) PackageSource {
	category := Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID)
	if expertID != "" {
		for _, expert := range r.experts {
			if expert.ID == expertID {
				category = expert.Scope
			}
		}
	}
	source := PackageSource{ID: skill.ID, Name: skill.Name, PackageSHA256: skill.PackageSHA256, DownloadPath: skill.DownloadPath, PackageSizeBytes: skill.PackageSizeBytes, Category: category, StorageID: skill.ID, ResourceID: "skill/server/" + skill.ID}
	if expertID != "" {
		sum := sha256.Sum256([]byte(expertID + "/" + skill.ID))
		source.StorageID = "expert-" + hex.EncodeToString(sum[:])
		source.ExpertID = expertID
		source.ResourceID = "expert/" + expertID + "/" + skill.ID
	}
	return source
}

func (r *ResourceSync) expertSkillSourceLocked(skill AgentSkill, expertID string) PackageSource {
	if visible, ok := r.skillSources[skill.ID]; ok && visible.PackageSHA256 == skill.PackageSHA256 {
		return r.sourceLocked(visible, "")
	}
	return r.sourceLocked(skill, expertID)
}

// temporaryAPIError：网络不通（TS 里的 status 0）、超时、限流与 5xx 都值得刷新目录后再试一次。
func temporaryAPIError(err error) bool {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) {
		return apiErr.Status == 0 || apiErr.Status == 408 || apiErr.Status == 429 || (apiErr.Status >= 500 && apiErr.Status < 600)
	}
	var urlErr *url.Error
	var netErr net.Error
	return errors.As(err, &urlErr) || errors.As(err, &netErr)
}

func staleAPIError(err error) bool {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) {
		return apiErr.Status == 404 || apiErr.Status == 409 || apiErr.Status == 410
	}
	switch err.Error() {
	case "skill_unavailable", "skill_version_changed", "skill_checksum_mismatch":
		return true
	}
	return false
}

// EnsureSkill 让一个技能的包就绪；目录里没有它时先刷新一次。
func (r *ResourceSync) EnsureSkill(ctx context.Context, id string, priority int) error {
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	if r.SkillPrepared(id, nil) {
		return nil
	}
	r.mu.Lock()
	_, listed := r.skillSources[id]
	ready := r.published["skills"]
	r.mu.Unlock()
	if !ready || !listed {
		r.Refresh(ctx, "skills")
	}
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	skill, ok := r.skillSources[id]
	r.mu.Unlock()
	if !ok {
		return errors.New("skill_not_found: " + id)
	}
	err := r.prepareSkill(ctx, skill, priority)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	stopped := r.stopped
	r.mu.Unlock()
	if stopped {
		return err
	}
	temporary := temporaryAPIError(err)
	stale := staleAPIError(err)
	if !temporary && !stale {
		return err
	}
	// 历史选择可能比内存目录活得久：重新校验一次，只重试这个选中的包，不改任何已保存的选择
	r.Refresh(ctx, "skills")
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	current, ok := r.skillSources[id]
	stopped = r.stopped
	r.mu.Unlock()
	if !ok || stopped {
		return err
	}
	changed := current.PackageSHA256 != skill.PackageSHA256 || current.DownloadPath != skill.DownloadPath || Category(current.OwnershipType, current.User, current.Scope, "server", r.o.UserID) != Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID)
	if !temporary && !changed {
		return err
	}
	return r.prepareSkill(ctx, current, priority)
}

// RetrySkill 丢掉这个技能的缓存记录后重新准备。
func (r *ResourceSync) RetrySkill(ctx context.Context, id string) error {
	r.mu.Lock()
	skill, ok := r.skillSources[id]
	var source PackageSource
	if ok {
		source = r.sourceLocked(skill, "")
		delete(r.preparedSkills, id)
	}
	r.mu.Unlock()
	if ok {
		r.packages.Forget(source)
	}
	return r.EnsureSkill(ctx, id, 1)
}

func (r *ResourceSync) prepareSkill(ctx context.Context, skill AgentSkill, priority int) error {
	r.mu.Lock()
	source := r.sourceLocked(skill, "")
	r.mu.Unlock()
	prepared, err := r.packages.Ensure(ctx, source, priority)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.skills {
		row := &r.skills[i]
		if row.ID == skill.ID && row.Version == prepared.Version {
			dir := prepared.Path
			name := prepared.CommandName
			invokable := prepared.Invokable
			row.PackageDir = &dir
			row.CommandName = &name
			row.Invokable = &invokable
			r.preparedSkills[skill.ID] = prepared
			return nil
		}
	}
	return errors.New("skill_version_changed")
}

// SkillPrepared 判断技能当前版本的包是否已就绪；expected 给出时还要求路径与版本一致。
func (r *ResourceSync) SkillPrepared(id string, expected *PreparedPackage) bool {
	r.mu.Lock()
	skill, hasSkill := r.skillSources[id]
	prepared, hasPrepared := r.preparedSkills[id]
	if !hasSkill || !hasPrepared || prepared.Version != skill.PackageSHA256 || (expected != nil && (expected.Version != prepared.Version || expected.Path != prepared.Path)) {
		r.mu.Unlock()
		return false
	}
	source := r.sourceLocked(skill, "")
	r.mu.Unlock()
	cached := r.packages.Cached(source)
	return cached != nil && prepared.Path == cached.Path && r.packages.Ready(source)
}

// ExpertPrepared：按当前专家描述匹配它已发布的依赖索引，不探测磁盘。
func (r *ResourceSync) ExpertPrepared(id string) bool {
	r.mu.Lock()
	var expert *ServerExpert
	for i := range r.experts {
		if r.experts[i].ID == id {
			expert = &r.experts[i]
		}
	}
	if r.stopped || expert == nil || !expert.Available || !expert.Prepared || expert.Manifest == nil {
		r.mu.Unlock()
		return false
	}
	prepared := map[string]ExpertPackage{}
	for _, pkg := range r.expertSkills {
		if pkg.ExpertID == id {
			prepared[pkg.ID] = pkg
		}
	}
	type check struct {
		source     PackageSource
		dependency ExpertPackage
		ok         bool
	}
	var checks []check
	for _, skill := range expert.Manifest.Skills {
		dependency, ok := prepared[skill.ID]
		checks = append(checks, check{source: r.expertSkillSourceLocked(skill, id), dependency: dependency, ok: ok && dependency.PackageSHA256 == skill.PackageSHA256})
	}
	r.mu.Unlock()
	for _, item := range checks {
		if !item.ok {
			return false
		}
		cached := r.packages.Cached(item.source)
		if cached == nil || item.dependency.PackageDir != cached.Path || !r.packages.Ready(item.source) {
			return false
		}
	}
	return true
}

func (r *ResourceSync) connectorsKeyLocked() string {
	data, _ := json.Marshal(r.connections)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// restoreManifestsLocked：重启后按版本复用已缓存的清单；连接器目录变过就重新拉取。
func (r *ResourceSync) restoreManifestsLocked() {
	if !r.published["experts"] || !r.published["connectors"] || r.manifests.Connectors != r.connectorsKeyLocked() {
		return
	}
	for i := range r.experts {
		expert := &r.experts[i]
		manifest := r.manifests.Manifests[expert.ID]
		if expert.Manifest == nil && expert.Available && manifest != nil && manifest.Version == expert.Version {
			expert.Manifest = manifest
		}
	}
}

func (r *ResourceSync) rememberManifestLocked(manifest *ExpertManifest) {
	if !r.published["connectors"] || !r.published["experts"] {
		return
	}
	connectors := r.connectorsKeyLocked()
	ids := map[string]bool{}
	for _, expert := range r.experts {
		ids[expert.ID] = true
	}
	manifests := map[string]*ExpertManifest{}
	if r.manifests.Connectors == connectors {
		for id, item := range r.manifests.Manifests {
			if ids[id] {
				manifests[id] = item
			}
		}
	}
	stripped := *manifest
	stripped.Connectors = []map[string]any{}
	for _, connector := range manifest.Connectors {
		entry := map[string]any{}
		for _, key := range []string{"id", "name", "name_i18n", "description_i18n", "required", "tool_allowlist", "tool_denylist"} {
			if value, ok := connector[key]; ok {
				entry[key] = value
			}
		}
		stripped.Connectors = append(stripped.Connectors, entry)
	}
	manifests[manifest.ExpertID] = &stripped
	r.manifests = manifestCache{Connectors: connectors, Manifests: manifests}
	if err := store.WriteJSON(expertManifestsFile(r.o.ProfileDir), r.manifests); err != nil {
		r.log("expert manifest cache write failed: " + err.Error())
	}
}

// EnsureExpert 拉取专家清单并准备它的全部依赖包。
func (r *ResourceSync) EnsureExpert(ctx context.Context, id string) error {
	r.mu.Lock()
	ready := r.published["experts"] && r.errors["experts"] == ""
	r.mu.Unlock()
	if !ready {
		r.Refresh(ctx, "experts")
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	// 同一次新建会多次确认专家；清单与依赖都已就绪时不再逐个排队包任务
	if r.ExpertPrepared(id) {
		return nil
	}
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return context.Canceled
	}
	var row *ServerExpert
	for i := range r.experts {
		if r.experts[i].ID == id {
			row = &r.experts[i]
		}
	}
	if row == nil || !row.Available {
		failure := r.errors["experts"]
		r.mu.Unlock()
		if failure != "" {
			return errors.New(failure)
		}
		return fmt.Errorf("%w: %s", ErrExpertUnavailable, id)
	}
	version := row.Version
	manifest := row.Manifest
	r.mu.Unlock()
	current := func() (*ServerExpert, error) {
		if r.stopped {
			return nil, context.Canceled
		}
		for i := range r.experts {
			if expert := &r.experts[i]; expert.ID == id && expert.Available {
				if expert.Version != version {
					return nil, errors.New("expert_version_changed")
				}
				return expert, nil
			}
		}
		return nil, ErrExpertUnavailable
	}
	if manifest == nil {
		loaded, err := r.loadManifest(ctx, id, version)
		if err != nil {
			return err
		}
		manifest = loaded
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	live, err := current()
	if err != nil {
		r.mu.Unlock()
		return err
	}
	live.Manifest = manifest
	type job struct {
		skill  AgentSkill
		source PackageSource
	}
	var jobs []job
	r.allowedMu.Lock()
	for _, skill := range manifest.Skills {
		source := r.expertSkillSourceLocked(skill, id)
		r.allowedPackages[source.ResourceID] = source
		jobs = append(jobs, job{skill: skill, source: source})
	}
	r.allowedMu.Unlock()
	r.mu.Unlock()
	groupCtx, cancelGroup := context.WithCancelCause(ctx)
	defer cancelGroup(nil)
	results := make([]*ExpertPackage, len(jobs))
	failures := make([]error, len(jobs))
	var wg gosync.WaitGroup
	for index, item := range jobs {
		wg.Add(1)
		go func(index int, item job) {
			defer wg.Done()
			prepared, err := r.packages.Ensure(groupCtx, item.source, 2)
			if err != nil {
				failures[index] = err
				cancelGroup(err)
				return
			}
			results[index] = &ExpertPackage{AgentSkill: item.skill, ExpertID: id, PackageDir: prepared.Path}
		}(index, item)
	}
	wg.Wait()
	var packages []ExpertPackage
	for _, result := range results {
		if result != nil {
			packages = append(packages, *result)
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	live, err = current()
	if live != nil {
		// 兄弟包失败也记住已完成的依赖：重试复用它们，目录移除时仍能回收这些半成品
		for _, pkg := range packages {
			exists := false
			for _, old := range r.expertSkills {
				if old.ExpertID == id && old.ID == pkg.ID && old.PackageSHA256 == pkg.PackageSHA256 && old.PackageDir == pkg.PackageDir {
					exists = true
				}
			}
			if !exists {
				r.expertSkills = append(r.expertSkills, pkg)
			}
		}
		r.saveExpertPackagesLocked()
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	if err != nil {
		return err
	}
	for _, err := range failures {
		if err != nil {
			return err
		}
	}
	kept := []ExpertPackage{}
	for _, pkg := range r.expertSkills {
		if pkg.ExpertID != id {
			kept = append(kept, pkg)
		}
	}
	r.expertSkills = append(kept, packages...)
	live.Prepared = true
	r.saveExpertPackagesLocked()
	return nil
}

func (r *ResourceSync) loadManifest(ctx context.Context, id, version string) (*ExpertManifest, error) {
	key := id + "/" + version
	r.mu.Lock()
	loading := r.expertPreparations[key]
	if loading == nil {
		var descriptor map[string]any
		if catalog := r.catalogs["experts"]; catalog != nil {
			if current := catalog.Current(); current != nil {
				for _, item := range listOf(current["experts"]) {
					if row, ok := item.(map[string]any); ok && row["id"] == id {
						descriptor = row
					}
				}
			}
		}
		if descriptor == nil {
			r.mu.Unlock()
			return nil, ErrExpertUnavailable
		}
		path, _ := descriptor["manifest_path"].(string)
		loading = &manifestLoad{done: make(chan struct{})}
		r.expertPreparations[key] = loading
		r.mu.Unlock()
		go func() {
			manifest, err := r.fetchManifest(path, id, version)
			loading.manifest, loading.err = manifest, err
			r.mu.Lock()
			delete(r.expertPreparations, key)
			r.mu.Unlock()
			close(loading.done)
		}()
	} else {
		r.mu.Unlock()
	}
	select {
	case <-loading.done:
		return loading.manifest, loading.err
	case <-ctx.Done():
		return nil, context.Cause(ctx)
	}
}

func (r *ResourceSync) fetchManifest(path, id, version string) (*ExpertManifest, error) {
	ctx, cancel := context.WithTimeout(r.ctx, catalogTimeout)
	defer cancel()
	var raw json.RawMessage
	if err := r.o.API.Request(ctx, path, "GET", nil, &raw); err != nil {
		return nil, err
	}
	var probe map[string]any
	if json.Unmarshal(raw, &probe) != nil || probe == nil {
		return nil, errors.New("Invalid expert manifest")
	}
	_, hasPrompt := probe["prompt"].(string)
	_, hasSkills := probe["skills"].([]any)
	if probe["expert_id"] != id || probe["version"] != version || !hasPrompt || !hasSkills {
		return nil, errors.New("Invalid expert manifest")
	}
	var manifest ExpertManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, errors.New("Invalid expert manifest")
	}
	_, hasAvailable := probe["available"].(bool)
	_, hasRules := probe["rules"].([]any)
	_, hasConnectors := probe["connectors"].([]any)
	_, hasIssues := probe["issues"].([]any)
	if hasAvailable && hasRules && hasConnectors && hasIssues {
		r.mu.Lock()
		r.rememberManifestLocked(&manifest)
		r.mu.Unlock()
	}
	return &manifest, nil
}

// SkillStates 是给定（或全部）服务端技能的包状态。
func (r *ResourceSync) SkillStates(ids []string) []PackageState {
	var selected map[string]bool
	if ids != nil {
		selected = map[string]bool{}
		for _, id := range ids {
			selected[id] = true
		}
	}
	r.mu.Lock()
	var sources []PackageSource
	for _, id := range r.skillOrder {
		skill := r.skillSources[id]
		if selected != nil && !selected["skill/server/"+id] {
			continue
		}
		sources = append(sources, r.sourceLocked(skill, ""))
	}
	r.mu.Unlock()
	out := []PackageState{}
	for _, source := range sources {
		out = append(out, r.packages.State(source))
	}
	return out
}

func (r *ResourceSync) saveExpertPackagesLocked() {
	if r.expertSkills == nil {
		r.expertSkills = []ExpertPackage{}
	}
	serialized, _ := json.Marshal(r.expertSkills)
	if string(serialized) == r.expertPackagesJSON {
		return
	}
	if err := store.WriteJSON(expertPackagesFile(r.o.ProfileDir), r.expertSkills); err != nil {
		r.log("expert package cache write failed: " + err.Error())
		return
	}
	r.expertPackagesJSON = string(serialized)
}
