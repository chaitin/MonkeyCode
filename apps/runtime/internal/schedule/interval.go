package schedule

import (
	"strconv"
	"strings"
	"time"
)

// 固定间隔从有效期首日的当地时间起算；以后按实际经过的分钟推进，不随午夜或任务完成时间重置。
func intervalStep(rule string) int64 {
	value, ok := strings.CutPrefix(rule, "interval:")
	if !ok || len(value) < 2 || len(value) > 5 {
		return 0
	}
	digits, unit := value[:len(value)-1], value[len(value)-1]
	n, err := strconv.Atoi(digits)
	if err != nil || n < 1 || strconv.Itoa(n) != digits {
		return 0
	}
	switch unit {
	case 'm':
		return int64(n) * 60000
	case 'h':
		return int64(n) * 3600000
	}
	return 0
}

type intervalGrid struct {
	first, step, end       int64
	windowZone             *time.Location
	startMinute, endMinute int
}

func (s Spec) intervalGrid(loc *time.Location, clock time.Time) intervalGrid {
	g := intervalGrid{step: intervalStep(s.Rule)}
	if g.step == 0 {
		return g
	}
	if s.EndClock != "" {
		end, _ := time.Parse("15:04", s.EndClock)
		g.windowZone, g.startMinute, g.endMinute = loc, clock.Hour()*60+clock.Minute(), end.Hour()*60+end.Minute()
	}
	day, err := time.Parse(time.DateOnly, s.StartDate)
	if err != nil {
		return intervalGrid{}
	}
	// 跳过当地不存在的首日时刻；秋季重复的分钟只取第一次，之后继续按实际时长推进。
	for {
		y, m, d := day.Date()
		at := time.Date(y, m, d, clock.Hour(), clock.Minute(), 0, 0, loc)
		if at.Day() == d && at.Hour() == clock.Hour() && at.Minute() == clock.Minute() {
			_, old := at.Add(-24 * time.Hour).Zone()
			_, current := at.Zone()
			earlier := at.Add(time.Duration(current-old) * time.Second)
			if earlier.Before(at) && earlier.Day() == d && earlier.Hour() == at.Hour() && earlier.Minute() == at.Minute() {
				at = earlier
			}
			g.first = at.UnixMilli()
			break
		}
		day = day.AddDate(0, 0, 1)
	}
	if s.EndDate != "" {
		last, _ := time.Parse(time.DateOnly, s.EndDate)
		y, m, d := last.AddDate(0, 0, 1).Date()
		g.end = time.Date(y, m, d, 0, 0, 0, 0, loc).UnixMilli()
	}
	if s.ExpiresAt > 0 && (g.end == 0 || s.ExpiresAt+1 < g.end) {
		g.end = s.ExpiresAt + 1
	}
	return g
}

func (g intervalGrid) next(t time.Time) time.Time {
	if g.windowZone != nil {
		at, count := g.windowSlots(t.UnixMilli()+1, 253402300799999, true)
		if count == 0 {
			return time.Time{}
		}
		return time.UnixMilli(at)
	}
	ms := g.first
	if after := t.UnixMilli(); after >= ms {
		ms += ((after-ms)/g.step + 1) * g.step
	}
	if g.end != 0 && ms >= g.end {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

// 离线多年也只计算一次，不逐分钟遍历过期记录。
func (g intervalGrid) advance(due, now time.Time) (time.Time, int, time.Time) {
	if g.windowZone != nil {
		ms, count := g.windowSlots(due.UnixMilli(), now.UnixMilli(), false)
		latest := time.UnixMilli(ms)
		return latest, count, g.next(latest)
	}
	last := now.UnixMilli()
	if g.end != 0 {
		last = min(last, g.end-1)
	}
	skipped := (last - due.UnixMilli()) / g.step
	latest := time.UnixMilli(due.UnixMilli() + skipped*g.step)
	return latest, int(skipped) + 1, g.next(latest)
}

// 在时区偏移不变的一段里，间隔落在一天中的分钟位置会循环；长时间离线只需统计一个周期。
func (g intervalGrid) windowSlots(lo, hi int64, firstOnly bool) (latest int64, count int) {
	if g.end != 0 {
		hi = min(hi, g.end-1)
	}
	align := func(ms int64) int64 { return g.first + (max(ms-g.first, 0)+g.step-1)/g.step*g.step }
	a, b := int64(1440), g.step/60000
	for b != 0 {
		a, b = b, a%b
	}
	period := 1440 / a
	for ms := align(lo); ms <= hi; {
		local := time.UnixMilli(ms).In(g.windowZone)
		_, change := local.ZoneBounds()
		last := hi
		if !change.IsZero() {
			bound := change.UnixMilli()
			// Go 的延展时区规则在闰年末可能给出当前时刻作为分段终点。
			if bound <= ms {
				bound = ms + 60000
			}
			last = min(last, bound-1)
		}
		n := (last-ms)/g.step + 1
		minute := int64(local.Hour()*60 + local.Minute())
		for i := int64(0); i < min(n, period); i++ {
			if int(minute) >= g.startMinute && int(minute) <= g.endMinute {
				at := ms + i*g.step
				if firstOnly {
					return at, 1
				}
				repeats := (n - 1 - i) / period
				latest = max(latest, at+repeats*period*g.step)
				count += int(repeats + 1)
			}
			minute = (minute + g.step/60000) % 1440
		}
		ms += n * g.step
	}
	return latest, count
}
