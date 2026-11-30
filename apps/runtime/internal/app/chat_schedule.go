// [INPUT]: 依赖来源会话、计划修订与工作区附件读取器。
// [OUTPUT]: 按聊天工具请求读写当前聊天的计划，回执还原旧计划最后一次选库，保留显式清空。
// [POS]: 会话工具与设备计划库之间的写入边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type chatScheduleInput struct {
	Steps                                                                            []string
	Rule, Clock, StartDate, EndDate, EndClock, Color, Project, Model, Effort, Expert *string
	At                                                                               *int64
	MediaModels                                                                      *struct{ Image, Video *string }
	Resources                                                                        *[]store.PreferenceChange
	Attachments                                                                      *[]schedule.Attachment
	PageNewChat                                                                      *bool `json:"newChat"`
	ID                                                                               string
	Revision                                                                         int
	Prompt, Name, Zone                                                               *string
	Enabled, Recurring                                                               *bool
	NewChat                                                                          *bool `json:"new_chat"`
	Delay                                                                            int   `json:"delay_seconds"`
	Stop                                                                             bool
}

func (a *App) schedulesChanged(writer *jsonrpc.Conn, sessionListChanged bool) {
	for _, c := range a.clients.All() {
		if a.scheduleClient(c) {
			c.Notify("_monkeyai/schedules/changed", map[string]bool{"sessionListChanged": sessionListChanged, "fromWriter": c == writer})
		}
	}
}
func jobReceipt(p schedule.Plan) map[string]any {
	var next any
	if p.Rule == "once" && p.At > 0 && p.At <= 253402300799999 {
		// 查询与编辑表单一致；这里只投影到本地副本，不改已排定的精确时刻。
		if loc, err := time.LoadLocation(p.Zone); err == nil {
			presentSingleDay(&p.Spec, loc)
		}
	}
	if p.Next > 0 {
		zone, _ := time.LoadLocation(p.Zone)
		if p.DisplayZone != "" {
			zone, _ = time.LoadLocation(p.DisplayZone)
		}
		next = time.UnixMilli(p.Next).In(zone).Format(time.RFC3339)
	}
	result := map[string]any{"id": p.ID, "revision": p.Revision, "name": p.Name, "prompt": p.Prompt, "rule": p.Rule, "enabled": p.Enabled, "zone": p.Zone, "next_run_at": next, "new_chat": p.NewChat}
	if p.DisplayZone != "" {
		result["displayZone"] = p.DisplayZone
	}
	for key, value := range map[string]any{"clock": p.Clock, "startDate": p.StartDate, "endDate": p.EndDate, "endClock": p.EndClock, "color": p.Color, "project": p.Project, "model": p.Model, "effort": p.Effort, "notice": p.Notice, "expert": p.Expert, "mediaModels": p.MediaModels, "at": p.At, "expiresAt": p.ExpiresAt} {
		result[key] = value
	}
	choices := []store.PreferenceChange{}
	if p.Resources != "" {
		_ = json.Unmarshal([]byte(p.Resources), &choices)
		normalized := choices[:0]
		knowledgeIndex := -1
		for _, choice := range choices {
			if (choice.Kind == "knowledge_selection" || choice.Kind == "skill_selection") && choice.IDs == nil {
				choice.IDs = []string{}
			}
			if choice.Kind == "knowledge_selection" {
				// 旧任务可重复替换选库，执行时只采用最后一项。
				if knowledgeIndex >= 0 {
					normalized[knowledgeIndex] = choice
					continue
				}
				knowledgeIndex = len(normalized)
			}
			normalized = append(normalized, choice)
		}
		choices = normalized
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

const singleRunFields = "只执行一次请填写 rule=daily、clock 和相同的 startDate、endDate，并指定 recurring=false"
const pageRulePattern = "^(daily|weekdays|[0-6]|interval:[1-9][0-9]{0,3}[mh])$"

var pageRule = regexp.MustCompile(pageRulePattern)
var editableCronClock = regexp.MustCompile(`^[0-9]{1,2} [0-9]{1,2} \* \* (\*|1-5|1,2,3,4,5|[0-7])$`)

func presentSingleDay(s *schedule.Spec, loc *time.Location) {
	at := time.UnixMilli(s.At).In(loc)
	s.Rule, s.Clock = "daily", at.Format("15:04")
	s.StartDate, s.EndDate, s.At, s.ExpiresAt = at.Format(time.DateOnly), at.Format(time.DateOnly), 0, 0
}

func setChatTiming(spec *schedule.Spec, in chatScheduleInput, now time.Time) error {
	creating := spec.Rule == ""
	if in.Zone != nil {
		spec.Zone = *in.Zone
	}
	loc, err := time.LoadLocation(spec.Zone)
	if err != nil || spec.Zone == "" || spec.Zone == "Local" {
		return fmt.Errorf("请指定 IANA 时区，例如 Asia/Shanghai")
	}
	single := in.Recurring != nil
	if single && (*in.Recurring || in.Rule == nil || *in.Rule != "daily" || in.Clock == nil || in.StartDate == nil || in.EndDate == nil || *in.StartDate == "" || *in.StartDate != *in.EndDate || in.At != nil || in.EndClock != nil) {
		return errors.New(singleRunFields)
	}
	if spec.Rule == "adaptive" && (in.Rule == nil || spec.OriginSession != "" && !spec.NewChat && spec.At > 0 && spec.At <= 253402300799999) {
		if in.Rule != nil || in.Clock != nil || in.StartDate != nil || in.EndDate != nil || in.EndClock != nil {
			return fmt.Errorf("自动跟进只能调整执行日期和时间，请使用 at")
		}
		if in.At != nil {
			spec.At = *in.At
		}
		return nil
	}
	if in.At != nil || in.Rule != nil && *in.Rule == "once" {
		return errors.New(singleRunFields)
	}
	if in.EndClock != nil && spec.EndClock == "" {
		return fmt.Errorf("只有原任务已有结束时间时才能调整或清除它")
	}
	if in.Rule != nil && !pageRule.MatchString(*in.Rule) {
		if !strings.HasPrefix(spec.Rule, "cron:") || !strings.HasPrefix(*in.Rule, "cron:") {
			return fmt.Errorf("请选择每天、工作日、每周指定日或固定间隔；只有已有自定义规则才能修改表达式")
		}
		if in.Clock != nil {
			return fmt.Errorf("修改自定义表达式时不要同时填写 clock")
		}
	}
	// 旧单次任务的表单显示为每天和同日起止；只改标题等信息不改原来的毫秒时刻。
	if spec.Rule == "once" && (in.Rule != nil || in.Clock != nil || in.StartDate != nil || in.EndDate != nil) {
		if spec.At > 0 && spec.At <= 253402300799999 {
			presentSingleDay(spec, loc)
		} else if in.Rule == nil || in.Clock == nil || in.StartDate == nil || in.EndDate == nil {
			return fmt.Errorf("原单次任务缺少有效执行时刻，请重新选择重复规则、起止日期和开始时间")
		}
	}
	today := now.In(loc).Format(time.DateOnly)
	if in.StartDate != nil {
		earliest := today
		if spec.StartDate != "" && spec.StartDate < earliest {
			earliest = spec.StartDate
		}
		if *in.StartDate < earliest {
			return fmt.Errorf("起始日期不能早于 %s", earliest)
		}
		spec.StartDate = *in.StartDate
	} else if creating {
		if in.Rule != nil && strings.HasPrefix(*in.Rule, "interval:") {
			return fmt.Errorf("固定间隔需要起始日期 startDate")
		}
		spec.StartDate = today
	}
	if in.EndDate != nil {
		spec.EndDate, spec.ExpiresAt = *in.EndDate, 0
	}
	if in.EndClock != nil {
		spec.EndClock = *in.EndClock
	}
	if single {
		spec.EndClock, spec.ExpiresAt = "", 0
	}
	if in.Rule != nil {
		spec.Rule, spec.At = *in.Rule, 0
	}
	if in.Clock != nil {
		clock, err := time.Parse("15:04", *in.Clock)
		if err != nil || clock.Format("15:04") != *in.Clock {
			return fmt.Errorf("开始时间请填写 HH:mm")
		}
		if expr, ok := strings.CutPrefix(spec.Rule, "cron:"); ok {
			parts := strings.Fields(expr)
			if !editableCronClock.MatchString(strings.Join(parts, " ")) {
				return fmt.Errorf("自定义规则没有单独的开始时间，请修改表达式或改选页面规则")
			}
			parts[0], parts[1] = strconv.Itoa(clock.Minute()), strconv.Itoa(clock.Hour())
			spec.Rule = "cron:" + strings.Join(parts, " ")
		}
		spec.Clock = *in.Clock
	}
	return nil
}
func (a *App) chatSchedule(ctx context.Context, sid, mode, runID, tool string, in chatScheduleInput) (any, error) {
	if in.Steps != nil {
		if in.Prompt != nil || len(in.Steps) < 2 {
			return nil, fmt.Errorf("单步请用 prompt；多步请只用 steps 并至少填写两项")
		}
		lines := make([]string, len(in.Steps))
		for i, step := range in.Steps {
			step = strings.TrimSpace(step)
			if step == "" {
				return nil, fmt.Errorf("第 %d 步不能为空", i+1)
			}
			lines[i] = fmt.Sprintf("%d. %s", i+1, step)
		}
		body := strings.Join(lines, "\n")
		in.Prompt = &body
	}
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
	var info *store.SessionInfo
	var err error
	if tool != "CronDelete" {
		info, err = a.store.Get(sid)
		if err != nil || info == nil {
			return nil, denied()
		}
	}
	if runID != "" {
		if tool != "ScheduleWakeup" {
			return nil, denied()
		}
		var run schedule.Run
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
		zone := a.deviceScheduleZone()
		if zone == "" { // 与页面新建计划一致，设备未提供时区时才使用 UTC。
			zone = "UTC"
		}
		p = schedule.Plan{ID: uuid.NewString(), Enabled: true, Spec: schedule.Spec{Name: string(title), Prompt: prompt, Project: info.ProjectID, OriginSession: sid, RunMode: mode, Expert: info.ExpertID, Model: info.Model, Effort: "default", Notice: "all", Zone: zone, Clock: "00:00"}}
		p.NewChat = tool == "CronCreate" // 自动跟进依赖原聊天的上下文，不使用普通任务的默认值。
		p.FollowDeviceZone = in.Zone == nil
		if in.Color == nil {
			p.Color = schedule.RandomLabelColor()
		}
		if tool == "ScheduleWakeup" {
			if in.Delay < 60 || in.Delay > 3600 {
				return nil, fmt.Errorf("间隔必须为 60 到 3600 秒")
			}
			p.Rule = "adaptive"
			p.At = now.Add(time.Duration(in.Delay) * time.Second).UnixMilli()
		} else if in.Rule == nil {
			return nil, fmt.Errorf("请提供时间规则")
		}
		if in.Rule != nil && pageRule.MatchString(*in.Rule) && in.Clock == nil {
			return nil, fmt.Errorf("请提供任务时刻 clock")
		}
	} else {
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
				a.schedulesChanged(nil, true)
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
		if len([]rune(p.Name)) > 48 {
			return nil, fmt.Errorf("任务名称最多 48 个字符")
		}
	}
	if err := setChatTiming(&p.Spec, in, now); err != nil {
		return nil, err
	}
	if err := a.applyChatOptions(ctx, &p, in, info); err != nil {
		return nil, err
	}
	if p.Name == "" {
		line := strings.SplitN(p.Prompt, "\n", 2)[0]
		if line == "" && len(p.Attachments) > 0 {
			line = p.Attachments[0].Name
		}
		title := []rune(line)
		p.Name = string(title[:min(len(title), 48)])
	}
	if err := a.validateScheduleSave(p.ID, p.Revision, p.Spec, p.Enabled); err != nil {
		return nil, err
	}
	if err := db.SaveWithAttachments(p.ID, p.Revision, p.Spec, p.Enabled, now, schedule.WorkspaceAttachmentReader(info.Cwd)); err != nil {
		return nil, err
	}
	a.schedulesChanged(nil, false)
	p, err = db.Plan(p.ID)
	if err != nil {
		return nil, err
	}
	return jobReceipt(p), nil
}
