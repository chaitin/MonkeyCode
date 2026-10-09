/**
 * [INPUT]: 依赖控制面 OAuth 客户端与不可变报告。
 * [OUTPUT]: 提供设置轮询、设备登记、批量上传与确认。
 * [POS]: 后台传输层；网络失败不删除未确认事实。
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
		for _, id := range ordered {
			s.mu.Lock()
			st := s.states[id]
			due := st != nil && !st.Purged && !st.Excluded && !st.Candidate && st.Held == "" && !now.Before(s.retry[id]) && (st.AckedState < st.Session.StateSeq || st.BuiltThrough > st.AckedTurn)
			if due && st.Session.ParentSessionID != "" {
				parent := s.states[st.Session.ParentSessionID]
				due = parent != nil && parent.AckedState > 0 && !parent.Purged
			}
			s.mu.Unlock()
			if !due {
				continue
			}
			s.syncSession(s.ctx, id)
			cursor = id
			nextUpload = time.Now().Add(uploadInterval)
			break
		}
	}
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
	ctx, release, err := s.networkContext(ctx)
	if err != nil {
		return
	}
	defer release()
	device := s.opts.Device
	device.EngineVersion = s.client().EngineVersion
	s.mu.Lock()
	s.nextDevice = time.Now().Add(5 * time.Minute)
	s.mu.Unlock()
	err = s.opts.API.Request(ctx, "/api/v1/endpoints/"+device.MachineID, http.MethodPut, device, nil)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.lastDeviceEngine = device.EngineVersion
		s.nextDevice = time.Now().Add(deviceInterval)
		if s.client().EngineVersion != device.EngineVersion {
			s.nextDevice = time.Time{}
		}
		return
	}
	var failure *controlplane.Error
	if errors.As(err, &failure) {
		if failure.Status == 404 {
			s.nextDevice = time.Now().Add(deviceInterval)
		}
		if failure.RetryAfter > 0 {
			s.nextDevice = time.Now().Add(failure.RetryAfter)
		}
	}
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
	if err := s.buildThrough(ctx, id); err != nil {
		s.failed(id, err)
		return
	}
	s.mu.Lock()
	currentState := s.states[id]
	if currentState == nil || currentState.Excluded || currentState.Purged {
		s.mu.Unlock()
		return
	}
	st := cloneState(currentState)
	s.mu.Unlock()
	path := "/api/v1/sessions/" + id
	if st.AckedState < st.Session.StateSeq {
		data, _ := json.Marshal(st.Session)
		var response ack
		if err := s.send(ctx, path, http.MethodPut, data, false, &response); err != nil {
			s.failed(id, err)
			return
		}
		if response.StateSeq == nil || *response.StateSeq != st.Session.StateSeq || response.Turn == nil {
			s.failed(id, errors.New("reporting_invalid_response"))
			return
		}
		s.mu.Lock()
		current := cloneState(s.states[id])
		current.AckedState = *response.StateSeq
		if err := s.accept(id, current, *response.Turn); err != nil {
			s.mu.Unlock()
			s.failed(id, err)
			return
		}
		st = cloneState(s.states[id])
		s.mu.Unlock()
	}
	if st.AckedTurn >= st.BuiltThrough {
		return
	}
	payload := batch{Version: 1, Snapshots: []Snapshot{}, Turns: []json.RawMessage{}}
	snapshots := map[string]bool{}
	var encoded []byte
	var last int64
	for index := st.AckedTurn + 1; index <= st.BuiltThrough && len(payload.Turns) < maxTurnsPerBatch; index++ {
		data, err := os.ReadFile(s.reportPath(id, index))
		if err != nil {
			s.failed(id, errors.New("reporting_missing_report"))
			return
		}
		var turn Turn
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&turn) != nil || decoder.Decode(new(any)) != io.EOF || turn.Index != index || !validSnapshotID(turn.SnapshotID) {
			s.failed(id, errors.New("reporting_invalid_report"))
			return
		}
		candidate := batch{Version: 1, Turns: append(append([]json.RawMessage{}, payload.Turns...), data), Snapshots: append([]Snapshot{}, payload.Snapshots...)}
		if !snapshots[turn.SnapshotID] {
			var snapshot Snapshot
			if readJSON(s.snapshotPath(id, turn.SnapshotID), &snapshot) != nil {
				s.failed(id, errors.New("reporting_missing_snapshot"))
				return
			}
			candidate.Snapshots = append(candidate.Snapshots, snapshot)
		}
		raw, _ := json.Marshal(candidate)
		compressed, err := gzipBytes(raw)
		if err != nil {
			s.failed(id, err)
			return
		}
		if len(raw) > maxDecodedBytes || len(compressed) > maxCompressedBytes {
			if len(payload.Turns) == 0 {
				s.failed(id, errors.New("reporting_payload_too_large"))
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
			s.failed(id, err)
			return
		}
		if response.Turn == nil || *response.Turn != last {
			s.failed(id, errors.New("reporting_invalid_response"))
			return
		}
		s.mu.Lock()
		current := cloneState(s.states[id])
		err = s.accept(id, current, *response.Turn)
		s.mu.Unlock()
		if err != nil {
			s.failed(id, err)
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
func (s *Service) accept(id string, st *diskState, turn int64) error {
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
	st.OldestPending = ""
	if turn < readyTurn(st) {
		var next Turn
		if readJSON(s.reportPath(id, turn+1), &next) == nil {
			st.OldestPending = next.StartedAt
		}
	}
	st.LastSuccess = stamp()
	st.Held = ""
	if err := s.save(id, st); err != nil {
		return err
	}
	for index := old + 1; index <= turn; index++ {
		_ = os.Remove(s.reportPath(id, index))
	}
	s.attempts[id] = 0
	delete(s.retry, id)
	s.errorCode = ""
	s.gcSnapshots(id, st)
	return nil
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
func (s *Service) failed(id string, err error) {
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
	code := "unavailable"
	wait := retryInitial
	s.attempts[id]++
	for i := 1; i < s.attempts[id] && wait < retryMaximum; i++ {
		wait *= 2
	}
	if wait > retryMaximum {
		wait = retryMaximum
	}
	wait += time.Duration(rand.IntN(1000)) * time.Millisecond
	var failure *controlplane.Error
	if errors.As(err, &failure) {
		if failure.Code != "" {
			code = failure.Code
		}
		switch {
		case failure.Status == 410:
			st.Purged = true
			st.Held = ""
			code = "session_purged"
		case failure.Code == "reporting_disabled":
			s.enabled = false
			s.nextPolicy = time.Time{}
			s.etag = ""
		case failure.Status == 401:
			code = "unauthorized"
			s.globalRetry = time.Now().Add(time.Minute)
		case failure.Code == "cursor_mismatch" && failure.AckedTurn != nil:
			if *failure.AckedTurn >= st.AckedTurn && *failure.AckedTurn <= readyTurn(st) {
				if e := s.accept(id, st, *failure.AckedTurn); e == nil {
					return
				}
			}
			st.Held = "cursor_mismatch"
		case failure.Status == 404 && failure.Code == "session_not_registered":
			st.AckedState = 0
		case failure.Status == 429:
			if failure.RetryAfter > 0 {
				wait = failure.RetryAfter
			}
			s.globalRetry = time.Now().Add(wait)
		case failure.Code == "unknown_resources_snapshot":
			st.Held = code // 批次已经携带快照全文；再次重试不能修复摘要冲突。
		case failure.Status >= 400 && failure.Status < 500:
			st.Held = code
			if code == "unavailable" {
				st.Held = fmt.Sprintf("http_%d", failure.Status)
			}
		}
	} else if strings.HasPrefix(err.Error(), "reporting_") {
		code = err.Error()
		st.Held = code
	}
	s.errorCode = code
	s.retry[id] = time.Now().Add(wait)
	if e := s.save(id, st); e != nil {
		s.errorCode = "local_write_failed"
	} else if st.Purged {
		s.purgeChildren(id)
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
		if err := s.save(id, st); err != nil {
			s.errorCode = "local_write_failed"
		}
	}
}
