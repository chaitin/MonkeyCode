// [INPUT]: 依赖旧检查点、完整回放及其文件目标、原始日志的提交边界和定时任务名称投影。
// [OUTPUT]: 校验可恢复的旧会话，备份原元数据并持久发布当前检查点。
// [POS]: 原始事件重建遇到已提交区间内的坏行时使用。后续事件仍走正常增量重放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

func (p *loadPlan) canRecoverCheckpoint(files loadFiles) bool {
	m := p.saved
	// 本次迁移可从已提交的工具结果补齐版本 12 的定时任务短标题。
	// 更早版本的迁移可能需要从原始事件补全消息字段。
	if p.valid || p.rebased || SchemaVersion != 13 || ReplayVersion != 11 || m.SchemaVersion == nil ||
		(*m.SchemaVersion != 10 && *m.SchemaVersion != 11) || m.ReplayVersion == nil || *m.ReplayVersion != ReplayVersion ||
		m.ReplayGeneration == nil || uuid.Validate(*m.ReplayGeneration) != nil {
		return false
	}
	for _, f := range files {
		if f == nil || !f.Mode().IsRegular() {
			return false
		}
	}
	switch m.Status {
	case "idle", "interrupted", "error":
	default:
		return false
	}
	return m.LastEventSeq != nil && m.ReplayAppliedSeq != nil && *m.ReplayAppliedSeq > 0 && *m.LastEventSeq == *m.ReplayAppliedSeq &&
		m.EventsOffset != nil && *m.EventsOffset > 0 && *m.EventsOffset <= p.eventSize &&
		m.MessageCount != nil && *m.MessageCount > 0 && m.ReplayBytes != nil && *m.ReplayBytes > 0 && *m.ReplayBytes <= files[2].Size()
}

func (p *loadPlan) verifiedReplaySubjects(rebuiltPath string, extra int64) (map[string]string, error) {
	rebuilt, err := os.Open(rebuiltPath)
	if err != nil {
		return nil, err
	}
	defer rebuilt.Close()
	subjects, last, err := p.readCommittedReplay(json.NewDecoder(rebuilt))
	if err != nil {
		return nil, err
	}
	if err := p.checkReplayBoundary(last); err != nil {
		return nil, err
	}
	return subjects, p.checkRecoveryTail(extra)
}

func (p *loadPlan) recoverCheckpoint(files loadFiles, rebuiltPath string, bad invalidRecord) error {
	m := p.saved
	path := filepath.Join(p.path, "meta.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	var engine, engineID string
	if json.Unmarshal(fields["engine"], &engine) != nil || engine != "ohmyagent" ||
		json.Unmarshal(fields["engine_session_id"], &engineID) != nil || engineID != p.id {
		bad.message += ": checkpoint engine identity differs"
		return bad
	}
	subjects, err := p.verifiedReplaySubjects(rebuiltPath, files[2].Size()-*m.ReplayBytes)
	if err != nil {
		// 文件读写失败可以重试。证据不符才缓存到最初的坏事件。
		var pathErr *os.PathError
		if errors.As(err, &pathErr) {
			return err
		}
		bad.message += ": " + err.Error()
		return bad
	}
	current, ok := sessionFiles(p.path)
	if !ok || !files.same(current) {
		return errors.New("session files changed during checkpoint recovery")
	}
	// 只迁移两个字段。保留未识别的元数据和回放代号，已有分页游标继续指向同一份回放。
	fields["schema_version"], _ = json.Marshal(SchemaVersion)
	delete(fields, "taskSubjects")
	if len(subjects) != 0 {
		fields["taskSubjects"], err = marshal(subjects)
		if err != nil {
			return err
		}
	}
	updated, err := marshalIndent(fields)
	if err != nil {
		return err
	}
	if err := backupCheckpoint(p.path, raw); err != nil {
		return err
	}
	if err := WriteDurable(path, append(updated, '\n')); err != nil {
		return err
	}
	*m.SchemaVersion = SchemaVersion
	m.TaskSubjects = subjects
	p.valid = true
	return nil
}

// 核对所有尾部事件。如果旧回放还多写了一段，必须能从尾部原始事件逐字节重现，再交给正常重放。
func (p *loadPlan) checkRecoveryTail(extra int64) error {
	m := p.saved
	var visit func(Line, *Event) error
	if extra > 0 {
		file, err := os.Open(p.replay)
		if err != nil {
			return err
		}
		defer file.Close()
		tail := io.NewSectionReader(file, *m.ReplayBytes, extra)
		proj := projection{info: m.SessionInfo.Clone(), goalID: m.ProjectedGoalID}
		visit = func(_ Line, event *Event) error {
			if extra == 0 {
				return nil
			}
			for _, record := range projectEvent(&proj, event) {
				line, err := encodeLine(record)
				if err != nil {
					return err
				}
				n := min(int64(len(line)), extra)
				got := make([]byte, n)
				if _, err := io.ReadFull(tail, got); err != nil {
					return err
				}
				if !bytes.Equal(got, line[:n]) {
					return errors.New("uncommitted replay differs from the event tail")
				}
				extra -= n
			}
			return nil
		}
	}
	end, err := readEvents(p.eventPath, *m.EventsOffset, *m.ReplayAppliedSeq, visit)
	if err != nil {
		return err
	}
	if end != p.eventSize || extra != 0 {
		return errors.New("unverified history after checkpoint")
	}
	return nil
}

func backupCheckpoint(dir string, raw []byte) error {
	// 同一份旧检查点重试只留一份备份，新的故障仍能保存当时的原文。
	path := filepath.Join(dir, fmt.Sprintf("meta.before-recovery-%x.json", sha256.Sum256(raw)))
	previous, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return WriteDurable(path, raw)
	}
	if err == nil && !bytes.Equal(previous, raw) {
		return errors.New("checkpoint backup differs from the original")
	}
	return err
}

