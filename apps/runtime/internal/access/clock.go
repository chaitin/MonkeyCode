// [INPUT]: 依赖匹配 nonce 的签名授时、本地请求起止时间和当前租约。
// [OUTPUT]: 提供受限的控制面时间估计、诊断和文件凭据签发窗口。
// [POS]: 文件签名的时间边界；不修改系统墙钟，不从宽限回应取得新签发权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"errors"
	"time"
)

const (
	MaxClockAge         = 2 * time.Minute
	MaxClockUncertainty = 5 * time.Second
)

var ErrClock = errors.New("clock_sync_unavailable")

type clockReference struct {
	server time.Time
	local  time.Time
	rtt    time.Duration
}
type ClockEstimate struct {
	Usable        bool      `json:"usable"`
	Time          time.Time `json:"server_time"`
	OffsetMS      int64     `json:"clock_offset_ms"`
	RTTMS         int64     `json:"rtt_ms"`
	UncertaintyMS int64     `json:"time_uncertainty_ms"`
	AgeMS         int64     `json:"time_reference_age_ms"`
}

func (r clockReference) estimate(now time.Time) (ClockEstimate, error) {
	age := now.Sub(r.local)
	uncertainty := r.rtt/2 + time.Millisecond
	if r.server.IsZero() {
		return ClockEstimate{}, ErrClock
	}
	value := r.server.Add(r.rtt / 2).Add(age)
	estimate := ClockEstimate{Time: value, OffsetMS: value.Sub(now).Milliseconds(), RTTMS: r.rtt.Milliseconds(), UncertaintyMS: int64((uncertainty + time.Millisecond - 1) / time.Millisecond), AgeMS: age.Milliseconds()}
	if age < 0 || age > MaxClockAge || r.rtt < 0 || uncertainty > MaxClockUncertainty {
		return estimate, ErrClock
	}
	estimate.Usable = true
	return estimate, nil
}

// ClockDiagnostics 返回最近一次已验签授时；不携带连接凭据、文件路径或签名。
func (m *Manager) ClockDiagnostics() *ClockEstimate {
	m.mu.Lock()
	defer m.mu.Unlock()
	var latest clockReference
	for _, record := range m.connections {
		if record.lease != nil && record.lease.clock.local.After(latest.local) {
			latest = record.lease.clock
		}
	}
	if latest.server.IsZero() {
		return nil
	}
	value, _ := latest.estimate(m.opts.Now())
	if m.closed {
		value.Usable = false
	}
	return &value
}

// Clock 使用控制面签名时间加本地单调经过时间；目标机器墙钟偏差只用于诊断。
func (c *Context) Clock() (ClockEstimate, error) {
	if c == nil || c.manager == nil || c.lease == nil {
		return ClockEstimate{}, ErrClock
	}
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.opts.Now()
	m.sweep(now)
	if m.closed || c.lease.ctx.Err() != nil {
		return ClockEstimate{}, ErrLease
	}
	return c.lease.clock.estimate(now)
}

// IssueWindow 限制到票据剩余寿命，并保守扣除授时不确定度。
func (c *Context) IssueWindow(ttl time.Duration) (ClockEstimate, time.Time, time.Time, error) {
	if c == nil || c.manager == nil || c.lease == nil {
		return ClockEstimate{}, time.Time{}, time.Time{}, ErrLease
	}
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.opts.Now()
	m.sweep(now)
	if m.closed || c.lease.ctx.Err() != nil {
		return ClockEstimate{}, time.Time{}, time.Time{}, ErrLease
	}
	if c.lease.verificationState != "fresh" {
		return ClockEstimate{}, time.Time{}, time.Time{}, ErrFreshRequired
	}
	estimate, err := c.lease.clock.estimate(now)
	if err != nil {
		return ClockEstimate{}, time.Time{}, time.Time{}, err
	}
	remaining := c.lease.ticketDeadline.Sub(now)
	if ttl > remaining {
		ttl = remaining
	}
	if ttl < time.Second {
		return ClockEstimate{}, time.Time{}, time.Time{}, ErrLease
	}
	issued := estimate.Time.Add(-time.Duration(estimate.UncertaintyMS) * time.Millisecond).Truncate(time.Millisecond)
	if issued.UnixMilli() <= 0 {
		return ClockEstimate{}, time.Time{}, time.Time{}, ErrClock
	}
	return estimate, issued, issued.Add(ttl).Truncate(time.Millisecond), nil
}
