package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

type expertDirectoryKey struct {
	library          *session.Library
	source           *configsync.ResourceSync
	local, remote    uint64
	epoch            uint64
	user             string
	active, writable bool
}
type chatExpertCache struct {
	sync.Mutex
	key   expertDirectoryKey
	index *expertTextIndex
}

func (a *App) expertDirectoryKey() expertDirectoryKey {
	k := expertDirectoryKey{library: a.library, source: a.resources, local: a.library.ExpertDirectoryEpoch(), user: a.opts.UserID, epoch: a.logoutEpoch.Load(), writable: a.canCreateChatExpert()}
	if k.source != nil {
		k.remote, k.active = k.source.ExpertDirectoryState()
	}
	return k
}

func (k expertDirectoryKey) rows() []expertTextRow {
	lib := k.library.Snapshot()
	availableSkills := map[string]bool{}
	for _, s := range lib.Skills {
		if s.Error == "" {
			availableSkills[s.ID] = true
		}
	}
	var server []configsync.ServerExpert
	if k.active {
		server = k.source.ServerExperts()
		for _, s := range k.source.ServerSkills() {
			availableSkills["skill/server/"+s.ID] = true
		}
	}
	rows := make([]expertTextRow, 0, len(lib.Experts)+len(server))
	reserved := map[string]bool{}
	for _, e := range server {
		reserved[e.ID] = true
		if !e.Available {
			continue
		}
		user, _ := e.User.(map[string]any)
		rows = append(rows, expertTextRow{ID: e.ID, Name: e.Name, Description: e.Description, Names: e.NameI18n, Descriptions: e.DescriptionI18n, Origin: e.Origin, Scope: e.Scope, Owned: k.writable && e.OwnershipType == "user" && user["id"] == k.user})
	}
	for _, e := range lib.Experts {
		if reserved[e.ID] || !visibleLocalPickerExpert(e, func(id string) bool { return availableSkills[id] }) {
			continue
		}
		d := e.Definition
		rows = append(rows, expertTextRow{ID: e.ID, Name: d.Name, Description: d.Description, Names: d.NameI18n, Descriptions: d.DescriptionI18n, Origin: e.Origin, Scope: e.Scope, Builtin: e.Capability != ""})
	}
	return rows
}

var errExpertDirectoryChanged = errors.New("专家目录已变化，请重新查询")

func (a *App) chatExpertIndex() (*expertTextIndex, expertDirectoryKey, error) {
	cache := &a.expertSearchCache
	cache.Lock()
	defer cache.Unlock()
	for attempt := 0; attempt < 2; attempt++ {
		key := a.expertDirectoryKey()
		if cache.index != nil && cache.key == key {
			return cache.index, key, nil
		}
		rows := key.rows()
		previous := cache.key
		previous.local, previous.remote = key.local, key.remote
		index := cache.index
		if index == nil || previous != key || !index.unchanged(rows) {
			index = newExpertTextIndex(rows)
		}
		if a.expertDirectoryKey() != key {
			continue
		}
		cache.key, cache.index = key, index
		return index, key, nil
	}
	return nil, expertDirectoryKey{}, errExpertDirectoryChanged
}

func (a *App) readOnlyExpertSkills(row expertTextRow) (any, error) {
	if row.Origin == "server" {
		if a.resources != nil {
			if e, ok := a.resources.ServerExpert(row.ID); ok && e.Available {
				return pickerExpertSummaries(session.LibrarySnapshot{}, nil, []configsync.ServerExpert{e})[0]["skills"], nil
			}
		}
		return nil, errExpertDirectoryChanged
	}
	lib := a.library.Snapshot()
	for _, e := range lib.Experts {
		if !e.Server && e.ID == row.ID {
			if e.Enabled && e.Error == "" {
				return e.Skills, nil
			}
			lib.Experts = []session.CompiledExpert{e}
			var skills []configsync.ServerSkill
			if a.resources != nil {
				skills = a.resources.ServerSkills()
			}
			if rows := pickerExpertSummaries(lib, skills, nil); len(rows) == 1 {
				return rows[0]["skills"], nil
			}
			break
		}
	}
	return nil, errExpertDirectoryChanged
}

func (a *App) searchChatExperts(ctx context.Context, raw json.RawMessage, language string, current func() error) (any, error) {
	if err := validateCatalogArgs([]scheduleTool{expertSearchTool}, expertSearchTool.Name, raw); err != nil {
		return nil, err
	}
	var p struct{ ID, Query, Cursor string }
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	if utf8.RuneCountInString(p.Query) > 1024 || len(p.Cursor) > 128 || p.ID != "" && (p.Query != "" || p.Cursor != "") {
		return nil, errors.New("按 id 查询详情，或传 query 与可选 cursor 翻页；关键词最多 1024 字")
	}
	if err := current(); err != nil {
		return nil, err
	}
	x, key, err := a.chatExpertIndex()
	if err != nil {
		return nil, err
	}
	var result any
	if p.ID == "" {
		result, err = x.page(p.Query, language, p.Cursor)
	} else {
		n, ok := x.byID[p.ID]
		if !ok {
			return nil, errors.New("当前专家列表中没有此专家")
		}
		row := x.docs[n].expertTextRow
		if row.Owned {
			result, err = a.expertWorkflows(ctx, expertSearchTool.Name, raw, nil, current)
		} else {
			item := row.display(language)
			item["skills"], err = a.readOnlyExpertSkills(row)
			result = item
		}
	}
	if err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	if a.expertDirectoryKey() != key {
		live, _, err := a.chatExpertIndex()
		if err != nil || live != x {
			return nil, errExpertDirectoryChanged
		}
	}
	return result, nil
}