func (p *loadPlan) readCommittedReplay(prefix *json.Decoder) (map[string]string, *ReplayRecord, error) {
	m := p.saved
	subjects := maps.Clone(m.TaskSubjects)
	if subjects == nil {
		subjects = make(map[string]string)
	}
	// v10 已按工具结果到达顺序保存手动任务名称。回放的卡片顺序是调用顺序。
	maps.DeleteFunc(subjects, func(id, _ string) bool { return strings.HasPrefix(id, "cron:") })
	seen := make(map[string]bool)
	turnTitles := make(map[string]string)
	var last *ReplayRecord
	_, err := readLinesUntil(p.replay, 0, *m.ReplayBytes, func(line Line) error {
		r, err := decodeReplay(line)
		if err != nil {
			return err
		}
		// 坏行前已完成的消息有独立来源，逐条与本次原始事件重建的结果比对。
		if prefix != nil {
			var generated ReplayRecord
			err := prefix.Decode(&generated)
			switch {
			case errors.Is(err, io.EOF):
				prefix = nil
			case err != nil:
				return err
			default:
				if !sameRebuiltRecord(r, &generated, m.Cwd) {
					return fmt.Errorf("committed replay differs from rebuilt history at %d", line.Start)
				}
			}
		}
		msg := r.Message
		if r.FromSeq <= 0 || r.ToSeq < r.FromSeq || r.ToSeq > *m.ReplayAppliedSeq ||
			msg.ID == "" || seen[msg.ID] || int64(len(seen)) >= *m.MessageCount ||
			(msg.Role != "user" && msg.Role != "assistant") || msg.Parts == nil || msg.DeferredSteps != 0 || r.ToolCalls == nil {
			return fmt.Errorf("invalid committed replay message at %d", line.Start)
		}
		if last != nil && (r.FromSeq != last.FromSeq || r.ToSeq != last.ToSeq) {
			if r.FromSeq <= last.ToSeq {
				return fmt.Errorf("overlapping replay turns at %d", line.Start)
			}
			clear(turnTitles)
		}
		seen[msg.ID] = true
		for _, part := range msg.Parts {
			if part.Type == "" || ((part.Type == "text" || part.Type == "thought") && part.Text == nil) {
				return fmt.Errorf("invalid committed replay part at %d", line.Start)
			}
			if part.Type != "tool_call" {
				continue
			}
			tool := r.ToolCalls[part.ToolCallID]
			if tool == nil || part.ToolCallID == "" || tool.ID != part.ToolCallID || tool.DeferredDetail {
				return fmt.Errorf("invalid replay tool reference at %d", line.Start)
			}
			delete(r.ToolCalls, tool.ID)
			// 旧回放没有 v13 的轮末搜索来源，不能原样发布为新版记录。
			if len(SearchSourcePreview(tool)) != 0 {
				return errors.New("legacy replay requires search source migration")
			}
			switch tool.Name {
			case "CronCreate", "CronList", "ScheduleWakeup":
				var result SessionInfo
				projectTaskSubjects(&result, tool)
				for id, title := range result.TaskSubjects {
					// 一轮内并发返回的不同名称无法从卡片顺序确定先后。
					if previous, ok := turnTitles[id]; ok && previous != title {
						return errors.New("ambiguous scheduled task title in replay")
					}
					turnTitles[id], subjects[id] = title, title
				}
			}
		}
		if len(r.ToolCalls) != 0 {
			return fmt.Errorf("unreferenced replay tool at %d", line.Start)
		}
		last = r
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if last == nil || int64(len(seen)) != *m.MessageCount {
		return nil, nil, errors.New("committed replay message count differs from checkpoint")
	}
	if prefix != nil {
		var extra ReplayRecord
		if err := prefix.Decode(&extra); !errors.Is(err, io.EOF) {
			return nil, nil, errors.New("committed replay ends before rebuilt history")
		}
	}
	return subjects, last, nil
}

var windowsReplayVolume = regexp.MustCompile(`^(?:[A-Za-z]:/|//[^/]+/[^/]+(?:/|$))`)

func windowsReplayPath(name, projectedCwd string) string {
	slashed := strings.ReplaceAll(name, `\`, "/")
	// Unix 重新投影时会把 Windows 绝对路径当成相对路径，额外拼上一层工作目录。
	if projectedCwd != "" {
		if nested, ok := strings.CutPrefix(slashed, strings.TrimRight(projectedCwd, "/")+"/"); ok && windowsReplayVolume.MatchString(nested) {
			slashed = nested
		}
	}
	volume := windowsReplayVolume.FindString(slashed)
	if volume == "" {
		return name
	}
	return strings.TrimSuffix(volume, "/") + path.Clean("/"+slashed[len(volume):])
}

func sameRebuiltRecord(record, generated *ReplayRecord, cwd string) bool {
	// 旧版回放不含轮次状态；不能因此拒绝原本可验证的检查点。
	if record.TurnStatus == "" {
		generated.TurnStatus = ""
	}
	if !filepath.IsAbs(cwd) {
		root := strings.ReplaceAll(cwd, `\`, "/")
		if windowsReplayVolume.MatchString(root) {
			for i, f := range record.Message.Files {
				record.Message.Files[i].Path = windowsReplayPath(f.Path, "")
			}
			for i, f := range generated.Message.Files {
				generated.Message.Files[i].Path = windowsReplayPath(f.Path, root)
			}
			for i, part := range generated.Message.Parts {
				if part.Type == "file" && strings.HasPrefix(part.URI, "file://") {
					generated.Message.Parts[i].URI = strings.ReplaceAll(part.URI, "%5C", "/")
				}
			}
		} else if path.IsAbs(cwd) {
			for i, f := range generated.Message.Files {
				generated.Message.Files[i].Path = filepath.ToSlash(f.Path)
			}
		}
	}
	for id, tool := range record.ToolCalls {
		other := generated.ToolCalls[id]
		if other == nil {
			return false
		}
		if !bytes.Equal(tool.Input, other.Input) {
			// JSON 对象的键顺序依赖写入方。保留数字精度，按输入值核对。
			var a, b any
			left, right := json.NewDecoder(bytes.NewReader(tool.Input)), json.NewDecoder(bytes.NewReader(other.Input))
			left.UseNumber()
			right.UseNumber()
			if left.Decode(&a) != nil || right.Decode(&b) != nil || !reflect.DeepEqual(a, b) {
				return false
			}
			other.Input = tool.Input
		}
	}
	return reflect.DeepEqual(record, generated)
}

// 回放最后一轮必须能与原始日志对上。随后仅释放引擎的请求和回执不生成消息。
func (p *loadPlan) checkReplayBoundary(last *ReplayRecord) error {
	expected := *p.saved.ReplayAppliedSeq
	matched := false
	err := readLinesReverse(p.eventPath, *p.saved.EventsOffset, reverseOptions{}, func(line Line) error {
		event, err := decodeEvent(line.Raw)
		if err != nil || event.Seq != expected {
			return errors.New("event sequence differs from committed replay boundary")
		}
		method, valid := event.validatedMethod()
		if !valid {
			return errors.New("invalid event at committed replay boundary")
		}
		expected--
		if event.Seq > last.ToSeq && method == "session/destroy" {
			return nil
		}
		if event.Seq != last.ToSeq || str(event.parsed().Params["session_id"]) != p.id {
			return errors.New("committed replay does not match the session event")
		}
		if msg := last.Message; method == "turn/stopped" && msg.Role == "assistant" && msg.EndedAt != nil &&
			*msg.EndedAt != max(msg.StartedAt, parseMillis(event.At)) {
			return errors.New("committed replay end time differs from the session event")
		}
		matched = true
		return errStop
	})
	if err == nil && !matched {
		return errors.New("missing event at committed replay boundary")
	}
	return err
}
