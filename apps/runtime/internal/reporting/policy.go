/**
 * [INPUT]: 依赖服务端 session_reporting.enabled 开关、上报生命周期和可取消的请求上下文。
 * [OUTPUT]: 提供新旧会话的策略暂存、确认与可恢复丢弃；丢弃写盘失败保留内存决定并优先重试，旧会话待确认轮次先封存。
 * [POS]: 采集与上传的策略边界；自动读取上报开关，关闭时只丢弃待确认轮次，保留此前开启期间的积压。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"context"
	"errors"
	"os"
	"time"
)

var errReportingPaused = errors.New("reporting_paused")

// policyPending 固定旧会话在未知策略下采集的轮次起点；丢弃决定先落盘，清理可跨重启继续。
type policyPending struct {
	From    int64 `json:"from"`
	Discard bool  `json:"discard,omitempty"`
}

// Capturing 允许未知策略下保留本机上下文；新旧会话均等策略确认后再上传。
func (s *Service) Capturing(id string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.capturingLocked(s.states[id])
}
func (s *Service) capturingLocked(st *diskState) bool {
	return st != nil && !s.paused && !st.Purged && !st.Excluded && st.Session.Client.MachineID == s.opts.Device.MachineID && (s.enabled || !s.known)
}

// buildLimit 让旧积压继续生成报告；策略未确认的新轮次只封存，避免与策略关闭后的清理竞争。
func buildLimit(st *diskState) int64 {
	limit := readyTurn(st)
	if st.PolicyPending != nil && limit >= st.PolicyPending.From {
		limit = st.PolicyPending.From - 1
	}
	return limit
}

// resolvePendingPolicyLocked 只修改未知策略下新产生的轮次，保留此前的确认游标和积压；调用方持有 mu。
func (s *Service) resolvePendingPolicyLocked(id string, enabled bool) error {
	previous := s.states[id]
	if previous == nil || previous.PolicyPending == nil {
		return nil
	}
	st := cloneState(previous)
	if enabled && !st.PolicyPending.Discard {
		st.PolicyPending = nil
		return s.save(id, st)
	}
	st.PolicyPending.Discard = true
	// 丢弃决定不可反转；写盘失败也保留内存意图，每次清理前先重试保存。
	if err := s.save(id, st); err != nil {
		s.states[id] = st
		return err
	}
	st = cloneState(st)
	// 决定已持久化；删除中断或提交失败后，不能在下次开启策略时重新上传这些轮次。
	for index := st.PolicyPending.From; index < st.NextTurn; index++ {
		for _, path := range []string{s.sealedPath(id, index), s.reportPath(id, index)} {
			if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	st.NextTurn = st.PolicyPending.From
	st.Pending, st.Terminal, st.PolicyPending = nil, nil, nil
	if readyTurn(st) == st.AckedTurn {
		st.OldestPending = ""
	}
	if st.BuildError == "local_policy_failed" {
		st.BuildError = ""
	}
	if err := s.save(id, st); err != nil {
		return err
	}
	s.clearDiscoveryLocked(id)
	s.gcSnapshots(id, st)
	return nil
}

// networkContext 同时受调用方、runtime 关停和退出登录暂停控制。
func (s *Service) networkContext(parent context.Context) (context.Context, func(), error) {
	s.mu.Lock()
	if s.paused || s.ctx.Err() != nil {
		s.mu.Unlock()
		return nil, nil, errReportingPaused
	}
	transport := s.transport
	s.mu.Unlock()
	ctx, cancel := context.WithCancel(parent)
	stop := context.AfterFunc(transport, cancel)
	return ctx, func() { stop(); cancel() }, nil
}

// resolveCandidates 决定首次策略确认前登记的会话和旧会话暂存轮次，不回填历史。
// 调用方持有 mu；未知策略的上下文不会在服务端确认开启前上传。
func (s *Service) resolveCandidates(enabled bool) ([]string, bool) {
	var discarded []string
	failed := false
	for id, previous := range s.states {
		if previous.Excluded {
			discarded = append(discarded, id)
			continue
		}
		if !previous.Candidate {
			if err := s.resolvePendingPolicyLocked(id, enabled); err != nil {
				s.errorCode = "local_write_failed"
				failed = true
			}
			continue
		}
		st := cloneState(previous)
		st.Candidate = false
		st.Excluded = !enabled
		if err := s.save(id, st); err != nil {
			s.errorCode = "local_write_failed"
			failed = true
			continue
		}
		if !enabled {
			discarded = append(discarded, id)
		}
	}
	return discarded, failed
}
func (s *Service) discardExcluded(ids []string) {
	if len(ids) == 0 {
		return
	}
	release, err := s.acquireBuild(s.ctx)
	if err != nil {
		return
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range ids {
		if st := s.states[id]; st == nil || !st.Excluded {
			continue
		}
		if err := os.RemoveAll(s.folder(id)); err != nil {
			s.errorCode = "local_write_failed"
			continue
		}
		delete(s.states, id)
		delete(s.discoveries, id)
	}
}

func (s *Service) applyPolicy(enabled bool, etag string) {
	s.mu.Lock()
	discard, failed := s.resolveCandidates(enabled)
	s.enabled = enabled
	s.known = true
	s.etag = etag
	s.nextPolicy = time.Now().Add(policyInterval)
	if failed {
		s.nextPolicy = time.Now().Add(retryInitial)
	}
	if s.errorCode == "settings_unavailable" || s.errorCode == "reporting_disabled" {
		s.errorCode = ""
	}
	s.mu.Unlock()
	s.discardExcluded(discard)
	s.notifyBuild()
}
