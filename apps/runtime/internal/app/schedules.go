// [INPUT]: 依赖设备计划库、会话管理器、账号身份和远程连接租约。
// [OUTPUT]: 注册计划查询、修订写入和手动运行；用已投递消息核对同轮终态，解除已结束运行的防重占用。
// [POS]: 工作台和聊天共用的设备调度边界。远程列表与历史通过只读数据通道返回。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func sameResources(saved *store.ResourcePreferences, raw string) bool {
	if raw == "" {
		return true
	}
	var changes []store.PreferenceChange
	if json.Unmarshal([]byte(raw), &changes) != nil || saved == nil {
		return false
	}
	var knowledge []string
	hasSelection := false
	other := changes[:0]
	for _, change := range changes {
		if change.Kind == "knowledge_selection" {
			ids, err := store.ValidateKnowledgeSelection(change.IDs)
			if err != nil {
				return false
			}
			knowledge, hasSelection = ids, true
		} else {
			other = append(other, change)
		}
	}
	if hasSelection && !sameScheduledKnowledge(saved, knowledge) {
		return false
	}
	if len(other) == 0 {
		return true
	}
	current, err := store.ValidateResourcePreferences(saved.Clone())
	if err != nil {
		return false
	}
	next, err := store.ApplyResourceChanges(current, other)
	return err == nil && reflect.DeepEqual(current, next)
}

func sameScheduledKnowledge(saved *store.ResourcePreferences, requested []string) bool {
	idSet := func(ids []string) map[string]bool {
		set := make(map[string]bool, len(ids))
		for _, id := range ids {
			set[id] = true
		}
		return set
	}
	want := idSet(requested)
	if len(saved.RequiredKnowledgeIDs) > 0 {
		if !maps.Equal(want, idSet(saved.UserKnowledgeIDs)) {
			return false
		}
		for _, id := range saved.RequiredKnowledgeIDs {
			want[id] = true
		}
	}
	return maps.Equal(want, idSet(saved.KnowledgeBaseIDs))
}

// 计划详情包括附件预览，计划创建可在连接关闭后启动会话。
func remoteScheduleController(auth *access.Context) bool {
	return auth.Allows(access.SessionRead) &&
		auth.Allows(access.SessionControl) && auth.Allows(access.FilesRead)
}

func (a *App) scheduleClient(c *jsonrpc.Conn) bool {
	if auth := access.FromContext(c.Context()); auth != nil {
		return remoteScheduleController(auth)
	}
	return a.clients.IsPage(c)
}

func (a *App) schedulesReady() bool {
	if a.scheduleDeviceReady != nil {
		select {
		case <-a.scheduleDeviceReady:
		default:
			return false
		}
		if _, err := a.requireFiles(); err != nil {
			return false
		}
	}
	return a.schedules != nil && a.identity != nil && a.identity.HasTokens() && a.logoutEpoch.Load()%2 == 0 && !a.isClosing()
}

func (a *App) deviceScheduleZone() string {
	if a.opts.ScheduleZone != nil {
		return a.opts.ScheduleZone()
	}
	return a.opts.Device.Timezone
}
func (a *App) openSchedules() {
	if a.identity == nil || a.opts.MachineID == "" {
		return
	}
	owner, _ := json.Marshal([]string{a.opts.ServerURL, a.opts.UserID, a.opts.MachineID})
	s, err := schedule.OpenWithDeviceZone(filepath.Join(a.opts.ProfileDir, "runtime"), string(owner), a.deviceScheduleZone)
	if err != nil {
		a.log("定时任务数据库不可用：" + err.Error())
		return
	}
	a.schedules = s
}

