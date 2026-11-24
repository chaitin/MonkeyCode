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

type intervalGrid struct{ first, step, end int64 }

func (s Spec) intervalGrid(loc *time.Location, clock time.Time) intervalGrid {
	g := intervalGrid{step: intervalStep(s.Rule)}
	if g.step == 0 {
		return g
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
	return g
}

func (g intervalGrid) next(t time.Time) time.Time {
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
	last := now.UnixMilli()
	if g.end != 0 {
		last = min(last, g.end-1)
	}
	skipped := (last - due.UnixMilli()) / g.step
	latest := time.UnixMilli(due.UnixMilli() + skipped*g.step)
	return latest, int(skipped) + 1, g.next(latest)
}
