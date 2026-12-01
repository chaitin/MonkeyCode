package sync

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// PackageFlows uses a pinned expert manifest, or the visible catalog for newly selected skills.
func (r *ResourceSync) PackageFlows(ctx context.Context, expertID string, ids []string) []expertflow.PackageView {
	out := make([]expertflow.PackageView, 0, len(ids))
	budget := 192 * 1024
	if len(ids) == 0 {
		return out
	}
	if expertID != "" {
		_ = r.EnsureExpert(ctx, expertID)
	} else if !r.Ready("skills") && ctx.Err() == nil {
		r.Refresh(ctx, "skills")
	}
	for _, id := range ids {
		view := expertflow.PackageView{ID: id, Name: id, Status: "unavailable"}
		if expertID == "" && ctx.Err() == nil {
			// An unknown ID is not a reason to refresh the entire catalog for each item.
			if _, visible := r.flowSource("", id); !visible {
				out = append(out, view)
				continue
			}
			if err := r.EnsureSkill(ctx, id, 2); err != nil {
				out = append(out, view)
				continue
			}
		}
		source, ok := r.flowSource(expertID, id)
		if ok && ctx.Err() == nil && r.packages.valid(source) {
			view.Name = source.Name
			prepared := r.packages.Cached(source)
			if prepared != nil && r.packages.Ready(source) && prepared.Version == source.PackageSHA256 && prepared.Path == r.packages.path(source) {
				view.PackageProjection, view.Status = readPackageFlows(store.ResourceRoot(r.o.ProfileDir), prepared.Path)
				if view.Status == "ready" {
					b, _ := json.Marshal(view)
					if len(b) > budget {
						view.PackageProjection = nil
						view.Status = "too_large"
					} else {
						budget -= len(b)
					}
				}
			}
			live, still := r.flowSource(expertID, id)
			if !still || live.PackageSHA256 != source.PackageSHA256 || !r.packages.valid(source) || ctx.Err() != nil {
				view = expertflow.PackageView{ID: id, Name: id, Status: "unavailable"}
			}
		}
		out = append(out, view)
	}
	return out
}
func (r *ResourceSync) flowSource(expertID, id string) (PackageSource, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.stopped {
		if expertID == "" {
			if sk, ok := r.skillSources[id]; ok {
				return r.sourceLocked(sk, ""), true
			}
		} else {
			for _, e := range r.experts {
				if e.ID == expertID && e.Available && e.Manifest != nil {
					for _, sk := range e.Manifest.Skills {
						if sk.ID == id {
							return r.expertSkillSourceLocked(sk, expertID), true
						}
					}
					break
				}
			}
		}
	}
	return PackageSource{}, false
}
func readPackageFlows(base, dir string) (*expertflow.PackageProjection, string) {
	rel, err := filepath.Rel(base, dir)
	if err != nil || !filepath.IsLocal(rel) {
		return nil, "unavailable"
	}
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		return nil, "unavailable"
	}
	realDir, err := filepath.EvalSymlinks(dir)
	if err != nil || realDir != filepath.Join(realBase, rel) {
		return nil, "unavailable"
	}
	root, err := os.OpenRoot(realDir)
	if err != nil {
		return nil, "unavailable"
	}
	defer root.Close()
	const file = "workflow.json"
	const limit = 128 * 1024
	info, err := root.Lstat(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, "none"
	}
	if err != nil || !info.Mode().IsRegular() {
		return nil, "unavailable"
	}
	if info.Size() > limit {
		return nil, "too_large"
	}
	f, err := root.Open(file)
	if err != nil {
		return nil, "unavailable"
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, "unavailable"
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, "unavailable"
	}
	if len(data) > limit {
		return nil, "too_large"
	}
	routes, err := expertflow.ProjectPackage(data)
	if err != nil {
		return nil, "unsupported"
	}
	return routes, "ready"
}
