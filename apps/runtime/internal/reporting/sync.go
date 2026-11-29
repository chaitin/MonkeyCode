/**
 * [INPUT]: 依赖控制面 OAuth 客户端、会话快照、已生成报告与封存时间。
 * [OUTPUT]: 提供设置轮询、设备登记和会话上传。独立设备等待证明时继续上传会话。设备证明成功后提前重试对应的 HTTP 403，明确归属冲突停止。
 * [POS]: 后台传输层；不等待报告构建，按请求职责保留确认、错误和退避。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

type batch struct {
	Version   int               `json:"facts_version"`
	Snapshots []Snapshot        `json:"snapshots"`
	Turns     []json.RawMessage `json:"turns"`
}
type ack struct {
	StateSeq *int64 `json:"state_seq"`
	Turn     *int64 `json:"acked_turn"`
}

type uploadKind uint8

const (
	uploadMetadata uploadKind = iota
	uploadTurns
)

type uploadKey struct {
	id   string
	kind uploadKind
}

type uploadAttempt struct {
	count            int
	identityRequired bool
}

// blockingHold 只接受明确的宿主或归属冲突；其他 403 由后台自动重试。
func blockingHold(code string) bool {
	return code == "not_host" || code == "session_owned_by_other"
}

// shelvedLocally 是本机报告文件缺损或体积超限，重试不会自行恢复，只在 runtime 重启后再试。
var shelvedLocally = map[string]bool{"reporting_missing_report": true, "reporting_invalid_report": true, "reporting_missing_snapshot": true, "reporting_payload_too_large": true}

// workDue 在 mu 内检查两类请求；首次登记前不发送轮次，报告故障不阻止 PUT。
func (s *Service) workDue(id string, now time.Time) (metadata, turns bool) {
	st := s.states[id]
	if !s.enabled || s.paused || s.ctx.Err() != nil || now.Before(s.globalRetry) || st == nil || st.Purged || st.Excluded || st.Candidate || st.PolicyPending != nil || blockingHold(st.Held) {
		return false, false
	}
	if st.Session.ParentSessionID != "" {
		parent := s.states[st.Session.ParentSessionID]
		if parent == nil || parent.AckedState == 0 || parent.Purged || parent.Excluded || parent.Held != "" {
			return false, false
		}
	}
	metadata = st.AckedState < st.Session.StateSeq && !now.Before(s.retry[uploadKey{id, uploadMetadata}])
	// held 与 turn_held 只是诊断标记，不阻止调度：被拒的快照和报告按最大退避重试，服务端放开或本机修复后自动补传。
	turns = st.AckedState > 0 && st.BuiltThrough > st.AckedTurn && !now.Before(s.retry[uploadKey{id, uploadTurns}])
	return metadata, turns
}

func (s *Service) retryAfterDeviceBound() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, attempt := range s.attempts {
		if attempt.identityRequired {
			s.settle(key.id, key.kind)
		}
	}
}

func (s *Service) run() {
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	nextUpload := time.Time{}
	cursor := ""
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-timer.C:
		case <-s.wake:
		case <-s.deviceBound:
			s.retryAfterDeviceBound()
		}
		now := time.Now()
		s.mu.Lock()
		policyDue := !now.Before(s.nextPolicy)
		deviceDue := !now.Before(s.nextDevice)
		s.mu.Unlock()
		if policyDue {
			s.refreshPolicy(s.ctx)
		}
		if deviceDue {
			s.registerDevice(s.ctx)
		}
		s.mu.Lock()
		enabled := s.enabled && !s.paused && !now.Before(nextUpload) && !now.Before(s.globalRetry)
		ids := s.sessionIDs()
		s.mu.Unlock()
		if !enabled {
			continue
		}
		// 轮转会话，避免旧积压持续占用新会话的上传机会。
		ordered := append([]string{}, ids...)
		for i, id := range ids {
			if id > cursor {
				ordered = append(append([]string{}, ids[i:]...), ids[:i]...)
				break
			}
		}
		id := s.pick(ordered, now)
		if id == "" {
			continue
		}
		s.syncSession(s.ctx, id)
		cursor = id
		nextUpload = time.Now().Add(uploadInterval)
	}
}

// pick 先选有正常工作的会话；被拒后等待重试的会话排在最后，不挤占健康会话的上传机会。
func (s *Service) pick(ordered []string, now time.Time) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	deferred := ""
	for _, id := range ordered {
		metadata, turns := s.workDue(id, now)
		if !metadata && !turns {
			continue
		}
		st := s.states[id]
		if st.Held != "" || (!metadata && st.TurnHeld != "") {
			if deferred == "" {
				deferred = id
			}
			continue
		}
		return id
	}
	return deferred
}
func readyTurn(st *diskState) int64 {
	if st.Pending != nil {
		return st.Pending.Turn.Index - 1
	}
	return st.NextTurn - 1
}
func (s *Service) refreshPolicy(ctx context.Context) {
	ctx, release, err := s.networkContext(ctx)
	if err != nil {
		return
	}
	defer release()
	s.mu.Lock()
	etag := s.etag
	s.nextPolicy = time.Now().Add(5 * time.Second)
	s.mu.Unlock()
	headers := http.Header{}
	if etag != "" {
		headers.Set("If-None-Match", etag)
	}
	response, err := s.opts.API.Fetch(ctx, "/api/v1/settings", controlplane.RequestOptions{Headers: headers, Timeout: 5 * time.Second})
	if err != nil {
		if controlplane.IsStatus(err, http.StatusNotFound) || controlplane.IsStatus(err, http.StatusMethodNotAllowed) {
			s.applyPolicy(false, "")
			return
		}
		s.mu.Lock()
		if !s.paused && s.ctx.Err() == nil {
			s.errorCode = "settings_unavailable"
		}
		s.mu.Unlock()
		return
	}
	defer response.Body.Close()
	if response.StatusCode == 304 {
		s.mu.Lock()
		known, enabled := s.known, s.enabled
		s.mu.Unlock()
		if known && etag != "" {
			s.applyPolicy(enabled, etag)
		}
		return
	}
	var document struct {
		Settings map[string]json.RawMessage `json:"settings"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&document) != nil || document.Settings == nil {
		return
	}
	enabled := false
	if data, ok := document.Settings["session_reporting"]; ok {
		var policy struct {
			Enabled *bool  `json:"enabled"`
			Level   string `json:"level"`
		}
		if json.Unmarshal(data, &policy) != nil || policy.Enabled == nil {
			return
		}
		enabled = *policy.Enabled
	}
	s.applyPolicy(enabled, response.Header.Get("ETag"))
}
func (s *Service) registerDevice(ctx context.Context) {
	if ready := s.opts.DeviceReady; ready != nil {
		select {
		case <-ready:
		default:
			return
		}
	}
	ctx, release, err := s.networkContext(ctx)
	if err != nil {
		s.log("device register skipped: machine_id=" + s.opts.Device.MachineID + " error=" + err.Error())
		return
	}
	defer release()
	device := s.opts.Device
	device.EngineVersion = s.client().EngineVersion
	s.mu.Lock()
	s.nextDevice = time.Now().Add(5 * time.Minute)
	s.mu.Unlock()
	// 登记结果只有 HTTP 状态码，凭它分不清「没发出去」「被拒」「用了别的 machine_id」；
	// 所以每次都把 machine_id 与完整请求体记下来，服务端说字段为空时能直接对上客户端发了什么。
	// 这里只有设备信息，不含凭据、会话正文或路径。
	body := ""
	if encoded, marshalErr := json.Marshal(device); marshalErr == nil {
		body = string(encoded)
	} else {
		body = "(encode failed: " + marshalErr.Error() + ")"
	}
	s.log("device register: machine_id=" + device.MachineID + " body=" + body)
	err = s.opts.API.Request(ctx, "/api/v1/endpoints/"+device.MachineID, http.MethodPut, device, nil)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.lastDeviceEngine = device.EngineVersion
		s.nextDevice = time.Now().Add(deviceInterval)
		if s.client().EngineVersion != device.EngineVersion {
			s.nextDevice = time.Time{}
		}
		s.log("device register ok: machine_id=" + device.MachineID + " next=" + nextLabel(s.nextDevice))
		return
	}
	status := 0
	var failure *controlplane.Error
	if errors.As(err, &failure) {
		status = failure.Status
		if failure.Status == 404 {
			s.nextDevice = time.Now().Add(deviceInterval)
		}
		if failure.RetryAfter > 0 {
			s.nextDevice = time.Now().Add(failure.RetryAfter)
		}
	}
	s.log(fmt.Sprintf("device register failed: machine_id=%s status=%d error=%v next=%s", device.MachineID, status, err, nextLabel(s.nextDevice)))
}

// nextLabel 把下次尝试的时刻写成日志里能直接读的形式；零值表示下一轮循环立刻重试。
func nextLabel(at time.Time) string {
	if at.IsZero() {
		return "immediately"
	}
	return at.Format(time.RFC3339)
}
func (s *Service) send(ctx context.Context, path, method string, data []byte, compressed bool, out any) error {
	ctx, release, err := s.networkContext(ctx)
	if err != nil {
		return err
	}
	defer release()
	headers := http.Header{"X-MAI-Machine-ID": []string{s.opts.Device.MachineID}}
	if compressed {
		headers.Set("Content-Encoding", "gzip")
	}
	response, err := s.opts.API.Fetch(ctx, path, controlplane.RequestOptions{Method: method, Body: data, Headers: headers, Timeout: 10 * time.Second})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return errors.New("reporting_invalid_response")
	}
	if err = json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(out); err != nil {
		return errors.New("reporting_invalid_response")
	}
	return nil
}
func (s *Service) syncSession(ctx context.Context, id string) {
	s.mu.Lock()
	metadata, turns := s.workDue(id, time.Now())
	if !metadata && !turns {
		s.mu.Unlock()
		return
	}
	st := cloneState(s.states[id])
	s.mu.Unlock()
	path := "/api/v1/sessions/" + id
	if metadata {
		data, _ := json.Marshal(st.Session)
		var response ack
		if err := s.send(ctx, path, http.MethodPut, data, false, &response); err != nil {
			s.failed(id, uploadMetadata, err)
			return
		}
		if response.StateSeq == nil || *response.StateSeq != st.Session.StateSeq || response.Turn == nil {
			s.failed(id, uploadMetadata, errors.New("reporting_invalid_response"))
			return
		}
		s.mu.Lock()
		current := cloneState(s.states[id])
		current.AckedState = *response.StateSeq
		if err := s.accept(id, uploadMetadata, current, *response.Turn); err != nil {
			s.mu.Unlock()
			s.failed(id, uploadMetadata, err)
			return
		}
		s.mu.Unlock()
	}
	// PUT 期间构建和改名仍可推进；重新检查轮次游标、暂停状态与独立退避。
	s.mu.Lock()
	_, turns = s.workDue(id, time.Now())
	if turns {
		st = cloneState(s.states[id])
	}
	s.mu.Unlock()
	if !turns {
		return
	}
	payload := batch{Version: 1, Snapshots: []Snapshot{}, Turns: []json.RawMessage{}}
	snapshots := map[string]bool{}
	var encoded []byte
	var last int64
	for index := st.AckedTurn + 1; index <= st.BuiltThrough && len(payload.Turns) < maxTurnsPerBatch; index++ {
		data, err := os.ReadFile(s.reportPath(id, index))
		if err != nil {
			s.failed(id, uploadTurns, errors.New("reporting_missing_report"))
			return
		}
		var turn Turn
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&turn) != nil || decoder.Decode(new(any)) != io.EOF || turn.Index != index || !validSnapshotID(turn.SnapshotID) {
			s.failed(id, uploadTurns, errors.New("reporting_invalid_report"))
			return
		}
		candidate := batch{Version: 1, Turns: append(append([]json.RawMessage{}, payload.Turns...), data), Snapshots: append([]Snapshot{}, payload.Snapshots...)}
		if !snapshots[turn.SnapshotID] {
			var snapshot Snapshot
			if readJSON(s.snapshotPath(id, turn.SnapshotID), &snapshot) != nil {
				s.failed(id, uploadTurns, errors.New("reporting_missing_snapshot"))
				return
			}
			candidate.Snapshots = append(candidate.Snapshots, snapshot)
		}
		raw, _ := json.Marshal(candidate)
		compressed, err := gzipBytes(raw)
		if err != nil {
			s.failed(id, uploadTurns, err)
			return
		}
		if len(raw) > maxDecodedBytes || len(compressed) > maxCompressedBytes {
			if len(payload.Turns) == 0 {
				s.failed(id, uploadTurns, errors.New("reporting_payload_too_large"))
				return
			}
			break
		}
		if len(payload.Turns) > 0 && len(compressed) > targetCompressedBytes {
			break
		}
		payload = candidate
		encoded = compressed
		last = index
		snapshots[turn.SnapshotID] = true
	}
	if len(encoded) == 0 {
		return
	}
	for {
		var response ack
		err := s.send(ctx, fmt.Sprintf("%s/turns?after_turn=%d", path, st.AckedTurn), http.MethodPost, encoded, true, &response)
		var failure *controlplane.Error
		if errors.As(err, &failure) && failure.Status == 413 && len(payload.Turns) > 1 {
			payload.Turns = payload.Turns[:len(payload.Turns)/2]
			last = st.AckedTurn + int64(len(payload.Turns))
			keep := map[string]bool{}
			for _, raw := range payload.Turns {
				var turn Turn
				_ = json.Unmarshal(raw, &turn)
				keep[turn.SnapshotID] = true
			}
			filtered := []Snapshot{}
			for _, snapshot := range payload.Snapshots {
				if keep[snapshot.ID] {
					filtered = append(filtered, snapshot)
				}
			}
			payload.Snapshots = filtered
			raw, _ := json.Marshal(payload)
			encoded, _ = gzipBytes(raw)
			continue
		}
		if err != nil {
			s.failed(id, uploadTurns, err)
			return
		}
		if response.Turn == nil || *response.Turn != last {
			s.failed(id, uploadTurns, errors.New("reporting_invalid_response"))
			return
		}
		s.mu.Lock()
		current := cloneState(s.states[id])
		err = s.accept(id, uploadTurns, current, *response.Turn)
		s.mu.Unlock()
		if err != nil {
			s.failed(id, uploadTurns, err)
		}
		return
	}
}
func validSnapshotID(s string) bool {
	if len(s) != 71 || !strings.HasPrefix(s, "sha256:") {
		return false
	}
	for _, r := range s[7:] {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}
func gzipBytes(data []byte) ([]byte, error) {
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	if _, err := w.Write(data); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// accept 在锁内先持久化确认游标，再回收报告文件。
func (s *Service) accept(id string, kind uploadKind, st *diskState, turn int64) error {
	if turn < st.AckedTurn || turn > st.BuiltThrough {
		return errors.New("reporting_remote_cursor_ahead")
	}
	old := st.AckedTurn
	for index := old + 1; index <= turn; index++ {
		if info, err := os.Stat(s.reportPath(id, index)); err == nil {
			st.Bytes -= info.Size()
		}
	}
	if st.Bytes < 0 {
		st.Bytes = 0
	}
	st.AckedTurn = turn
	if turn == readyTurn(st) {
		st.OldestPending = ""
	} else if turn > old || st.OldestPending == "" {
		// 标题可以先于报告构建完成确认；未生成文件时从 sealed 恢复积压起点。
		// 若文件暂不可读，保留原起点，避免成功的元数据请求抹掉告警。
		var next Turn
		if readJSON(s.reportPath(id, turn+1), &next) == nil && next.StartedAt != "" {
			st.OldestPending = next.StartedAt
		} else {
			var sealed sealedTurn
			if readJSON(s.sealedPath(id, turn+1), &sealed) == nil && sealed.Pending != nil && sealed.Pending.Turn.StartedAt != "" {
				st.OldestPending = sealed.Pending.Turn.StartedAt
			}
		}
	}
	st.LastSuccess = stamp()
	if kind == uploadMetadata {
		st.Held = ""
	}
	// 轮次 POST 成功，或服务端确认游标已越过被拒的轮次，都说明该轮不再需要重试。
	if kind == uploadTurns || turn > old {
		st.TurnHeld = ""
	}
	if err := s.save(id, st); err != nil {
		return err
	}
	for index := old + 1; index <= turn; index++ {
		_ = os.Remove(s.reportPath(id, index))
	}
	s.settle(id, kind)
	if turn > old {
		s.settle(id, uploadTurns)
	}
	if len(s.retry) == 0 {
		s.errorCode = ""
	}
	s.gcSnapshots(id, st)
	return nil
}

// settle 清掉一类请求的退避记录。
func (s *Service) settle(id string, kind uploadKind) {
	delete(s.attempts, uploadKey{id, kind})
	delete(s.retry, uploadKey{id, kind})
}

// forget 清掉不会再调度的会话的全部退避记录，避免它永久占住全局错误码。
func (s *Service) forget(id string) {
	s.settle(id, uploadMetadata)
	s.settle(id, uploadTurns)
}
func (s *Service) gcSnapshots(id string, st *diskState) {
	if readyTurn(st) != st.AckedTurn {
		return
	}
	// 只有所有已封存轮次都确认后才回收；当前进行中轮次仍保留自己的快照。
	keep := map[string]bool{}
	if st.Pending != nil {
		keep[st.Pending.Turn.SnapshotID[7:]+".json"] = true
	}
	entries, _ := os.ReadDir(filepath.Join(s.folder(id), "snapshots"))
	for _, entry := range entries {
		if !entry.IsDir() && !keep[entry.Name()] {
			_ = os.Remove(filepath.Join(s.folder(id), "snapshots", entry.Name()))
		}
	}
}
func (s *Service) failed(id string, kind uploadKind, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.paused || s.ctx.Err() != nil || errors.Is(err, errReportingPaused) {
		return
	}
	previous := s.states[id]
	if previous == nil {
		return
	}
	st := cloneState(previous)
	key := uploadKey{id, kind}
	held := &st.Held
	if kind == uploadTurns {
		held = &st.TurnHeld
	}
	code := "unavailable"
	// 失败分三类：本次被拒的按最大退避重试；只能靠升级或人工修复的搁置到重启；其余指数退避，429 按 Retry-After。
	rejected, shelved := false, false
	var failure *controlplane.Error
	if errors.As(err, &failure) {
		if failure.Code != "" {
			code = failure.Code
		}
		switch {
		case failure.Status == 410:
			st.Purged = true
			st.Held = ""
			st.TurnHeld, st.BuildError = "", ""
			code = "session_purged"
		case failure.Code == "reporting_disabled":
			s.enabled = false
			s.nextPolicy = time.Time{}
			s.etag = ""
		case failure.Status == 401:
			code = "unauthorized"
			s.globalRetry = time.Now().Add(time.Minute)
		case blockingHold(code):
			st.Held = code
		case failure.Status == 403:
			// 403 不能证明归属冲突；保留原因和报告，按退避时间自动重试。
			if code == "unavailable" {
				code = "forbidden"
			}
			*held = code
			rejected = true
		case kind == uploadTurns && failure.Code == "cursor_mismatch" && failure.AckedTurn != nil:
			if *failure.AckedTurn >= st.AckedTurn && *failure.AckedTurn <= readyTurn(st) {
				if e := s.accept(id, uploadTurns, st, *failure.AckedTurn); e == nil {
					return
				}
			}
			st.TurnHeld = "cursor_mismatch"
			rejected = true
		case failure.Status == 404 && failure.Code == "session_not_registered":
			st.AckedState = 0
		case failure.Status == 429:
			// 限速不是拒绝，只影响退避，见下方。
		case failure.Status >= 400 && failure.Status < 500:
			*held = code
			if code == "unavailable" {
				*held = fmt.Sprintf("http_%d", failure.Status)
			}
			rejected = true
			// 版本不支持要升级客户端，单轮仍超限要改上限，重试到重启为止。
			shelved = failure.Status == 422 || (kind == uploadTurns && failure.Status == 413)
		}
	} else if strings.HasPrefix(err.Error(), "reporting_") {
		code = err.Error()
		*held = code
		rejected = true
		shelved = shelvedLocally[code]
	}
	attempt := s.attempts[key]
	attempt.count++
	attempt.identityRequired = failure != nil && failure.Status == http.StatusForbidden && code == "device_identity_required"
	s.attempts[key] = attempt
	jitter := time.Duration(rand.IntN(1000)) * time.Millisecond
	wait := retryInitial
	for i := 1; i < attempt.count && wait < retryMaximum; i++ {
		wait *= 2
	}
	if wait > retryMaximum {
		wait = retryMaximum
	}
	wait += jitter
	rateLimited := failure != nil && failure.Status == 429
	switch {
	case shelved:
		wait = retryShelved + jitter
	case rejected:
		// 被拒不是终态：固定按最大退避重试，重启后立即再试一次，不需要人工清理本机状态。
		wait = retryMaximum + jitter
	case rateLimited && failure.RetryAfter > 0:
		wait = failure.RetryAfter
	}
	if rateLimited {
		s.globalRetry = time.Now().Add(wait)
	}
	s.errorCode = code
	s.retry[key] = time.Now().Add(wait)
	if e := s.save(id, st); e != nil {
		s.errorCode = "local_write_failed"
		return
	}
	if st.Purged {
		s.purgeChildren(id)
	}
	if st.Purged || blockingHold(st.Held) {
		s.forget(id)
	}
}

// purgeChildren 对齐服务端的一层级联清除，避免子会话永远等待已清除的父会话。
func (s *Service) purgeChildren(parentID string) {
	for id, previous := range s.states {
		if previous.Session.ParentSessionID != parentID || previous.Purged {
			continue
		}
		st := cloneState(previous)
		st.Purged = true
		st.Held = ""
		st.TurnHeld, st.BuildError = "", ""
		if err := s.save(id, st); err != nil {
			s.errorCode = "local_write_failed"
		}
		s.forget(id)
	}
}