func (a *App) startScheduleDispatcher(interval time.Duration, slots chan struct{}) {
	a.scheduleWorkers = make(map[string]context.CancelFunc)
	ctx, cancel := context.WithCancel(context.Background())
	a.stopSchedules = cancel
	kick := make(chan chan error)
	a.dispatchSchedules = func() error {
		reply := make(chan error, 1)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case kick <- reply:
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-reply:
			return err
		}
	}
	go a.scheduleLoop(ctx, interval, slots, kick)
}
func (a *App) scheduleLoop(ctx context.Context, interval time.Duration, slots chan struct{}, kick <-chan chan error) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	freed := make(chan struct{}, 1)
	var workers sync.WaitGroup
	defer func() {
		workers.Wait()
		a.schedules.Close()
	}()
	var nextRecovery time.Time
	dispatch := func() error {
		if !a.schedulesReady() {
			return denied()
		}
		epoch := a.logoutEpoch.Load()
		if now := time.Now(); !now.Before(nextRecovery) {
			// 在登记到期任务之前恢复，不需要用户先打开历史页。
			a.reconcileScheduleTurns("")
			nextRecovery = now.Add(30 * time.Second)
		}
		if err := a.schedules.RegisterWithResults(time.Now(), a.reconcileScheduleTurns, func(r schedule.Run) { a.notifySchedule(r, epoch) }); err != nil {
			a.log("计划到期登记失败：" + err.Error())
			return err
		}
		for {
			epoch := a.logoutEpoch.Load()
			if epoch%2 != 0 || !a.schedulesReady() {
				return denied()
			}
			if !a.models.ExecutionReady() {
				break
			}
			slot := session.TryScheduledSlot(slots)
			if slot == nil {
				break
			}
			r, err := a.schedules.Claim(ctx, time.Now())
			if err != nil {
				slot.Close()
				if !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
					a.log("计划领取失败：" + err.Error())
					return err
				}
				break
			}
			workers.Add(1)
			worker, stop := context.WithCancel(ctx)
			a.mu.Lock()
			a.scheduleWorkers[r.ID] = stop
			a.mu.Unlock()
			go func() {
				defer workers.Done()
				defer func() {
					slot.Close()
					select {
					case freed <- struct{}{}:
					default:
					}
				}()
				defer func() { stop(); a.mu.Lock(); delete(a.scheduleWorkers, r.ID); a.mu.Unlock() }()
				status, detail := a.executeSchedule(worker, &r, epoch, slot)
				if detail == "session_busy" && r.Spec.OriginSession != "" && !r.Spec.NewChat && !r.Manual {
					if queued, e := a.schedules.RetryBusyChat(r.ID, time.Now()); e != nil {
						a.log("会话忙碌重排失败：" + e.Error())
					} else if queued {
						return
					}
				}
				if err := a.schedules.Finish(r.ID, status, detail); err != nil {
					a.log("计划结果写入失败：" + err.Error())
					return
				}
				r.Status, r.Detail = status, detail
				a.notifySchedule(r, epoch)
			}()
		}
		return ctx.Err()
	}
	var reply chan error
	for ctx.Err() == nil {
		err := dispatch()
		if reply != nil {
			reply <- err
			reply = nil
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-freed:
		case reply = <-kick:
		}
	}
}
func (a *App) notifySchedule(r schedule.Run, epoch uint64) {
	if !(r.Spec.Notice == "all" || r.Spec.Notice == "important" && r.Status != "completed") || !a.schedulesReady() || a.logoutEpoch.Load() != epoch {
		return
	}
	for _, c := range a.clients.All() {
		if a.scheduleClient(c) {
			notice := map[string]any{"id": r.ID, "plan": r.Plan, "name": r.Name, "status": r.Status}
			if detail := schedule.VerificationDetail(r.Status, r.Detail); detail != "" {
				notice["detail"] = detail
			}
			if r.Session != "" {
				notice["session"] = r.Session
			}
			if r.Status == "completed" {
				notice["body"] = r.NoticeText
			}
			c.Notify("_monkeyai/schedules/finished", notice)
		}
	}
}

