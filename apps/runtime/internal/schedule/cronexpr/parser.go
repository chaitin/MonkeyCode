package cronexpr

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

type field struct {
	min, max int
	values   []bool
	wildcard bool
}

type Schedule struct{ minute, hour, dom, month, dow field }

func Parse(expr string) (*Schedule, string, error) {
	normalized := strings.Join(strings.Fields(expr), " ")
	parts := strings.Split(normalized, " ")
	if len(parts) != 5 {
		return nil, "", fmt.Errorf("cron must contain exactly 5 fields: minute hour day-of-month month day-of-week")
	}
	specs := [5][2]int{{0, 59}, {0, 23}, {1, 31}, {1, 12}, {0, 7}}
	fs := make([]field, 5)
	for i := range parts {
		f, err := parseField(parts[i], specs[i][0], specs[i][1])
		if err != nil {
			return nil, "", fmt.Errorf("invalid cron field %d (%q): %w", i+1, parts[i], err)
		}
		fs[i] = f
	}
	// Sunday has two spellings. Collapse 7 into 0 for matching.
	if fs[4].values[7] {
		fs[4].values[0] = true
	}
	return &Schedule{fs[0], fs[1], fs[2], fs[3], fs[4]}, normalized, nil
}

func parseField(s string, minValue, maxValue int) (field, error) {
	f := field{min: minValue, max: maxValue, values: make([]bool, maxValue+1), wildcard: strings.HasPrefix(s, "*")}
	if s == "" {
		return f, fmt.Errorf("empty field")
	}
	for _, item := range strings.Split(s, ",") {
		if item == "" {
			return f, fmt.Errorf("empty list item")
		}
		base, stepText, hasStep := strings.Cut(item, "/")
		step := 1
		if hasStep {
			if strings.Contains(stepText, "/") || stepText == "" {
				return f, fmt.Errorf("invalid step")
			}
			var err error
			step, err = strconv.Atoi(stepText)
			if err != nil || step <= 0 || step > maxValue-minValue+1 {
				return f, fmt.Errorf("step must be between 1 and %d", maxValue-minValue+1)
			}
		}
		lo, hi := minValue, maxValue
		switch {
		case base == "*":
		case strings.Contains(base, "-"):
			a, b, ok := strings.Cut(base, "-")
			if !ok || strings.Contains(b, "-") {
				return f, fmt.Errorf("invalid range")
			}
			var err error
			lo, err = strconv.Atoi(a)
			if err != nil {
				return f, fmt.Errorf("invalid range start")
			}
			hi, err = strconv.Atoi(b)
			if err != nil || lo > hi {
				return f, fmt.Errorf("invalid range")
			}
		default:
			if hasStep {
				return f, fmt.Errorf("steps require * or a range")
			}
			var err error
			lo, err = strconv.Atoi(base)
			if err != nil {
				return f, fmt.Errorf("unsupported value")
			}
			hi = lo
		}
		if lo < minValue || hi > maxValue {
			return f, fmt.Errorf("value must be between %d and %d", minValue, maxValue)
		}
		for n := lo; n <= hi; n += step {
			f.values[n] = true
		}
	}
	return f, nil
}

func (s *Schedule) matches(t time.Time) bool {
	if !s.minute.values[t.Minute()] || !s.hour.values[t.Hour()] || !s.month.values[int(t.Month())] {
		return false
	}
	dom := s.dom.values[t.Day()]
	dow := s.dow.values[int(t.Weekday())]
	// Vixie cron: when both day fields are restricted, either may match.
	dayMatch := dom && dow
	if !s.dom.wildcard && !s.dow.wildcard {
		dayMatch = dom || dow
	}
	return dayMatch
}

// Next returns the first matching minute strictly after after.
func (s *Schedule) Next(after time.Time) (time.Time, error) {
	loc := after.Location()
	t := after.In(loc).Truncate(time.Minute).Add(time.Minute)
	limit := t.AddDate(8, 0, 0)
	for t.Before(limit) {
		if s.matches(t) {
			return t, nil
		}
		t = t.Add(time.Minute)
	}
	return time.Time{}, fmt.Errorf("cron has no occurrence within 8 years")
}
