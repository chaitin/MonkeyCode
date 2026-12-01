package app

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"path/filepath"
	"sort"
	"strings"
)

func (a *App) botAttachments(ctx context.Context, target device.Identity, p params) (files []session.AttachmentSource, release func(), err error) {
	ls, _ := p["attachments"].([]any)
	clean := []func(){}
	release = func() {
		for i := len(clean) - 1; i >= 0; i-- {
			clean[i]()
		}
	}
	defer func() {
		if err != nil {
			release()
		}
	}()
	if len(ls) == 0 {
		return
	}
	if a.uploads == nil {
		err = jsonrpc.InvalidRequest("uploads_unavailable")
		return
	}
	type selection struct {
		index    int
		name, id string
		ref      device.FileRef
	}
	selections := make([]selection, 0, len(ls))
	seen := map[string]bool{}
	for i, item := range ls {
		m, ok := item.(map[string]any)
		name, _ := m["name"].(string)
		if !ok || len(m) != 2 || strings.TrimSpace(name) == "" || filepath.Base(name) != name || strings.ContainsAny(name, "/\\") || name == "." || name == ".." {
			err = jsonrpc.InvalidParams("invalid_attachment")
			return
		}
		s := selection{index: i, name: name}
		if v, ok := m["uploadId"].(string); ok {
			if v == "" || seen[v] {
				err = jsonrpc.InvalidParams("invalid_attachment")
				return
			}
			seen[v] = true
			s.id = v
		} else {
			raw, _ := json.Marshal(m["fileRef"])
			ref, e := device.ParseFileRef(raw)
			if e != nil || ref.Identity != target {
				err = denied()
				return
			}
			s.ref = ref
		}
		selections = append(selections, s)
	}
	// 与队列使用同一上传锁顺序；写回时保留提交顺序。
	sort.SliceStable(selections, func(i, j int) bool { return selections[i].id < selections[j].id })
	done, e := a.uploads.BeginCopy(ctx)
	if e != nil {
		err = e
		return
	}
	clean = append(clean, done)
	files = make([]session.AttachmentSource, len(ls))
	for _, s := range selections {
		source := session.AttachmentSource{Name: s.name}
		if v := s.id; v != "" {
			sid, e := a.uploads.SourceSession(target, v)
			if e != nil {
				err = e
				return
			}
			if _, err = a.botSession(sid); err != nil {
				return
			}
			f, info, e := a.uploads.OpenSource(ctx, target, sid, v)
			if e != nil {
				err = e
				return
			}
			clean = append(clean, func() { f.Close() })
			if s.name != info.Name {
				err = jsonrpc.InvalidParams("attachment_name_mismatch")
				return
			}
			source.Reader = f
			source.Size = info.Size
			source.SHA256 = info.SHA256
		} else {
			ref := s.ref
			if _, err = a.botSession(ref.SessionID); err != nil {
				return
			}
			f, e := a.uploads.OpenReference(ctx, ref)
			if e != nil {
				err = e
				return
			}
			clean = append(clean, func() { f.Close() })
			source.Reader = f
			source.Size = f.Size
			source.SHA256 = f.SHA256
		}
		files[s.index] = source
	}
	return
}