func (a *App) executeSchedule(ctx context.Context, r *schedule.Run, epoch uint64, slot *session.ScheduledSlot) (string, string) {
	ready := func() bool { return ctx.Err() == nil && a.schedulesReady() && a.logoutEpoch.Load() == epoch }
	if !ready() {
		return "failed", "account_unavailable"
	}
	cwd := ""
	if r.Spec.Project != "" {
		projects, err := store.Projects(a.opts.ProfileDir)
		if err != nil {
			return "failed", "project_unavailable"
		}
		for _, p := range projects {
			if p.ID == r.Spec.Project && !p.Missing {
				cwd = p.Cwd
				break
			}
		}
		if cwd == "" {
			return "failed", "project_unavailable"
		}
	}
	// 手动试跑只改变本轮的投递目标，不改变计划的续聊设置或日历。
	fresh := r.Manual || r.Spec.NewChat
	sourceChat := r.Spec.OriginSession != "" && !fresh
	var config *session.Configuration
	var err error
	media := r.Spec.MediaModels
	expert, resources := r.Spec.Expert, r.Spec.Resources
	mode := session.ScheduledPermissionMode
	if r.Spec.OriginSession != "" {
		mode = r.Spec.RunMode
	}
	if r.Manual && r.Spec.OriginSession != "" && !r.Spec.NewChat {
		// 默认回原聊天的计划沿用该聊天当前的权限和资源，但不复制消息。
		source, e := a.store.Live(r.Spec.OriginSession)
		if e != nil || source == nil || source.Parent != nil || source.ArchivedAt != "" || source.PendingExpertSwitch != nil || source.ProjectID != r.Spec.Project {
			return "failed", "session_unavailable"
		}
		mode, cwd, expert, resources = source.Mode, source.Cwd, source.ExpertID, ""
		media = schedule.MediaModels{Image: source.MediaImageModelID, Video: source.MediaVideoModelID}
		config, err = a.sessions.ResolveScheduledSourceConfig(source)
	} else if !sourceChat {
		config, err = a.sessions.ResolveScheduledConfig(r.Spec.Model, r.Spec.Effort)
	}
	if !sourceChat && (err != nil || !a.availableScheduleMedia(media)) {
		return "failed", "model_unavailable"
	}
	compatible := func(info *store.SessionInfo) bool {
		if sourceChat {
			return info != nil && info.ID == r.Spec.OriginSession && info.Parent == nil && info.ArchivedAt == "" && info.PendingExpertSwitch == nil && info.ProjectID == r.Spec.Project
		}
		return info != nil && info.Mode == mode && info.PendingExpertSwitch == nil && info.ExpertID == expert && info.ArchivedAt == "" &&
			info.ProjectID == r.Spec.Project && (cwd == "" || cwd == info.Cwd) && info.Model == config.Model &&
			(media.Image == "" || media.Image == info.MediaImageModelID) && (media.Video == "" || media.Video == info.MediaVideoModelID) &&
			reflect.DeepEqual(info.Thinking, config.StoredThinking()) && sameResources(info.ResourcePreferences, resources)
	}
	sid := ""
	if sourceChat {
		sid = r.Spec.OriginSession
		info, e := a.store.Live(sid)
		if e != nil || !compatible(info) {
			return "failed", "session_unavailable"
		}
	} else if !fresh {
		sid, err = a.schedules.LastSession(r.Plan)
		if err != nil {
			return "failed", "session_unavailable"
		}
		if sid != "" {
			info, err := a.store.Get(sid)
			if err != nil {
				return "failed", "session_unavailable"
			}
			if !compatible(info) {
				sid = ""
			}
		}
	}
	bind := func(id string) error { return a.schedules.Bind(r.ID, id) }
	if sid == "" {
		value, err := a.sessions.NewScheduledSessionWithMode(ctx, cwd, r.Spec.Project, expert, resources, media.Image, media.Video, config, bind, mode)
		if err != nil {
			return "failed", "session_creation_failed"
		}
		sid, _ = value["sessionId"].(string)
	} else if err := bind(sid); err != nil {
		return "failed", "session_unavailable"
	}
	if sid == "" || !ready() {
		return "failed", "account_unavailable"
	}
	// 预留的 ID 还不能打开。到这里，新会话已创建成功，复用的会话也已绑定本轮。
	if sid != r.Spec.OriginSession {
		a.schedulesChanged(nil, true)
	}
	if r.Manual {
		for _, c := range a.clients.All() {
			if a.scheduleClient(c) {
				c.Notify("_monkeyai/schedules/sessionReady", map[string]string{"id": r.ID, "plan": r.Plan, "session": sid})
			}
		}
	}
	var files []session.AttachmentSource
	for _, ref := range r.Spec.Attachments {
		data, digest, err := a.schedules.AttachmentContent(r.Plan, ref)
		if err != nil {
			return "failed", "schedule_attachment_unavailable"
		}
		files = append(files, session.AttachmentSource{Name: ref.Name, Reader: bytes.NewReader(data), Size: int64(len(data)), SHA256: digest})
	}
	adaptiveRun := ""
	if r.Spec.Rule == "adaptive" {
		adaptiveRun = r.ID
	}
	result, err := a.sessions.ScheduledPromptForRun(ctx, sid, r.Spec.Prompt, files, slot, func(info *store.SessionInfo) bool {
		return ready() && compatible(info)
	}, func(id string) {
		if e := a.schedules.BindMessage(r.ID, sid, id); e != nil {
			a.log("无法保存运行消息定位：" + e.Error())
		}
	}, adaptiveRun)
	unconfirmed := func(detail string) (string, string) {
		// 复用的聊天可能只有旧消息；只有本轮回执才能作为通知入口。
		anchor, e := a.schedules.MessageAnchor(r.ID)
		if e != nil {
			a.log("无法读取运行消息定位：" + e.Error())
		} else if anchor != "" {
			r.Session = sid
			if status, reason := a.recordedScheduleOutcome(*r, anchor); status != "" {
				return status, reason
			}
		}
		return "unknown", detail
	}
	if err != nil {
		if errors.Is(err, session.ErrScheduledSessionBusy) {
			return "skipped", "session_busy"
		}
		if errors.Is(err, session.ErrScheduledNotSent) {
			return "failed", "input_not_sent"
		}
		var failure *session.ScheduledTurnFailure
		if errors.As(err, &failure) {
			r.Session = sid
			// 未识别的上游原文留在会话里，不把响应体或凭据复制到计划数据库。
			switch reason := store.EngineErrorReason(failure.Error()); reason {
			case "engine_cancelled", "engine_timeout", "engine_no_result", "engine_internal", "session_running", "session_missing", "context_overflow", "tool_name_rejected", "upstream_unauthorized", "upstream_rate_limited", "upstream_rejected", "upstream_unavailable":
				return "failed", reason
			default:
				return "failed", "engine_reported_failure"
			}
		}
		return unconfirmed("turn_unconfirmed")
	}
	if result == nil {
		return unconfirmed("missing_receipt")
	}
	switch result.TurnStatus {
	case "idle":
		r.Session, r.NoticeText = sid, result.SchedulePreview
		if status, detail := a.completedScheduleStatus(*r); status != "completed" {
			return status, detail
		}
		if result.StopReason != "end_turn" {
			return "completed", result.StopReason
		}
		return "completed", ""
	case "interrupted":
		r.Session = sid
		return "interrupted", ""
	default:
		return unconfirmed("turn_unconfirmed")
	}
}

