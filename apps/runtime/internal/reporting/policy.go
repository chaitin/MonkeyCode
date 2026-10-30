/**
 * [INPUT]: 依赖组织策略、上报生命周期和可取消的请求上下文。
 * [OUTPUT]: 提供冷启动候选会话、暂停请求及策略生效逻辑。
 * [POS]: 决定何时可采集、何时可上传；未知策略下只暂存本机上下文。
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

// Capturing 允许未知策略下的新会话保留本机上下文；已明确关闭时不采集。
func (s *Service) Capturing(id string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.capturingLocked(s.states[id])
}
func (s *Service) capturingLocked(st *diskState) bool {
	return st != nil && !s.paused && !st.Purged && !st.Excluded && st.Session.Client.MachineID == s.opts.Device.MachineID && (s.enabled || (!s.known && st.Candidate))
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

// resolveCandidates 只处理本次客户端观察到的冷启动新会话，不回填历史会话。
// 调用方持有 mu；未知策略的上下文不会在服务端确认开启前上传。
func (s *Service) resolveCandidates(enabled bool) []string {
	var discarded []string
	for id, previous := range s.states {
		if previous.Excluded {
			discarded = append(discarded, id)
			continue
		}
		if !previous.Candidate {
			continue
		}
		st := cloneState(previous)
		st.Candidate = false
		st.Excluded = !enabled
		if err := s.save(id, st); err != nil {
			s.errorCode = "local_write_failed"
			continue
		}
		if !enabled {
			discarded = append(discarded, id)
		}
	}
	return discarded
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
	discard := s.resolveCandidates(enabled)
	s.enabled = enabled
	s.known = true
	s.etag = etag
	s.nextPolicy = time.Now().Add(policyInterval)
	if s.errorCode == "settings_unavailable" || s.errorCode == "reporting_disabled" {
		s.errorCode = ""
	}
	s.mu.Unlock()
	s.discardExcluded(discard)
}
