package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule/cronexpr"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"strconv"
	"strings"
	"time"
)

type chatScheduleInput struct {
	Rule, Clock, StartDate, EndDate, EndClock, Color, Project, Model, Effort, Notice, Expert *string
	At, ExpiresAt                                                                            *int64
	MediaModels                                                                              *struct{ Image, Video *string }
	Resources                                                                                *[]store.PreferenceChange
	Attachments                                                                              *[]schedule.Attachment
	PageNewChat                                                                              *bool `json:"newChat"`
	ID                                                                                       string
	Revision                                                                                 int
	Prompt, Name, Cron, Zone                                                                 *string
	Enabled, Recurring                                                                       *bool
	Ongoing                                                                                  *bool
	NewChat                                                                                  *bool `json:"new_chat"`
	Delay                                                                                    int   `json:"delay_seconds"`
	Stop                                                                                     bool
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
	for key, value := range map[string]any{"clock": p.Clock, "startDate": p.StartDate, "endDate": p.EndDate, "endClock": p.EndClock, "color": p.Color, "project": p.Project, "model": p.Model, "effort": p.Effort, "notice": p.Notice, "expert": p.Expert, "mediaModels": p.MediaModels, "at": p.At, "expiresAt": p.ExpiresAt} {
		result[key] = value
	}
	choices := []store.PreferenceChange{}
	if p.Resources != "" {
		_ = json.Unmarshal([]byte(p.Resources), &choices)
	}
	result["resources"] = choices
	files := []map[string]string{}
	for _, f := range p.Attachments {
		files = append(files, map[string]string{"name": f.Name, "uri": f.URI})
	}
	result["attachments"] = files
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
	if in.Ongoing != nil && (in.ExpiresAt != nil || in.EndDate != nil) {
		return fmt.Errorf("请只选一种截止方式")
	}
	if in.Ongoing != nil {
		if *in.Ongoing {
			spec.ExpiresAt = 0
			spec.EndDate = ""
		} else {
			spec.ExpiresAt = now.Add(7 * 24 * time.Hour).UnixMilli()
		}
	}
	if in.ExpiresAt != nil {
		if *in.ExpiresAt < 0 || *in.ExpiresAt > 253402300799999 {
			return fmt.Errorf("无效截止时间")
		}
		spec.ExpiresAt = *in.ExpiresAt
	}
	if in.EndDate != nil {
		spec.EndDate = *in.EndDate
		if in.ExpiresAt == nil {
			spec.ExpiresAt = 0
		}
	}
	if in.StartDate != nil {
		spec.StartDate = *in.StartDate
	}
	if in.EndClock != nil {
		spec.EndClock = *in.EndClock
	}
	if in.Cron == nil && in.Recurring == nil {
		if in.Rule != nil {
			spec.Rule = *in.Rule
			if spec.Rule != "once" && spec.Rule != "adaptive" {
				spec.At = 0
			}
		}
		if in.Clock != nil {
			if expr, ok := strings.CutPrefix(spec.Rule, "cron:"); ok {
				parts := strings.Fields(expr)
				at, e := time.Parse("15:04", *in.Clock)
				if e != nil || len(parts) != 5 {
					return fmt.Errorf("无效的任务时刻")
				}
				_, m := strconv.Atoi(parts[0])
				_, h := strconv.Atoi(parts[1])
				if m != nil || h != nil {
					return fmt.Errorf("多个运行时刻请直接修改 cron 表达式")
				}
				parts[0], parts[1] = strconv.Itoa(at.Minute()), strconv.Itoa(at.Hour())
				spec.Rule = "cron:" + strings.Join(parts, " ")
			}
			if spec.Rule == "once" || spec.Rule == "adaptive" {
				return fmt.Errorf("一次性任务和自动跟进请使用 at 设置时间")
			}
			spec.Clock = *in.Clock
		}
		if in.At != nil {
			if spec.Rule != "once" && spec.Rule != "adaptive" {
				return fmt.Errorf("at 只适用于一次性和跟进任务")
			}
			spec.At = *in.At
		}
		if (spec.Rule == "once" || spec.Rule == "adaptive") && (in.StartDate != nil || in.EndDate != nil || in.EndClock != nil || in.Ongoing != nil) {
			return fmt.Errorf("一次性任务和跟进使用绝对时间，不接受重复日期范围")
		}
		return nil
	}
	if in.Rule != nil || in.At != nil || in.Clock != nil {
		return fmt.Errorf("请使用 cron 和 recurring，或使用 rule 与对应的时间参数，不要混用")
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
	spec.Rule = "cron:" + expr
	spec.At = 0
	spec.Clock = at.Format("15:04")
	if !*in.Recurring {
		if in.StartDate != nil || in.EndDate != nil || in.Ongoing != nil || in.ExpiresAt != nil {
			return fmt.Errorf("单次 cron 不使用重复期限")
		}
		spec.ExpiresAt = 0
		spec.StartDate = ""
		spec.EndDate = ""
		spec.Rule = "once"
		spec.At = at.UnixMilli()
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
		if (in.Prompt == nil || strings.TrimSpace(*in.Prompt) == "") && (in.Attachments == nil || len(*in.Attachments) == 0) {
			return nil, fmt.Errorf("请提供任务指令")
		}
		prompt := ""
		if in.Prompt != nil {
			prompt = strings.TrimSpace(*in.Prompt)
		}
		title := []rune(strings.SplitN(prompt, "\n", 2)[0])
		if len(title) == 0 && in.Attachments != nil && len(*in.Attachments) > 0 {
			title = []rune((*in.Attachments)[0].Name)
		}
		title = title[:min(len(title), 48)]
		p = schedule.Plan{ID: uuid.NewString(), Enabled: true, Spec: schedule.Spec{Name: string(title), Prompt: prompt, Project: info.ProjectID, OriginSession: sid, RunMode: mode, Expert: info.ExpertID, Model: info.Model, Effort: "default", Notice: "all", Zone: "UTC", Clock: "00:00"}}
		p.NewChat = tool == "CronCreate" // 自动跟进依赖原聊天的上下文，不使用普通任务的默认值。
		if in.Color == nil {
			p.Color = schedule.RandomLabelColor()
		}
		if tool == "ScheduleWakeup" {
			if in.Delay < 60 || in.Delay > 3600 {
				return nil, fmt.Errorf("间隔必须为 60 到 3600 秒")
			}
			p.Rule = "adaptive"
			p.At = now.Add(time.Duration(in.Delay) * time.Second).UnixMilli()
		} else if in.Cron == nil && in.Rule == nil {
			return nil, fmt.Errorf("请提供时间规则")
		}
		if in.Rule != nil && *in.Rule == "adaptive" {
			return nil, fmt.Errorf("使用 ScheduleWakeup 创建跟进任务")
		}
		if in.Rule != nil && !strings.HasPrefix(*in.Rule, "cron:") && *in.Rule != "once" && in.Clock == nil {
			return nil, fmt.Errorf("请提供任务时刻 clock")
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
	}
	if in.Enabled != nil {
		p.Enabled = *in.Enabled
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
	info, err := a.store.Live(sid)
	if err != nil || info == nil {
		return nil, denied()
	}
	if err := a.applyChatOptions(&p, in, info); err != nil {
		return nil, err
	}
	if err := a.validateScheduleSave(p.ID, p.Revision, p.Spec, p.Enabled); err != nil {
		return nil, err
	}
	if err := db.SaveWithAttachments(p.ID, p.Revision, p.Spec, p.Enabled, now, schedule.WorkspaceAttachmentReader(info.Cwd)); err != nil {
		return nil, err
	}
	a.schedulesChanged()
	p, err = db.Plan(p.ID)
	if err != nil {
		return nil, err
	}
	return jobReceipt(p), nil
}
