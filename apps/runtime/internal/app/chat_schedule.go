package app

import (
	"database/sql"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule/cronexpr"
	"github.com/google/uuid"
	"strings"
	"time"
)

type chatScheduleInput struct {
	ID                       string
	Revision                 int
	Prompt, Name, Cron, Zone *string
	Enabled, Recurring       *bool
	Ongoing                  *bool
	NewChat                  bool `json:"new_chat"`
	Delay                    int  `json:"delay_seconds"`
	Stop                     bool
}

func (a *App) schedulesChanged() {
	for _, c := range a.clients.All() {
		if a.clients.IsPage(c) && access.FromContext(c.Context()) == nil {
			c.Notify("_monkeyai/schedules/changed", map[string]any{})
		}
	}
}
func jobReceipt(p schedule.Plan) map[string]any {
	var next any
	if p.Next > 0 {
		zone, _ := time.LoadLocation(p.Zone)
		next = time.UnixMilli(p.Next).In(zone).Format(time.RFC3339)
	}
	result := map[string]any{"id": p.ID, "revision": p.Revision, "name": p.Name, "prompt": p.Prompt, "rule": p.Rule, "enabled": p.Enabled, "zone": p.Zone, "next_run_at": next, "new_chat": p.NewChat}
	if p.ExpiresAt > 0 {
		result["expires_at"] = time.UnixMilli(p.ExpiresAt).UTC().Format(time.RFC3339)
	}
	return result
}
func setChatTiming(spec *schedule.Spec, in chatScheduleInput, now time.Time) error {
	if in.Zone != nil {
		spec.Zone = *in.Zone
	}
	loc, err := time.LoadLocation(spec.Zone)
	if err != nil || spec.Zone == "" || spec.Zone == "Local" {
		return fmt.Errorf("请指定 IANA 时区，例如 Asia/Shanghai")
	}
	if in.Cron == nil && in.Recurring == nil {
		if in.Ongoing != nil {
			return fmt.Errorf("修改重复期限时请同时指定 cron 和 recurring")
		}
		return nil
	}
	if in.Cron == nil || in.Recurring == nil || len(*in.Cron) > 256 {
		return fmt.Errorf("请同时指定 cron 和 recurring")
	}
	parsed, expr, err := cronexpr.Parse(*in.Cron)
	if err != nil {
		return err
	}
	at, err := parsed.Next(now.In(loc))
	if err != nil {
		return err
	}
	wasRecurring := strings.HasPrefix(spec.Rule, "cron:")
	spec.Rule = "cron:" + expr
	spec.At = 0
	spec.Clock = at.Format("15:04")
	if !*in.Recurring {
		spec.ExpiresAt = 0
		spec.Rule = "once"
		spec.At = at.UnixMilli()
	} else if in.Ongoing != nil && *in.Ongoing {
		spec.ExpiresAt = 0
	} else if in.Ongoing != nil || !wasRecurring && !spec.NewChat {
		spec.ExpiresAt = now.Add(7 * 24 * time.Hour).UnixMilli()
	}
	return nil
}
func (a *App) chatSchedule(sid, mode, runID, tool string, in chatScheduleInput) (any, error) {
	now := time.Now()
	db := a.schedules
	if tool == "CronList" {
		plans, err := db.Plans()
		if err != nil {
			return nil, err
		}
		out := []map[string]any{}
		for _, p := range plans {
			if p.OriginSession == sid {
				out = append(out, jobReceipt(p))
			}
		}
		return out, nil
	}
	var p schedule.Plan
	if runID != "" {
		if tool != "ScheduleWakeup" {
			return nil, denied()
		}
		var run schedule.Run
		var err error
		run, err = db.AdaptiveRun(runID, sid)
		if err != nil {
			return nil, err
		}
		p, err = db.Plan(run.Plan)
		if err != nil {
			return nil, err
		}
		if p.OriginSession != sid || p.Rule != "adaptive" || !p.Enabled || p.Next != 0 || p.At != run.Spec.At {
			return nil, schedule.Conflict
		}
		if in.Stop == (in.Delay != 0) {
			return nil, fmt.Errorf("须选择下一次检查或结束")
		}
		if in.Stop {
			p.Enabled = false
		} else if in.Delay >= 60 && in.Delay <= 3600 {
			p.At = now.Add(time.Duration(in.Delay) * time.Second).UnixMilli()
		} else {
			return nil, fmt.Errorf("间隔必须为 60 到 3600 秒")
		}
	} else if tool == "CronCreate" || tool == "ScheduleWakeup" {
		info, err := a.store.Live(sid)
		if err != nil || info == nil {
			return nil, denied()
		}
		if in.Prompt == nil || strings.TrimSpace(*in.Prompt) == "" {
			return nil, fmt.Errorf("请提供任务指令")
		}
		prompt := strings.TrimSpace(*in.Prompt)
		title := []rune(strings.SplitN(prompt, "\n", 2)[0])
		title = title[:min(len(title), 48)]
		p = schedule.Plan{ID: uuid.NewString(), Enabled: true, Spec: schedule.Spec{Name: string(title), Prompt: prompt, Project: info.ProjectID, OriginSession: sid, RunMode: mode, NewChat: in.NewChat, Expert: info.ExpertID, Model: info.Model, Effort: "default", Notice: "all", Zone: "UTC", Clock: "00:00"}}
		if tool == "ScheduleWakeup" {
			if in.Delay < 60 || in.Delay > 3600 {
				return nil, fmt.Errorf("间隔必须为 60 到 3600 秒")
			}
			p.Rule = "adaptive"
			p.At = now.Add(time.Duration(in.Delay) * time.Second).UnixMilli()
		} else if in.Cron == nil {
			return nil, fmt.Errorf("请提供时间规则")
		}
	} else {
		var err error
		p, err = db.Plan(in.ID)
		if errors.Is(err, sql.ErrNoRows) || err == nil && p.OriginSession != sid {
			return nil, fmt.Errorf("当前会话没有这条任务")
		}
		if err != nil {
			return nil, err
		}
		if p.Revision != in.Revision {
			return nil, schedule.Conflict
		}
		if tool == "CronDelete" {
			err = db.Remove(p.ID, p.Revision)
			if err == nil {
				a.schedulesChanged()
			}
			return map[string]bool{"cancelled": err == nil}, err
		}
		if tool != "CronUpdate" {
			return nil, denied()
		}
		if in.Enabled != nil {
			p.Enabled = *in.Enabled
		}
	}
	if in.Prompt != nil {
		p.Prompt = strings.TrimSpace(*in.Prompt)
	}
	if in.Name != nil {
		p.Name = strings.TrimSpace(*in.Name)
	}
	if err := setChatTiming(&p.Spec, in, now); err != nil {
		return nil, err
	}
	if err := db.Save(p.ID, p.Revision, p.Spec, p.Enabled, now); err != nil {
		return nil, err
	}
	a.schedulesChanged()
	p, err := db.Plan(p.ID)
	if err != nil {
		return nil, err
	}
	return jobReceipt(p), nil
}