func (a *App) completedScheduleStatus(r schedule.Run) (string, string) {
	if r.Spec.Rule == "adaptive" {
		p, err := a.schedules.Plan(r.Plan)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "unknown", "turn_unconfirmed"
		}
		if err == nil && p.Enabled && p.Next == 0 && p.At == r.Spec.At {
			return "failed", "adaptive_decision_missing"
		}
	}
	return "completed", ""
}

func (a *App) recordedScheduleOutcome(r schedule.Run, anchor string) (string, string) {
	status, err := a.store.TurnOutcome(r.Session, anchor)
	if err != nil {
		a.log("无法读取定时轮次状态：" + err.Error())
		return "", ""
	}
	switch status {
	case "idle":
		return a.completedScheduleStatus(r)
	case "interrupted":
		return "interrupted", ""
	case "error":
		return "failed", "engine_reported_failure"
	}
	return "", ""
}

func (a *App) reconcileScheduleTurns(planID string) {
	runs, err := a.schedules.UnconfirmedTurns(planID)
	if err != nil {
		a.log("读取待恢复的运行失败：" + err.Error())
		return
	}
	changed := false
	for _, r := range runs {
		status, detail := a.recordedScheduleOutcome(r, r.Anchor)
		if status == "" || status == "unknown" {
			continue
		}
		ok, err := a.schedules.ResolveTurn(r.ID, status, detail)
		if err != nil {
			a.log("恢复定时轮次失败：" + err.Error())
		}
		changed = changed || ok
	}
	if changed {
		a.schedulesChanged(nil, false)
	}
}

