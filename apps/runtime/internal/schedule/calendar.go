package schedule

import (
	"encoding/json"
	"sort"
	"time"
)

type Occurrence struct {
	Plan      string `json:"plan"`
	Due       int64  `json:"due"`
	RunID     string `json:"runId,omitempty"`
	RunStatus string `json:"runStatus,omitempty"`
	RunDetail string `json:"runDetail,omitempty"`
}

type slotReceipt struct{ id, status, detail string }

// Calendar and notifications expose only known review codes, never arbitrary error text.
func VerificationDetail(status, detail string) string {
	if status == "failed" {
		switch detail {
		case "adaptive_decision_missing", "schedule_verification_missing", "schedule_verification_limit", "schedule_verification_timeout",
			"schedule_review_service_error", "schedule_review_invalid_report", "schedule_review_truncated", "schedule_review_cancelled":
			return detail
		}
	}
	return ""
}

// Calendar returns plan slots with the state of their visible scheduled receipt, if any.
func (s *Store) Calendar(start, end int64, now time.Time) ([]Occurrence, error) {
	plans, err := s.Plans()
	if err != nil {
		return nil, err
	}
	out := []Occurrence{}
	for _, p := range plans {
		slots := map[int64]slotReceipt{}
		if err := s.pastSlots(p.ID, start, end, slots); err != nil {
			return nil, err
		}
		lower, until := max(start, p.Next), end
		if p.Enabled && p.Next <= 0 && p.EndDate != "" {
			// 老版本允许保存没有下次安排的过期计划；没有历史依据时只按明确的有效期还原。
			var registered bool
			if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM runs WHERE plan=? AND manual=0)", p.ID).Scan(&registered); err != nil {
				return nil, err
			}
			if registered {
				until = lower
			} else {
				until = min(end, now.UnixMilli()+1)
				if p.StartDate == "" {
					p.StartDate = p.EndDate
				}
			}
		} else if !p.Enabled || p.Next <= 0 {
			until = lower
		}
		if lower < until {
			// 游标已排定，换时区后它可能不是新规则中的当地钟点，不能从规则反推。
			if p.Next > 0 && lower == p.Next {
				if _, exists := slots[p.Next]; !exists {
					slots[p.Next] = slotReceipt{}
				}
				lower++
			}
			next := p.nextOccurrence()
			for d := next(time.UnixMilli(lower - 1)); !d.IsZero() && d.UnixMilli() < until; d = next(d) {
				if _, ok := slots[d.UnixMilli()]; !ok {
					slots[d.UnixMilli()] = slotReceipt{}
				}
			}
		}
		for due, receipt := range slots {
			out = append(out, Occurrence{Plan: p.ID, Due: due, RunID: receipt.id, RunStatus: receipt.status, RunDetail: VerificationDetail(receipt.status, receipt.detail)})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Due < out[j].Due })
	return out, nil
}

func (s *Store) pastSlots(plan string, start, end int64, slots map[int64]slotReceipt) error {
	// 一次离线回执可能覆盖多次排期，甚至从上一周开始。只取窗口与它前面最近的定时时刻。
	rows, err := s.db.Query(`SELECT due, CASE WHEN `+removedRun+` THEN '' ELSE id END,
  CASE WHEN status='running' AND `+notStarted+` THEN 'starting'
       WHEN status='failed' AND `+notStarted+` THEN 'skipped' ELSE status END, COALESCE(detail,''),
  CASE WHEN json_extract(spec,'$.missedCount') > 1 THEN spec ELSE '' END
  FROM runs WHERE plan=?1 AND manual=0 AND due>=COALESCE((SELECT max(due) FROM runs
    WHERE plan=?1 AND manual=0 AND due<?2),?2) AND due<?3 ORDER BY due`, plan, start, end)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var due int64
		var receipt slotReceipt
		var raw string
		if err := rows.Scan(&due, &receipt.id, &receipt.status, &receipt.detail, &raw); err != nil {
			return err
		}
		if due >= start {
			if receipt.id == "" {
				receipt = slotReceipt{}
			}
			slots[due] = receipt
		}
		if raw == "" {
			continue
		}
		var span struct {
			Spec
			MissedCount int `json:"missedCount"`
		}
		if err := json.Unmarshal([]byte(raw), &span); err != nil {
			return err
		}
		next := span.nextOccurrence()
		at := time.UnixMilli(due)
		count := span.MissedCount
		if step := intervalStep(span.Rule); step > 0 && due < start && span.EndClock == "" {
			skip := min(int64(count-1), (start-1-due)/step)
			at = time.UnixMilli(due + skip*step)
			count -= int(skip)
		}
		for i := 1; i < count; i++ {
			at = next(at)
			if at.IsZero() || at.UnixMilli() >= end {
				break
			}
			if d := at.UnixMilli(); d >= start {
				slots[d] = slotReceipt{}
			}
		}
	}
	return rows.Err()
}

func (s *Store) RunByID(planID, id string) (Run, error) {
	var pending bool
	r, err := run(s.db.QueryRow("SELECT "+runCols+","+notStarted+" FROM runs WHERE plan=? AND id=? AND "+visibleRun, planID, id), &pending)
	r.NotStarted = pending
	return r, err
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

// 只取缺失终态且能定位到已投递消息的记录，不扫描普通历史。
func (s *Store) UnconfirmedTurns(planID string) ([]Run, error) {
	query := "SELECT " + runCols + ",(SELECT message FROM run_messages WHERE run=runs.id) FROM runs WHERE status='unknown' AND detail IN ('interrupted','missing_receipt','turn_unconfirmed') AND EXISTS(SELECT 1 FROM run_messages WHERE run=runs.id) AND " + visibleRun
	var args []any
	if planID != "" {
		query += " AND plan=?"
		args = append(args, planID)
	}
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Run
	for rows.Next() {
		var anchor string
		r, err := run(rows, &anchor)
		if err != nil {
			return nil, err
		}
		r.Anchor = anchor
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) ResolveTurn(id, status, detail string) (bool, error) {
	if status != "completed" && status != "interrupted" && status != "failed" {
		return false, Conflict
	}
	r, err := s.db.Exec("UPDATE runs SET status=?,detail=? WHERE id=? AND status='unknown'", status, detail, id)
	if err != nil {
		return false, err
	}
	n, err := r.RowsAffected()
	return n != 0, err
}

type RecoveredNotice struct {
	ID      string `json:"id"`
	Plan    string `json:"plan"`
	Name    string `json:"name"`
	Session string `json:"session"`
	Status  string `json:"status"`
	Detail  string `json:"detail"`
}

// 只在工作台已订阅通知后领取；不同窗口不会重复领取，次日重开仍可领取。
func (s *Store) TakeRecoveredNotices() ([]RecoveredNotice, bool, error) {
	const batch = "SELECT run FROM recovered_notices ORDER BY rowid LIMIT 32"
	tx, err := s.db.Begin()
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id,plan,json_extract(spec,'$.name'),session,status,detail FROM runs WHERE id IN (" + batch + ") AND " + visibleRun + " ORDER BY due,id")
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	out := []RecoveredNotice{}
	for rows.Next() {
		var n RecoveredNotice
		if err := rows.Scan(&n.ID, &n.Plan, &n.Name, &n.Session, &n.Status, &n.Detail); err != nil {
			return nil, false, err
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	r, err := tx.Exec("DELETE FROM recovered_notices WHERE run IN (" + batch + ")")
	if err != nil {
		return nil, false, err
	}
	n, err := r.RowsAffected()
	if err != nil {
		return nil, false, err
	}
	return out, n == 32, tx.Commit()
}
