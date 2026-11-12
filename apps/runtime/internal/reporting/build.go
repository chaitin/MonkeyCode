/**
 * [INPUT]: 依赖已封存的轮次上下文、固定日志区间和统计聚合器。
 * [OUTPUT]: 后台重试工具身份保存并生成不可变报告；旧会话待确认策略的新轮次只封存，确认后再生成，支持崩溃续建。
 * [POS]: 独立生成轮次报告；构建故障不暂停元数据上传，本机删除仍等待生成完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"context"
	"errors"
	"os"
	"time"
)

type sealedTurn struct {
	Pending   *pending  `json:"pending"`
	Terminal  *terminal `json:"terminal"`
	Recovered bool      `json:"recovered"`
	Cwd       string    `json:"cwd"`
	Transient bool      `json:"transient"`
}

func (s *Service) notifyBuild() {
	select {
	case s.buildWake <- struct{}{}:
	default:
	}
}
func (s *Service) acquireBuild(ctx context.Context) (func(), error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.ctx.Done():
		return nil, s.ctx.Err()
	case <-s.buildGate:
		return func() { s.buildGate <- struct{}{} }, nil
	}
}
func (s *Service) buildLoop() {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-tick.C:
		case <-s.buildWake:
		}
		s.mu.Lock()
		s.retryDiscoveriesLocked()
		ids := s.sessionIDs()
		s.mu.Unlock()
		for _, id := range ids {
			s.mu.Lock()
			st := s.states[id]
			due := st != nil && !st.Excluded && !st.Purged && st.BuiltThrough < buildLimit(st) && !time.Now().Before(s.buildRetry[id])
			s.mu.Unlock()
			if !due {
				continue
			}
			if err := s.buildThrough(s.ctx, id); err != nil {
				if s.ctx.Err() != nil {
					return
				}
				s.mu.Lock()
				s.buildRetry[id] = time.Now().Add(retryInitial)
				if st := s.states[id]; st != nil {
					next := cloneState(st)
					if next.BuildError != "local_build_failed" {
						next.BuildError = "local_build_failed"
						if e := s.save(id, next); e != nil {
							s.errorCode = "local_write_failed"
						}
					}
				}
				s.mu.Unlock()
			}
		}
	}
}

// buildThrough 与删除互斥，但扫描日志时不持有会话锁或统计状态锁。
func (s *Service) buildThrough(ctx context.Context, id string) error {
	release, err := s.acquireBuild(ctx)
	if err != nil {
		return err
	}
	defer release()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		s.mu.Lock()
		current := s.states[id]
		if current == nil || current.Excluded || current.Purged || current.BuiltThrough >= buildLimit(current) {
			s.mu.Unlock()
			return nil
		}
		st := cloneState(current)
		index := st.BuiltThrough + 1
		s.mu.Unlock()
		path := s.reportPath(id, index)
		var report Turn
		err := readJSON(path, &report)
		if errors.Is(err, os.ErrNotExist) {
			var sealed sealedTurn
			if err = readJSON(s.sealedPath(id, index), &sealed); err != nil {
				return err
			}
			if sealed.Pending == nil || sealed.Pending.Turn.Index != index || sealed.Terminal == nil || sealed.Terminal.EndOffset == nil {
				return errors.New("reporting_invalid_sealed_turn")
			}
			report, err = collectContext(ctx, s.eventPath(id, st), sealed.Pending, sealed.Terminal, sealed.Recovered, sealed.Cwd)
			if err != nil {
				return err
			}
			if err = durableJSON(path, &report); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if report.Index != index {
			return errors.New("reporting_report_index_mismatch")
		}
		size, err := os.Stat(path)
		if err != nil {
			return err
		}
		s.mu.Lock()
		current = s.states[id]
		if current == nil || current.Excluded || current.Purged {
			s.mu.Unlock()
			return nil
		}
		next := cloneState(current)
		next.BuiltThrough = index
		next.Bytes += size.Size()
		if next.BuiltThrough == readyTurn(next) {
			next.BuildError = ""
		}
		err = s.save(id, next)
		s.mu.Unlock()
		if err != nil {
			return err
		}
		_ = os.Remove(s.sealedPath(id, index))
		if st.Transient {
			_ = os.Remove(s.eventPath(id, st))
		}
		s.notify()
	}
}
