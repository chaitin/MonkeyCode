// [INPUT]: 读取当前账号会话索引与独立引擎原子保存的 v1/v2 cron.json。
// [OUTPUT]: 通过远程会话只读通道返回提醒摘要、排定时刻和来源会话。
// [POS]: 独立工作台按当前会话实例的存活状态展示未完成提醒。读取不恢复会话，也不参与引擎调度。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
)

const sessionRemindersMethod = "_monkeyai/session/reminders"

type sessionReminder struct {
	SessionID string `json:"sessionId"`
	ID        string `json:"id"`
	Prompt    string `json:"prompt"`
	Rule      string `json:"rule"`
	Next      int64  `json:"next"`
	Stopped   bool   `json:"stopped"`
}

type sessionReminders struct {
	Items      []sessionReminder `json:"items"`
	Unreadable int               `json:"unreadable"`
}

func (a *App) registerSessionReminders() {
	if a.opts.DeploymentMode == remote.Standalone {
		a.sessionHTTPReader(sessionRemindersMethod, a.readSessionReminders)
	}
}

func (a *App) readSessionReminders(ctx context.Context, raw json.RawMessage) (any, error) {
	if _, err := parseParams(raw); err != nil {
		return nil, err
	}
	result := sessionReminders{Items: []sessionReminder{}}
	root, err := a.openReminderSessions()
	if errors.Is(err, os.ErrNotExist) {
		return result, nil
	}
	if err != nil {
		return nil, jsonrpc.Internal("reminders_unavailable")
	}
	defer root.Close()
	now := time.Now()
	for _, s := range a.store.List() {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		items, err := readSessionReminderFile(root, s.ID, now, a.sessions.EngineActive(s.ID))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			result.Unreadable++
			continue
		}
		result.Items = append(result.Items, items...)
	}
	slices.SortStableFunc(result.Items, func(a, b sessionReminder) int {
		if a.Next == b.Next {
			return 0
		}
		if b.Next == 0 || (a.Next > 0 && a.Next < b.Next) {
			return -1
		}
		return 1
	})
	return result, nil
}

func (a *App) openReminderSessions() (*os.Root, error) {
	root, err := os.OpenRoot(a.engine.EngineDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return reminderDirectory(root, "sessions")
}

// 文件损坏时继续交给原引擎。所有旧提醒已结束后，聊天可使用设备计划库。
func (a *App) usesLegacyReminderTools(sid string, active bool) bool {
	root, err := a.openReminderSessions()
	if err != nil {
		return !errors.Is(err, os.ErrNotExist)
	}
	defer root.Close()
	items, err := readSessionReminderFile(root, sid, time.Now(), active)
	return len(items) > 0 || (err != nil && !errors.Is(err, os.ErrNotExist))
}

func reminderDirectory(parent *os.Root, name string) (*os.Root, error) {
	info, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, os.ErrInvalid
	}
	return parent.OpenRoot(name)
}

func readSessionReminderFile(sessions *os.Root, sid string, now time.Time, active bool) ([]sessionReminder, error) {
	root, err := reminderDirectory(sessions, sid)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	const path = "cron.json"
	info, err := root.Lstat(path)
	if err != nil {
		return nil, err
	}
	// 上游最多 50 条、每条指令 100 KB。预算覆盖 JSON 字符转义。
	const maxFileSize = 32 << 20
	if !info.Mode().IsRegular() || info.Size() > maxFileSize {
		return nil, os.ErrInvalid
	}
	f, err := root.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		return nil, os.ErrInvalid
	}
	var saved struct {
		Version int
		Jobs    []struct {
			ID, Kind, State, Cron, Prompt string
			Recurring                     bool
			Next                          time.Time `json:"next_run_at"`
			Expires                       time.Time `json:"expires_at"`
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxFileSize || json.Unmarshal(data, &saved) != nil || saved.Jobs == nil || (saved.Version != 1 && saved.Version != 2) {
		return nil, os.ErrInvalid
	}
	var items []sessionReminder
	for _, j := range saved.Jobs {
		if j.ID == "" || strings.TrimSpace(j.Prompt) == "" {
			return nil, os.ErrInvalid
		}
		// 活跃实例仍可能排队或执行已到点的轮次，只有引擎完成或取消后才删除。
		// 未载入的固定提醒沿用引擎恢复时的到期过滤。
		rule := "once"
		if j.Kind == "adaptive" {
			rule = "adaptive"
		} else if j.Recurring {
			if !active && !j.Expires.After(now) {
				continue
			}
			rule = "cron:" + j.Cron
		} else if !active && !j.Next.After(now) {
			continue
		}
		preview := []rune(j.Prompt)
		if len(preview) > 320 {
			preview = append(preview[:320], '…')
		}
		item := sessionReminder{SessionID: sid, ID: j.ID, Prompt: string(preview), Rule: rule, Stopped: j.State == "stopped"}
		if !j.Next.IsZero() {
			item.Next = j.Next.UnixMilli()
		}
		items = append(items, item)
	}
	return items, nil
}
