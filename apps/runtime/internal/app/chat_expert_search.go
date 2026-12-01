package app

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"

	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

type expertTextRow struct {
	ID, Name, Description, Origin, Scope string
	Names, Descriptions                  controlplane.Localized
	Builtin, Owned                       bool
}

func (r expertTextRow) display(lang string) map[string]any {
	return map[string]any{"id": r.ID, "name": session.LocalizedExpertText(r.Names, lang, r.Name), "description": session.LocalizedExpertText(r.Descriptions, lang, r.Description), "origin": r.Origin, "scope": r.Scope, "builtin": r.Builtin, "read_only": !r.Owned}
}

func (a *App) visibleExpertRows(id string) []expertTextRow {
	lib := a.library.Snapshot()
	availableSkills := map[string]bool{}
	for _, s := range lib.Skills {
		if s.Error == "" {
			availableSkills[s.ID] = true
		}
	}
	var server []configsync.ServerExpert
	if a.resources != nil {
		var skills []configsync.ServerSkill
		server, skills = a.resources.ExpertPickerDirectory()
		for _, s := range skills {
			availableSkills["skill/server/"+s.ID] = true
		}
	}
	rows := []expertTextRow{}
	reserved := map[string]bool{}
	for _, e := range server {
		reserved[e.ID] = true
		if id != "" && id != e.ID {
			continue
		}
		user, _ := e.User.(map[string]any)
		owned := a.canCreateChatExpert() && e.OwnershipType == "user" && user["id"] == a.opts.UserID
		// 搜索只列可用专家；按准确编号管理本人专家不要求它能运行。
		if !e.Available && (id == "" || !owned) {
			continue
		}
		rows = append(rows, expertTextRow{ID: e.ID, Name: e.Name, Description: e.Description, Names: e.NameI18n, Descriptions: e.DescriptionI18n, Origin: e.Origin, Scope: e.Scope, Owned: owned})
	}
	for _, e := range lib.Experts {
		if id != "" && id != e.ID || reserved[e.ID] || !visibleLocalPickerExpert(e, func(id string) bool { return availableSkills[id] }) {
			continue
		}
		d := e.Definition
		rows = append(rows, expertTextRow{ID: e.ID, Name: d.Name, Description: d.Description, Names: d.NameI18n, Descriptions: d.DescriptionI18n, Origin: e.Origin, Scope: e.Scope, Builtin: e.Capability != ""})
	}
	return rows
}

var errExpertDirectoryChanged = errors.New("专家目录已变化，请重新查询")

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

func (a *App) getChatExpert(ctx context.Context, raw json.RawMessage, language string, current func() error) (any, error) {
	if err := validateCatalogArgs([]scheduleTool{expertGetTool}, expertGetTool.Name, raw); err != nil {
		return nil, err
	}
	var p struct{ ID string }
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	if strings.TrimSpace(p.ID) == "" {
		return nil, errors.New("需要准确的专家编号")
	}
	if err := current(); err != nil {
		return nil, err
	}
	rows := a.visibleExpertRows(p.ID)
	if len(rows) != 1 {
		return nil, errors.New("当前专家列表中没有此专家")
	}
	row := rows[0]
	var result any
	var err error
	if row.Owned {
		result, err = a.expertWorkflows(ctx, expertGetTool.Name, raw, nil, current)
	} else {
		item := row.display(language)
		item["skills"], err = a.readOnlyExpertSkills(row)
		result = item
	}
	if err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(rows, a.visibleExpertRows(p.ID)) {
		return nil, errExpertDirectoryChanged
	}
	return result, nil
}
