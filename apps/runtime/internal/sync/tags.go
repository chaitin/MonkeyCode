/**
 * [INPUT]: 依赖控制面 /api/v1/{skills,experts,connectors}/tags 与 ETag 目录缓存。
 * [OUTPUT]: 提供 Tags，按资源类型拉取去重后的标签目录。
 * [POS]: sync 的标签目录；每类各自单飞请求、各自缓存，只在内存保留，随账号同步器一起丢弃。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

// tagKinds 是有标签目录的资源类型 → 上报用的名字与不可用时的错误码。
var tagKinds = map[string]struct{ label, unavailable string }{
	"skills":     {"技能", "skill_tags_unavailable"},
	"experts":    {"专家", "expert_tags_unavailable"},
	"connectors": {"连接器", "connector_tags_unavailable"},
}

// TagKinds 给 ACP 路由用：资源类型 → 账号未就绪时的错误码，和 Tags 用同一张表。
func TagKinds() map[string]string {
	out := map[string]string{}
	for kind, meta := range tagKinds {
		out[kind] = meta.unavailable
	}
	return out
}

// tagDirectory 是一类资源的标签目录：并发调用共用一个在途请求。
type tagDirectory struct {
	catalog controlplane.Catalog
	request chan struct{}
	result  map[string]any
	err     error
}

// Tags 拉取一类资源的标签目录（skills、experts、connectors），返回 {version, tags}。
func (r *ResourceSync) Tags(ctx context.Context, kind string) (map[string]any, error) {
	meta, known := tagKinds[kind]
	if !known {
		return nil, fmt.Errorf("unknown tag kind %q", kind)
	}
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return nil, errors.New(meta.unavailable)
	}
	if r.tags == nil {
		r.tags = map[string]*tagDirectory{}
	}
	directory := r.tags[kind]
	if directory == nil {
		directory = &tagDirectory{}
		r.tags[kind] = directory
	}
	request := directory.request
	if request == nil {
		request = make(chan struct{})
		directory.request = request
		r.mu.Unlock()
		go r.refreshTags(kind, meta.label, directory, request)
	} else {
		r.mu.Unlock()
	}
	select {
	case <-request:
	case <-ctx.Done():
		return nil, context.Cause(ctx)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if directory.err != nil {
		return nil, directory.err
	}
	return directory.result, nil
}

func (r *ResourceSync) refreshTags(kind, label string, directory *tagDirectory, request chan struct{}) {
	refreshCtx, cancel := context.WithTimeout(r.ctx, catalogTimeout)
	defer cancel()
	invalid := fmt.Errorf("Invalid %s tags", strings.TrimSuffix(kind, "s"))
	_, err := directory.catalog.Refresh(refreshCtx, r.o.API, "/api/v1/"+kind+"/tags", func(value controlplane.Document) (controlplane.Document, error) {
		if value == nil {
			return nil, invalid
		}
		if _, ok := value["version"].(string); !ok {
			return nil, invalid
		}
		if _, ok := value["tags"].([]any); !ok {
			return nil, invalid
		}
		// 单个标签有问题只丢这一个，筛选和编辑照常可用；规则与资源行上的标签一致（SanitizeTags）
		clean, dropped := controlplane.SanitizeTags(value["tags"])
		if dropped {
			r.report(kind+" tags", fmt.Sprintf("%s标签目录里有 id 或名称无效、或 id 重复的标签，已跳过", label))
		}
		tags := make([]any, 0, len(clean))
		for _, tag := range clean {
			tags = append(tags, tag)
		}
		out := controlplane.Document{}
		for key, item := range value {
			out[key] = item
		}
		out["tags"] = tags
		return out, nil
	})
	r.mu.Lock()
	if err != nil {
		directory.err = err
		directory.result = nil
	} else {
		directory.err = nil
		directory.result = directory.catalog.Current()
	}
	if directory.request == request {
		directory.request = nil
	}
	r.mu.Unlock()
	close(request)
}