// 创建前会预留会话标识供崩溃恢复，只有可读取的会话才能作为前台入口。
func (a *App) projectScheduleRun(r *schedule.Run) error {
	if r.Detail == "session_creation_failed" {
		r.Session = ""
	}
	if r.Session == "" {
		if r.Status == "running" {
			r.NotStarted = true
		}
		return nil
	}
	unavailable := func(err error) {
		r.SessionStatus = ""
		r.SessionStatusUnavailable = true
		a.log("无法读取运行 " + r.ID + " 的会话状态：" + err.Error())
	}
	if r.ID != "" && (r.Status == "unknown" || r.Status == "reviewed" || r.Status == "running") {
		anchor, err := a.schedules.MessageAnchor(r.ID)
		if err != nil {
			return err
		}
		if anchor != "" {
			r.SessionStatus, err = a.store.TurnOutcome(r.Session, anchor)
			if err != nil {
				unavailable(err)
				return nil
			}
		} else if r.Status == "running" {
			r.NotStarted = true
		}
	}
	if r.Status != "running" {
		return nil
	}
	info, err := a.store.Get(r.Session)
	if err != nil {
		unavailable(err)
		return nil
	}
	if info == nil {
		r.Session = ""
	} else if r.NotStarted && info.Status == "created" {
		r.SessionStatus = "created"
	} else if r.SessionStatus == "running" && a.sessions.PendingKind(r.Session) != "" {
		r.Status = "waiting"
	}
	return nil
}

