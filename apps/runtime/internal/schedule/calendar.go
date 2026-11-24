package schedule

import "time"

type Occurrence struct {
	Plan       string      `json:"plan"`
	Due        int64       `json:"due"`
	Run        *Run        `json:"run,omitempty"`
	PlanOnly   bool        `json:"planOnly,omitempty"`
	Prompt     string      `json:"prompt,omitempty"`
	Attachment *Attachment `json:"attachment,omitempty"`
}

// Calendar reads the actual week, not the capped history list. Only the scheduler's
// own recurrence calculator projects future slots; no rows are inserted here.
func (s *Store) Calendar(start, end int64, now time.Time) ([]Occurrence, error) {
	rows, err := s.db.Query("SELECT "+runCols+","+removedRun+" FROM runs WHERE due>=? AND due<? ORDER BY due,rowid", start, end)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Occurrence{}
	type slot struct {
		id  string
		due int64
	}
	seen := map[slot]bool{}
	for rows.Next() {
		var removed bool
		r, e := run(rows, &removed)
		if e != nil {
			return nil, e
		}
		if !removed {
			event := Occurrence{Plan: r.Plan, Due: r.Due, Run: &r, Prompt: r.Spec.Prompt}
			if len(r.Spec.Attachments) > 0 {
				event.Attachment = &r.Spec.Attachments[0]
			}
			out = append(out, event)
		}
		if !r.Manual {
			seen[slot{r.Plan, r.Due}] = true
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	plans, err := s.Plans()
	if err != nil {
		return nil, err
	}
	for _, p := range plans {
		if !p.Enabled || p.Next >= end {
			continue
		}
		if p.Next <= 0 {
			// 老版本允许保存整个有效期都已过去的计划。仅展示有日期依据的排期，不生成回执。
			if p.EndDate == "" || start > now.UnixMilli() {
				continue
			}
			if p.StartDate == "" {
				p.StartDate = p.EndDate
			}
			until := min(end, now.UnixMilli()+1)
			next := p.nextOccurrence()
			d := next(time.UnixMilli(start - 1))
			if d.IsZero() || d.UnixMilli() >= until {
				continue
			}
			// 有过定时运行（包括已移除的记录）时，以真实历史为准，不从现行规则倒推。
			var hasHistory bool
			if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM runs WHERE plan=? AND manual=0)", p.ID).Scan(&hasHistory); err != nil {
				return nil, err
			}
			if !hasHistory {
				for ; !d.IsZero() && d.UnixMilli() < until; d = next(d) {
					out = append(out, Occurrence{Plan: p.ID, Due: d.UnixMilli(), PlanOnly: true})
				}
			}
			continue
		}
		lower := max(start, p.Next, now.UnixMilli())
		if lower >= end {
			continue
		}
		next := p.nextOccurrence()
		for d := next(time.UnixMilli(lower - 1)); !d.IsZero() && d.UnixMilli() < end; d = next(d) {
			if !seen[slot{p.ID, d.UnixMilli()}] {
				out = append(out, Occurrence{Plan: p.ID, Due: d.UnixMilli()})
			}
		}
	}
	return out, nil
}

func (s *Store) RunByID(planID, id string) (Run, error) {
	return run(s.db.QueryRow("SELECT "+runCols+" FROM runs WHERE plan=? AND id=? AND NOT "+removedRun, planID, id))
}

func (s *Store) RunReceipt(planID, id string) (Run, error) {
	return run(s.db.QueryRow("SELECT "+runCols+" FROM runs WHERE plan=? AND id=?", planID, id))
}

func (s *Store) BindMessage(runID, sid, message string) error {
	_, err := s.db.Exec("INSERT OR IGNORE INTO run_messages(run,message) SELECT id,? FROM runs WHERE id=? AND session=?", message, runID, sid)
	return err
}
func (s *Store) MessageAnchor(id string) (string, error) {
	var m string
	err := s.db.QueryRow("SELECT COALESCE((SELECT message FROM run_messages WHERE run=?),'')", id).Scan(&m)
	return m, err
}