func (a *App) registerSchedules() {
	route := func(name string, f func(context.Context, params) (any, error)) {
		a.withParams("_monkeyai/schedules/"+name, func(ctx context.Context, c *jsonrpc.Conn, p params) (any, error) {
			if !a.scheduleClient(c) || !a.schedulesReady() {
				return nil, denied()
			}
			if n, ok := p["revision"].(float64); ok && (n < 0 || n > 1<<31 || n != float64(int(n))) {
				return nil, jsonrpc.InvalidParams("invalid_revision")
			}
			value, err := f(ctx, p)
			if errors.Is(err, schedule.Conflict) {
				return nil, jsonrpc.InvalidRequest("schedule_conflict")
			}
			if errors.Is(err, schedule.ReviewRequired) {
				return nil, jsonrpc.InvalidRequest(err.Error())
			}
			if err == nil && (name == "remove" || name == "removeRun" || name == "save" || name == "review") {
				a.schedulesChanged(c, name == "remove" || name == "removeRun")
			}
			if errors.Is(err, schedule.NoFutureRun) {
				return nil, jsonrpc.InvalidParams(schedule.NoFutureRun.Error())
			}
			return value, err
		})
	}
	read := func(name string, f func(params) (any, error)) {
		method := "_monkeyai/schedules/" + name
		route(name, func(_ context.Context, p params) (any, error) { return f(p) })
		a.sessionHTTPReader(method, func(ctx context.Context, raw json.RawMessage) (any, error) {
			if !remoteScheduleController(access.FromContext(ctx)) || !a.schedulesReady() {
				return nil, denied()
			}
			p, err := checkedParams(method, raw)
			if err != nil {
				return nil, err
			}
			return f(p)
		})
	}
	read("list", func(p params) (any, error) { return a.schedules.Plans() })
	route("takeRecoveredNotices", func(_ context.Context, _ params) (any, error) {
		items, more, err := a.schedules.TakeRecoveredNotices()
		return map[string]any{"items": items, "more": more}, err
	})
	read("attachmentPreviews", func(p params) (any, error) { return a.schedules.DetailImagePreviews(p["id"].(string)) })
	read("calendar", func(p params) (any, error) {
		start, end := p["start"].(float64), p["end"].(float64)
		if start < 0 || end > 253402300799999 || start != float64(int64(start)) || end != float64(int64(end)) || end <= start || end-start > 8*24*60*60*1000 {
			return nil, jsonrpc.InvalidParams("invalid_schedule_range")
		}
		return a.schedules.Calendar(int64(start), int64(end), time.Now())
	})
	route("review", func(_ context.Context, p params) (any, error) {
		return map[string]any{}, a.schedules.Review(p["id"].(string))
	})
	route("removeRun", func(_ context.Context, p params) (any, error) {
		return map[string]any{}, a.schedules.RemoveRun(p["id"].(string), p["run"].(string))
	})
	read("preview", func(p params) (any, error) {
		s := schedule.Spec{Name: "-", Prompt: "-", Rule: p["rule"].(string), Clock: p["clock"].(string), Zone: p["zone"].(string), Effort: "default", Notice: "none"}
		s.StartDate, _ = p["startDate"].(string)
		s.EndClock, _ = p["endClock"].(string)
		s.EndDate, _ = p["endDate"].(string)
		if !s.Valid() {
			return nil, jsonrpc.InvalidParams("invalid_schedule")
		}
		return s.NextMillis(time.Now()), nil
	})
	read("runs", func(p params) (any, error) {
		id, _ := p["id"].(string)
		historyOnly, _ := p["historyOnly"].(bool)
		runs, err := a.schedules.RecentRuns(id, historyOnly)
		if err != nil {
			return nil, err
		}
		if exact, _ := p["run"].(string); id != "" && exact != "" && !slices.ContainsFunc(runs, func(r schedule.Run) bool { return r.ID == exact }) {
			r, e := a.schedules.RunByID(id, exact)
			if e == nil {
				if !historyOnly || !r.NotStarted {
					runs = append(runs, r)
				}
			} else if !errors.Is(e, sql.ErrNoRows) {
				return nil, e
			}
		}
		for i, r := range runs {
			if r.ID == p["run"] && r.Plan == id {
				anchor, e := a.schedules.MessageAnchor(r.ID)
				if e != nil {
					return nil, e
				}
				runs[i].Anchor = anchor
			}
			if err := a.projectScheduleRun(&runs[i]); err != nil {
				return nil, err
			}
		}
		return runs, nil
	})
	route("save", func(ctx context.Context, p params) (any, error) {
		raw, err := json.Marshal(p["spec"])
		if err != nil {
			return nil, err
		}
		var spec schedule.Spec
		if err = json.Unmarshal(raw, &spec); err != nil {
			return nil, jsonrpc.InvalidParams("invalid_schedule")
		}
		id, rev, enabled := p["id"].(string), int(p["revision"].(float64)), p["enabled"].(bool)
		if rev == 0 && (spec.OriginSession != "" || spec.RunMode != "") {
			return nil, jsonrpc.InvalidParams("invalid_schedule_origin")
		}
		if rev > 0 && spec.OriginSession != "" && !spec.NewChat {
			prev, e := a.schedules.Plan(id)
			if e != nil {
				return nil, e
			}
			if prev.OriginSession != spec.OriginSession || prev.Revision != rev {
				return nil, schedule.Conflict
			}
			if prev.NewChat || spec.Project != prev.Project {
				info, e := a.store.Live(prev.OriginSession)
				if e != nil || info == nil {
					return nil, jsonrpc.InvalidParams("session_unavailable")
				}
				spec.Project = info.ProjectID
			}
		}
		if err := a.validateScheduleSave(id, rev, spec, enabled); err != nil {
			return nil, err
		}
		var source *schedule.CopySource
		if value, ok := p["copyFrom"]; ok {
			raw, err := json.Marshal(value)
			source = &schedule.CopySource{}
			if err != nil || json.Unmarshal(raw, source) != nil || source.ID == "" || source.Revision < 1 || rev != 0 {
				return nil, jsonrpc.InvalidParams("invalid_copy_source")
			}
		}
		var reader schedule.AttachmentReader
		if access.FromContext(ctx) != nil {
			reader = schedule.SampleAttachmentReader
		}
		if source != nil {
			err = a.schedules.CopyWithAttachments(id, *source, spec, enabled, time.Now(), reader)
		} else {
			err = a.schedules.SaveWithAttachments(id, rev, spec, enabled, time.Now(), reader)
		}
		if errors.Is(err, schedule.ErrAttachment) || errors.Is(err, schedule.ErrAttachmentLimit) {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		return map[string]any{}, err
	})
	route("remove", func(_ context.Context, p params) (any, error) {
		return map[string]any{}, a.schedules.Remove(p["id"].(string), int(p["revision"].(float64)))
	})
	route("run", func(_ context.Context, p params) (any, error) {
		plan, key := p["id"].(string), p["requestId"].(string)
		if err := a.schedules.Manual(plan, key, time.Now()); err != nil {
			return nil, err
		}
		if err := a.dispatchSchedules(); err != nil {
			return nil, err
		}
		r, err := a.schedules.RunReceipt(plan, key)
		if err != nil {
			return nil, err
		}
		if err := a.projectScheduleRun(&r); err != nil {
			return nil, err
		}
		return r, nil
	})
}

func (a *App) validateScheduleSave(id string, rev int, spec schedule.Spec, enabled bool) error {
	if !spec.Valid() {
		return jsonrpc.InvalidParams("invalid_schedule")
	}
	if reason := a.scheduleModelError(spec); reason != "" {
		if enabled || rev == 0 {
			return jsonrpc.InvalidParams(reason)
		}
		// 模型下线后仍可暂停原计划，但不能借暂停写入不兼容的新配置。
		prev, err := a.schedules.Plan(id)
		if errors.Is(err, sql.ErrNoRows) {
			return schedule.Conflict
		}
		if err != nil {
			return err
		}
		if prev.Revision != rev {
			return schedule.Conflict
		}
		if !prev.Enabled || !reflect.DeepEqual(prev.Spec, spec) {
			return jsonrpc.InvalidParams(reason)
		}
	}
	return nil
}

func (a *App) availableScheduleMedia(media schedule.MediaModels) bool {
	return (media.Image == "" || a.models.ResolveMediaID("image", media.Image) == media.Image) &&
		(media.Video == "" || a.models.ResolveMediaID("video", media.Video) == media.Video)
}

func (a *App) scheduleModelError(spec schedule.Spec) string {
	if !a.availableScheduleMedia(spec.MediaModels) {
		return "model_unavailable"
	}
	if spec.Model == "" && spec.Effort == "default" {
		return ""
	}
	id := spec.Model
	if id == "" {
		id = a.models.DefaultID()
	}
	if !a.models.HasChatModel(id) {
		return "model_unavailable"
	}
	return ""
}
