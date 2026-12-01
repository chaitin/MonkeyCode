// [INPUT]: 依赖单设备 SQLite 计划库、执行设备时钟及附件快照事务。
// [OUTPUT]: 提供计划修订、到期登记、互斥领取、人工核查与可见会话查询。
// [POS]: 调度器和设备工作台共用的持久化边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// Package schedule owns device-local plans. A profile lock permits one runtime supervisor.
package schedule

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule/cronexpr"
	"github.com/google/uuid"
	"math/rand/v2"
	_ "modernc.org/sqlite"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"
)

type MediaModels struct {
	Image string `json:"image,omitempty"`
	Video string `json:"video,omitempty"`
}

type Spec struct {
	OriginSession    string       `json:"originSession,omitempty"`
	RunMode          string       `json:"runMode,omitempty"`
	At               int64        `json:"at,omitempty"`
	ExpiresAt        int64        `json:"expiresAt,omitempty"`
	MediaModels      MediaModels  `json:"mediaModels,omitzero"`
	Attachments      []Attachment `json:"attachments,omitempty"`
	Expert           string       `json:"expert,omitempty"`
	Resources        string       `json:"resources,omitempty"`
	StartDate        string       `json:"startDate,omitempty"`
	EndDate          string       `json:"endDate,omitempty"`
	Color            string       `json:"color,omitempty"`
	Name             string       `json:"name"`
	Prompt           string       `json:"prompt"`
	Project          string       `json:"project"`
	Rule             string       `json:"rule"`
	Clock            string       `json:"clock"`
	EndClock         string       `json:"endClock,omitempty"`
	Zone             string       `json:"zone"`
	FollowDeviceZone bool         `json:"followDeviceZone,omitempty"`
	NewChat          bool         `json:"newChat"`
	Model            string       `json:"model"`
	Effort           string       `json:"effort"`
	Notice           string       `json:"notice"`
}
type Plan struct {
	Spec
	ID          string `json:"id"`
	Revision    int    `json:"revision"`
	Enabled     bool   `json:"enabled"`
	Next        int64  `json:"next"`
	DisplayZone string `json:"displayZone,omitempty"` // 只读；不改变已排好的绝对时刻或固定间隔的起算点。
}
type Run struct {
	SessionStatusUnavailable bool   `json:"sessionStatusUnavailable,omitempty"` // 只读：单条会话历史读取失败，不改调度占用。
	SessionStatus            string `json:"sessionStatus,omitempty"`            // 本轮可核实的会话状态，与数据库里的调度回执分开。
	// 仅用于本轮完成通知，不持久化或混入历史列表。
	NoticeText  string `json:"-"`
	MissedCount int    `json:"missedCount,omitempty"`
	Removable   bool   `json:"removable,omitempty"`
	NotStarted  bool   `json:"notStarted,omitempty"`
	Color       string `json:"color,omitempty"`
	ID          string `json:"id"`
	Plan        string `json:"plan"`
	Name        string `json:"name"`
	Due         int64  `json:"due"`
	Started     int64  `json:"started"`
	Status      string `json:"status"`
	Session     string `json:"session"`
	Anchor      string `json:"anchor,omitempty"`
	Detail      string `json:"detail"`
	Manual      bool   `json:"manual"`
	Spec        Spec   `json:"-"`
}
type Store struct {
	db         *sql.DB
	deviceZone func() string
}

// 页面没有时区选择器，旧页面任务也跟随设备。旧聊天记录不能区分显式时区和默认值。
func (s Spec) followsDevice() bool {
	return s.FollowDeviceZone || s.OriginSession == "" || s.Rule == "adaptive"
}

func (s *Store) localPlan(p Plan) Plan {
	if s.deviceZone == nil || !p.followsDevice() {
		return p
	}
	z := s.deviceZone()
	if z == "" || z == "Local" {
		return p
	}
	if _, err := time.LoadLocation(z); err != nil {
		return p
	}
	p.DisplayZone = z
	// 一次性和间隔任务保留绝对时刻/起点；只有按日历重复的规则重新解释钟点。
	if p.Rule != "once" && p.Rule != "adaptive" && intervalStep(p.Rule) == 0 && !(p.StartDate != "" && p.StartDate == p.EndDate) {
		p.Zone = z
	}
	return p
}

var ReviewRequired = errors.New("schedule_review_required")
var Conflict = errors.New("schedule_conflict")
var NoFutureRun = errors.New("schedule_no_future_run")

var customLabelColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

var presetLabelColors = [...]string{"blue", "mint", "apricot", "purple", "pink", "sage"}

func RandomLabelColor() string { return presetLabelColors[rand.IntN(len(presetLabelColors))] }

func (s Spec) Valid() bool {
	if s.ExpiresAt < 0 || s.ExpiresAt > 253402300799999 {
		return false
	}
	if len(s.Expert) > 256 || len(s.Resources) > 16384 || len(s.MediaModels.Image) > 256 || len(s.MediaModels.Video) > 256 {
		return false
	}
	if s.StartDate != "" {
		if _, err := time.Parse(time.DateOnly, s.StartDate); err != nil {
			return false
		}
	}
	if s.EndDate != "" {
		if _, err := time.Parse(time.DateOnly, s.EndDate); err != nil || s.StartDate != "" && s.EndDate < s.StartDate {
			return false
		}
	}
	if s.Color != "" && !slices.Contains(presetLabelColors[:], s.Color) && !customLabelColor.MatchString(s.Color) {
		return false
	}
	_, er := time.Parse("15:04", s.Clock)
	if s.EndClock != "" {
		if _, err := time.Parse("15:04", s.EndClock); err != nil || len(s.EndClock) != 5 || s.EndClock < s.Clock {
			return false
		}
	}
	_, ez := time.LoadLocation(s.Zone)
	validRule := s.Rule == "daily" || s.Rule == "weekdays" || len(s.Rule) == 1 && s.Rule[0] >= '0' && s.Rule[0] <= '6' || s.StartDate != "" && intervalStep(s.Rule) > 0
	if s.Rule == "once" || s.Rule == "adaptive" {
		validRule = s.At > 0 && s.At <= 253402300799999 && s.EndClock == "" && (s.Rule != "adaptive" || s.OriginSession != "" && !s.NewChat)
	} else if expr, ok := strings.CutPrefix(s.Rule, "cron:"); ok && len(expr) <= 256 {
		_, _, err := cronexpr.Parse(expr)
		validRule = err == nil && s.EndClock == ""
	}
	return strings.TrimSpace(s.Name) != "" && len(s.Name) <= 320 && (strings.TrimSpace(s.Prompt) != "" || len(s.Attachments) > 0) && len(s.Prompt) <= 32000 && len(s.Project) <= 128 && len(s.Model) <= 256 && (s.Effort == "default" || slices.Contains(models.Efforts, s.Effort)) && (s.Notice == "important" || s.Notice == "all" || s.Notice == "none") && er == nil && len(s.Clock) == 5 && ez == nil && s.Zone != "" && s.Zone != "Local" && validRule
}

// Calendar dates, not 24-hour durations. Normalize skipped local minutes by omitting them.
func (s Spec) NextAfter(t time.Time) time.Time {
	return s.nextOccurrence()(t)
}

func (s Spec) nextOccurrence() func(time.Time) time.Time {
	loc, _ := time.LoadLocation(s.Zone)
	if s.Rule == "once" || s.Rule == "adaptive" {
		return func(t time.Time) time.Time {
			if s.At > t.UnixMilli() && (s.ExpiresAt == 0 || s.At <= s.ExpiresAt) {
				return time.UnixMilli(s.At)
			}
			return time.Time{}
		}
	}
	if expr, ok := strings.CutPrefix(s.Rule, "cron:"); ok {
		parsed, _, err := cronexpr.Parse(expr)
		return func(t time.Time) time.Time {
			if err != nil || loc == nil {
				return time.Time{}
			}
			if s.StartDate != "" && t.In(loc).Format(time.DateOnly) < s.StartDate {
				first, _ := time.ParseInLocation(time.DateOnly, s.StartDate, loc)
				t = first.Add(-time.Minute)
			}
			next, e := parsed.Next(t.In(loc))
			if e != nil || s.ExpiresAt > 0 && next.UnixMilli() > s.ExpiresAt || s.EndDate != "" && next.Format(time.DateOnly) > s.EndDate {
				return time.Time{}
			}
			return next
		}
	}
	clock, _ := time.Parse("15:04", s.Clock)
	if g := s.intervalGrid(loc, clock); g.step > 0 {
		return g.next
	}
	return func(t time.Time) time.Time { return s.nextAfter(t, loc, clock) }
}

func (s Spec) nextAfter(t time.Time, loc *time.Location, clock time.Time) time.Time {
	day := t.In(loc)
	// Start at the first eligible civil date even when it lies beyond the normal two-week search.
	if s.StartDate != "" && day.Format(time.DateOnly) < s.StartDate {
		first, err := time.ParseInLocation(time.DateOnly, s.StartDate, loc)
		if err != nil {
			return time.Time{}
		}
		day = first
	}
	for i := 0; i < 15; i++ {
		d := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, i)
		w := d.Weekday()
		if s.Rule != "daily" && !(s.Rule == "weekdays" && w >= time.Monday && w <= time.Friday) && s.Rule != fmt.Sprint(int(w)) {
			continue
		}
		if s.EndDate != "" && d.Format(time.DateOnly) > s.EndDate {
			return time.Time{}
		}
		v := time.Date(d.Year(), d.Month(), d.Day(), clock.Hour(), clock.Minute(), 0, 0, loc)
		if v.Hour() != clock.Hour() || v.Minute() != clock.Minute() {
			continue
		}
		_, old := v.Add(-4 * time.Hour).Zone()
		_, offset := v.Zone()
		if old > offset {
			earlier := v.Add(-time.Duration(old-offset) * time.Second)
			if earlier.Hour() == v.Hour() && earlier.Minute() == v.Minute() {
				v = earlier
			}
		}
		if v.After(t) {
			if s.ExpiresAt > 0 && v.UnixMilli() > s.ExpiresAt {
				return time.Time{}
			}
			return v
		}
	}
	return time.Time{}
}

// NextMillis uses the same no-occurrence marker as paused plans.
func (s Spec) NextMillis(t time.Time) int64 {
	if next := s.NextAfter(t); !next.IsZero() {
		return next.UnixMilli()
	}
	return 0
}

func Open(dir, owner string) (*Store, error) {
	return OpenWithDeviceZone(dir, owner, nil)
}

func OpenWithDeviceZone(dir, owner string, deviceZone func() string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "schedules.sqlite")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = file.Close(); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	fail := func(e error) (*Store, error) { db.Close(); return nil, e }
	if _, err = db.Exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON"); err != nil {
		return fail(err)
	}
	var v int
	if err = db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return fail(err)
	}
	if v > 2 {
		return fail(errors.New("schedule_version_unsupported"))
	}
	tx, err := db.Begin()
	if err != nil {
		return fail(err)
	}
	defer tx.Rollback()
	_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS identity(owner TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,spec TEXT NOT NULL,revision INTEGER NOT NULL,enabled INTEGER NOT NULL,next INTEGER NOT NULL,deleted INTEGER DEFAULT 0); CREATE INDEX IF NOT EXISTS due ON plans(enabled,deleted,next); CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,plan TEXT NOT NULL REFERENCES plans(id),spec TEXT NOT NULL,due INTEGER NOT NULL,started INTEGER DEFAULT 0,status TEXT NOT NULL,session TEXT DEFAULT '',detail TEXT DEFAULT '',manual INTEGER NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS occurrence ON runs(plan,due) WHERE manual=0; CREATE INDEX IF NOT EXISTS recent ON runs(plan,due DESC)`)
	if err == nil && v < 2 {
		_, err = tx.Exec("DROP INDEX IF EXISTS active; CREATE UNIQUE INDEX executing ON runs(plan) WHERE status='running'; PRAGMA user_version=2")
	}
	if err == nil {
		var o string
		err = tx.QueryRow("SELECT owner FROM identity LIMIT 1").Scan(&o)
		if errors.Is(err, sql.ErrNoRows) {
			_, err = tx.Exec("INSERT INTO identity VALUES(?)", owner)
		} else if err == nil && o != owner {
			err = errors.New("schedule_owner_mismatch")
		}
	}
	if err == nil {
		_, err = tx.Exec("CREATE TABLE IF NOT EXISTS run_messages(run TEXT PRIMARY KEY REFERENCES runs(id), message TEXT NOT NULL); CREATE INDEX IF NOT EXISTS week_due ON runs(due)")
	}
	if err == nil {
		_, err = tx.Exec("CREATE TABLE IF NOT EXISTS plan_attachments(plan TEXT NOT NULL, uri TEXT NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(plan,uri))")
	}
	if err == nil {
		_, err = tx.Exec("CREATE TABLE IF NOT EXISTS removed_runs(run TEXT PRIMARY KEY REFERENCES runs(id))")
	}
	if err == nil {
		_, err = tx.Exec("CREATE TABLE IF NOT EXISTS busy_chat_runs(run TEXT PRIMARY KEY REFERENCES runs(id),retry_at INTEGER NOT NULL)")
	}
	if err == nil {
		_, err = tx.Exec("CREATE INDEX IF NOT EXISTS run_sessions ON runs(session) WHERE session<>''")
	}
	if err == nil {
		_, err = tx.Exec("CREATE INDEX IF NOT EXISTS unresolved_runs ON runs(id) WHERE status='unknown'")
	}
	if err == nil {
		// 状态纠正和待发提醒同时提交。工作台可能比运行时晚启动。
		_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS recovered_notices(run TEXT PRIMARY KEY REFERENCES runs(id));
CREATE TRIGGER IF NOT EXISTS queue_recovered_notice AFTER UPDATE OF status ON runs
WHEN OLD.status='unknown' AND NEW.status='failed' AND NEW.detail='adaptive_decision_missing'
 AND json_extract(NEW.spec,'$.notice') IN ('all','important')
BEGIN INSERT OR IGNORE INTO recovered_notices(run) VALUES (NEW.id); END`)
	}
	if err == nil {
		_, err = tx.Exec("UPDATE runs SET status='unknown',detail='interrupted' WHERE status='running'")
	}
	if err == nil {
		// Older versions persisted the Unix timestamp of Go's zero time for exhausted plans.
		_, err = tx.Exec("UPDATE plans SET next=0 WHERE next=?", time.Time{}.UnixMilli())
	}
	if err != nil {
		tx.Rollback()
		return fail(err)
	}
	if err = tx.Commit(); err != nil {
		return fail(err)
	}
	return &Store{db: db, deviceZone: deviceZone}, nil
}
func (s *Store) Close() error { return s.db.Close() }

// Review requires explicit confirmation that an uncertain run stopped; it never queues a replay.
func (s *Store) Review(id string) error {
	r, err := s.db.Exec("UPDATE runs SET status='reviewed' WHERE id=? AND status IN ('unknown','reviewed')", id)
	if err != nil {
		return err
	}
	n, _ := r.RowsAffected()
	if n != 1 {
		return Conflict
	}
	return nil
}
func (s *Store) Save(id string, rev int, spec Spec, on bool, now time.Time) error {
	return s.save(id, rev, spec, on, now, attachmentSource, nil)
}

func (s *Store) save(id string, rev int, spec Spec, on bool, now time.Time, read AttachmentReader, source *CopySource) error {
	if _, err := uuid.Parse(id); err != nil || !spec.Valid() {
		return errors.New("invalid_schedule")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var next int64
	var keepTiming bool
	if read == nil {
		read = attachmentSource
	}
	if source != nil {
		if rev != 0 || source.ID == id || source.Revision <= 0 {
			return Conflict
		}
		if err := source.validate(tx); err != nil {
			return err
		}
	}
	spec = s.localPlan(Plan{Spec: spec}).Spec
	if rev != 0 {
		prev, e := plan(tx.QueryRow("SELECT id,spec,revision,enabled,next FROM plans WHERE id=? AND deleted=0", id))
		if errors.Is(e, sql.ErrNoRows) || (e == nil && prev.Revision != rev) {
			return Conflict
		}
		if e != nil {
			return e
		}
		pendingZone := prev.Zone
		prev = s.localPlan(prev)
		keepTiming = prev.Enabled && on && prev.Rule == spec.Rule && prev.Clock == spec.Clock && prev.EndClock == spec.EndClock && prev.Zone == spec.Zone && prev.followsDevice() == spec.followsDevice() && prev.StartDate == spec.StartDate && prev.EndDate == spec.EndDate
		keepTiming = keepTiming && prev.At == spec.At && prev.ExpiresAt == spec.ExpiresAt
		if prev.OriginSession != spec.OriginSession || prev.RunMode != spec.RunMode {
			return Conflict
		}
		if keepTiming {
			// 到点和登记之间仍可能发生编辑，不能把尚未领取的时刻推到明天。
			next = prev.Next
			spec.Zone = pendingZone
		}
	}
	if on {
		if !keepTiming {
			next = spec.NextMillis(now)
		}
		if next == 0 {
			return NoFutureRun
		}
	}
	spec.Attachments, err = snapshotAttachments(tx, id, spec.Attachments, read, source)
	if err != nil {
		return err
	}
	raw, _ := json.Marshal(spec)
	var res sql.Result
	if rev == 0 {
		res, err = tx.Exec("INSERT OR IGNORE INTO plans(id,spec,enabled,next,revision) VALUES(?,?,?,?,1)", id, string(raw), on, next)
	} else {
		res, err = tx.Exec("UPDATE plans SET spec=?,enabled=?,next=?,revision=revision+1 WHERE id=? AND revision=? AND deleted=0", string(raw), on, next, id, rev)
	}
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return Conflict
	}
	if rev != 0 && !keepTiming {
		if _, err = tx.Exec("UPDATE runs SET status='cancelled' WHERE plan=? AND status='queued' AND manual=0", id); err != nil {
			return err
		}
	}
	if err = pruneAttachments(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Store) Remove(id string, rev int) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE plans SET deleted=1,enabled=0,next=0,revision=revision+1 WHERE id=? AND revision=? AND deleted=0", id, rev)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return Conflict
	}
	if _, err = tx.Exec("UPDATE runs SET status='cancelled' WHERE plan=? AND status='queued'", id); err != nil {
		return err
	}
	if err = pruneAttachments(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}

type scanner interface{ Scan(...any) error }

func plan(row scanner) (Plan, error) {
	var p Plan
	var data string
	err := row.Scan(&p.ID, &data, &p.Revision, &p.Enabled, &p.Next)
	if err == nil {
		err = json.Unmarshal([]byte(data), &p.Spec)
		if err == nil && !p.Valid() {
			err = errors.New("invalid_saved_plan")
		}
	}
	return p, err
}
func (s *Store) Plan(id string) (Plan, error) {
	p, err := plan(s.db.QueryRow("SELECT id,spec,revision,enabled,next FROM plans WHERE deleted=0 AND id=?", id))
	return s.localPlan(p), err
}

func (s *Store) AdaptiveRun(id, sid string) (Run, error) {
	return run(s.db.QueryRow("SELECT "+runCols+" FROM runs WHERE id=? AND session=? AND status='running' AND json_extract(spec,'$.rule')='adaptive'", id, sid))
}
func (s *Store) Plans() ([]Plan, error) {
	rows, err := s.db.Query("SELECT id,spec,revision,enabled,next FROM plans WHERE deleted=0 ORDER BY rowid DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Plan{}
	for rows.Next() {
		p, e := plan(rows)
		if e != nil {
			return nil, e
		}
		out = append(out, s.localPlan(p))
	}
	return out, rows.Err()
}

const terminalRun = "status IN ('completed','failed','interrupted','cancelled','missed','skipped','reviewed')"
const removedRun = "EXISTS (SELECT 1 FROM removed_runs WHERE run=runs.id)"
const visibleRun = "plan IN (SELECT id FROM plans WHERE deleted=0) AND NOT " + removedRun
const runCols = "id,plan,spec,due,started,status,session,detail,manual," + terminalRun

// 仅从用户历史中移除；原始回执继续用于请求去重和复用会话。
func (s *Store) RemoveRun(planID, id string) error {
	var key string
	err := s.db.QueryRow("INSERT INTO removed_runs(run) SELECT id FROM runs WHERE plan=? AND id=? AND "+terminalRun+" ON CONFLICT(run) DO UPDATE SET run=excluded.run RETURNING run", planID, id).Scan(&key)
	if errors.Is(err, sql.ErrNoRows) {
		return Conflict
	}
	return err
}

func run(row scanner, extra ...any) (Run, error) {
	var v Run
	var raw string
	cols := []any{&v.ID, &v.Plan, &raw, &v.Due, &v.Started, &v.Status, &v.Session, &v.Detail, &v.Manual, &v.Removable}
	err := row.Scan(append(cols, extra...)...)
	if err == nil {
		var snapshot struct {
			Spec
			MissedCount int `json:"missedCount"`
		}
		err = json.Unmarshal([]byte(raw), &snapshot)
		v.Spec, v.MissedCount = snapshot.Spec, snapshot.MissedCount
		v.Name = v.Spec.Name
		v.Color = v.Spec.Color
	}
	return v, err
}
func (s *Store) Runs(id string) ([]Run, error) {
	return s.RecentRuns(id, false)
}

// 领取任务时就会写 started；运行中须以引擎确认的本轮消息为准。
const notStarted = `(status IN ('queued','missed','cancelled','skipped') OR
	(status='running' AND NOT EXISTS (SELECT 1 FROM run_messages WHERE run=runs.id)) OR
	(status='failed' AND detail IN ('account_unavailable','project_unavailable','model_unavailable',
	'session_unavailable','session_creation_failed','schedule_attachment_unavailable','input_not_sent')))`

func (s *Store) RecentRuns(id string, historyOnly bool) ([]Run, error) {
	const scope = `(?1='' OR plan=?1) AND ` + visibleRun
	rows, err := s.db.Query(`WITH recent AS (SELECT rowid FROM runs WHERE `+scope+` AND status<>'unknown' AND (NOT ?2 OR NOT `+notStarted+`) ORDER BY due DESC,rowid DESC LIMIT 100)
	SELECT `+runCols+`,`+notStarted+` FROM runs WHERE rowid IN (SELECT rowid FROM recent UNION ALL SELECT rowid FROM runs WHERE status='unknown' AND `+scope+`)
	ORDER BY (status='unknown') DESC,due DESC,rowid DESC`, id, historyOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		var pending bool
		v, e := run(rows, &pending)
		v.NotStarted = pending
		if e != nil {
			return nil, e
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Store) Manual(id, key string, now time.Time) error {
	if _, err := uuid.Parse(key); err != nil {
		return errors.New("invalid_request_id")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`INSERT OR IGNORE INTO runs(id,plan,spec,due,status,manual)
		SELECT ?1,id,spec,?2,'queued',1 FROM plans
		WHERE id=?3 AND deleted=0 AND json_extract(spec,'$.rule')<>'adaptive'
		AND NOT EXISTS(SELECT 1 FROM runs WHERE plan=?3 AND status='unknown')`, key, now.UnixMilli(), id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 1 {
		return tx.Commit()
	}
	// 同一快照中区分回执重试、待核查和已删除计划。
	var receipt, blocked bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM runs WHERE id=?1 AND plan=?2 AND manual=1),
		EXISTS(SELECT 1 FROM runs JOIN plans ON runs.plan=plans.id
		WHERE plan=?2 AND plans.deleted=0 AND status='unknown')`, key, id).Scan(&receipt, &blocked)
	if err != nil {
		return err
	}
	if receipt {
		return nil
	}
	if blocked {
		return ReviewRequired
	}
	return Conflict
}

// Each short transaction advances the cursor together with its durable occurrence.
func (s *Store) Register(now time.Time) error { return s.RegisterWithResults(now, nil, nil) }

// 收集本次真正改变的行，忽略重复登记；只在事务已经提交后交给在线页面。
func terminalChanges(tx *sql.Tx, out *[]Run, query string, args ...any) error {
	rows, err := tx.Query(query+" RETURNING "+runCols, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		r, err := run(rows)
		if err != nil {
			return err
		}
		*out = append(*out, r)
	}
	return rows.Err()
}

func (s *Store) RegisterWithResults(now time.Time, recheck func(plan string), publish func(Run)) error {
	emit := func(rows []Run) {
		if publish != nil {
			for _, r := range rows {
				publish(r)
			}
		}
	}
	// 领取前已过期的定时登记不能在几天后的重启中抢占最新一轮。
	expiry, err := s.db.Begin()
	if err != nil {
		return err
	}
	var expired []Run
	if err = terminalChanges(expiry, &expired, "UPDATE runs SET status='missed',detail='offline',spec=json_set(spec,'$.missedCount',1) WHERE status='queued' AND manual=0 AND due<?", now.Add(-24*time.Hour).UnixMilli()); err != nil {
		expiry.Rollback()
		return err
	}
	if err = expiry.Commit(); err != nil {
		return err
	}
	emit(expired)
	checked := map[string]bool{}
	for i := 0; i < 32; i++ {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		p, err := plan(tx.QueryRow("SELECT id,spec,revision,enabled,next FROM plans WHERE deleted=0 AND enabled=1 AND next>0 AND next<=? ORDER BY next LIMIT 1", now.UnixMilli()))
		if errors.Is(err, sql.ErrNoRows) {
			tx.Rollback()
			return nil
		}
		if err != nil {
			tx.Rollback()
			return err
		}
		storedZone := p.Zone
		p = s.localPlan(p)
		raw, _ := json.Marshal(p.Spec)
		var terminal []Run
		due := time.UnixMilli(p.Next)
		// 按计划时区逐期计数，不把周末、夏令时跳过的分钟或有效期外的日期算进去。
		loc, _ := time.LoadLocation(p.Zone)
		clock, _ := time.Parse("15:04", p.Clock)
		count := 1
		var future time.Time
		if g := p.intervalGrid(loc, clock); g.step > 0 {
			due, count, future = g.advance(due, now)
		} else {
			next := p.nextOccurrence()
			future = next(due)
			for !future.IsZero() && !future.After(now) {
				due, count = future, count+1
				future = next(due)
			}
		}
		var next int64
		if !future.IsZero() {
			next = future.UnixMilli()
		}
		runSpec, runRaw := p.Spec, raw
		if count == 1 && storedZone != p.Zone && p.EndClock != "" {
			// 已经排好的那一期也保留其原执行窗口，避免到点却被新时区判为过期。
			runSpec.Zone = storedZone
			runRaw, _ = json.Marshal(runSpec)
		}
		eligible := now.Sub(due) <= 24*time.Hour && runSpec.allowsLateStart(now, due)
		missed := count
		if eligible {
			missed--
		}
		if missed > 0 {
			err = terminalChanges(tx, &terminal, "INSERT OR IGNORE INTO runs(id,plan,spec,due,status,detail,manual) VALUES(?,?,json_set(?,'$.missedCount',?),?,'missed','offline',0)", uuid.NewString(), p.ID, string(raw), missed, p.Next)
		}
		var blocker string
		// 新一轮已到点，未领取的旧定时登记由最新一轮替代。手动、已领取和待核查的记录不动。
		if err == nil && eligible {
			err = terminalChanges(tx, &terminal, "UPDATE runs SET status='missed',detail='offline',spec=json_set(spec,'$.missedCount',1) WHERE plan=? AND manual=0 AND status='queued' AND due<?", p.ID, due.UnixMilli())
		}
		if err == nil && eligible {
			err = tx.QueryRow(`SELECT COALESCE((SELECT status FROM runs WHERE plan=? AND status IN ('queued','running','unknown') ORDER BY (status='unknown') LIMIT 1),'')`, p.ID).Scan(&blocker)
		}
		if err == nil && blocker == "unknown" && recheck != nil && !checked[p.ID] {
			// 读取会话历史时不占计划库写锁。重进事务后重新核对排期与并发占用。
			if err = tx.Rollback(); err != nil {
				return err
			}
			checked[p.ID] = true
			recheck(p.ID)
			i-- // 本次没有提交，不占 32 个计划的登记额度。
			continue
		}
		if err == nil && eligible {
			const insert = "INSERT OR IGNORE INTO runs(id,plan,spec,due,status,manual) VALUES(?,?,?,?,?,0)"
			if blocker == "" {
				_, err = tx.Exec(insert, uuid.NewString(), p.ID, string(runRaw), due.UnixMilli(), "queued")
			} else {
				err = terminalChanges(tx, &terminal, insert, uuid.NewString(), p.ID, string(runRaw), due.UnixMilli(), "skipped")
			}
		}
		if err == nil {
			if p.Zone != storedZone {
				// 保存续排采用的规则快照，与本轮回执一起提交；已有到期游标不是从新时区推算的。
				_, err = tx.Exec("UPDATE plans SET next=?,spec=? WHERE id=?", next, string(raw), p.ID)
			} else {
				_, err = tx.Exec("UPDATE plans SET next=? WHERE id=?", next, p.ID)
			}
		}
		if err != nil {
			tx.Rollback()
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
		emit(terminal)
	}
	return nil
}
func (s *Store) Claim(ctx context.Context, now time.Time) (Run, error) {
	// Register 每次最多处理 32 个计划；不要抢走尚未轮到登记最新一期的旧任务。
	for {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return Run{}, err
		}
		r, err := run(tx.QueryRowContext(ctx, `UPDATE runs SET status='running',started=?1 WHERE id=(SELECT id FROM runs WHERE status='queued'
		AND NOT EXISTS (SELECT 1 FROM busy_chat_runs b WHERE b.run=runs.id AND b.retry_at>?1)
		AND (manual=1 OR NOT EXISTS (SELECT 1 FROM plans WHERE plans.id=runs.plan AND plans.next>runs.due AND plans.next<=?1))
			AND NOT EXISTS (SELECT 1 FROM runs executing WHERE executing.plan=runs.plan AND executing.status IN ('running','unknown'))
		ORDER BY due,rowid LIMIT 1) AND status='queued' RETURNING `+runCols, now.UnixMilli()))
		if err != nil {
			tx.Rollback()
			return Run{}, err
		}
		if r.Manual || r.Spec.allowsLateStart(now, time.UnixMilli(r.Due)) {
			if r.Spec.OriginSession != "" {
				if _, err = tx.Exec("DELETE FROM busy_chat_runs WHERE run=?", r.ID); err != nil {
					tx.Rollback()
					return Run{}, err
				}
			}
			return r, tx.Commit()
		}
		if _, err = tx.ExecContext(ctx, "UPDATE runs SET status='missed',started=0,detail='offline',spec=json_set(spec,'$.missedCount',1) WHERE id=?", r.ID); err != nil {
			tx.Rollback()
			return Run{}, err
		}
		if err = tx.Commit(); err != nil {
			return Run{}, err
		}
	}
}

// 只有明确未提交给引擎的忙碌拒绝可以重排。删除、改期或暂停不能被晚到的回执撤销。
func (s *Store) RetryBusyChat(id string, now time.Time) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE runs SET status='queued',started=0,session='' WHERE id=? AND status='running' AND manual=0 AND due>=? AND EXISTS (SELECT 1 FROM plans p WHERE p.id=runs.plan AND p.deleted=0 AND p.enabled=1 AND (p.spec=runs.spec OR (json_extract(p.spec,'$.followDeviceZone')=1 AND json_remove(p.spec,'$.zone')=json_remove(runs.spec,'$.zone'))))`, id, now.Add(-24*time.Hour).UnixMilli())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if n != 1 || err != nil {
		return false, err
	}
	if _, err = tx.Exec("INSERT OR REPLACE INTO busy_chat_runs VALUES(?,?)", id, now.Add(5*time.Second).UnixMilli()); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func (s Spec) allowsLateStart(now, due time.Time) bool {
	if s.EndClock == "" {
		return true
	}
	loc, err := time.LoadLocation(s.Zone)
	if err != nil {
		return false
	}
	local := now.In(loc)
	clock := local.Format("15:04")
	return local.Format(time.DateOnly) == due.In(loc).Format(time.DateOnly) && clock >= s.Clock && clock <= s.EndClock
}
func (s *Store) Bind(runID, session string) error {
	r, err := s.db.Exec("UPDATE runs SET session=? WHERE id=? AND status='running'", session, runID)
	if err != nil {
		return err
	}
	n, _ := r.RowsAffected()
	if n != 1 {
		return Conflict
	}
	return nil
}
func (s *Store) LastSession(planID string) (string, error) {
	var id string
	err := s.db.QueryRow("SELECT session FROM runs WHERE plan=? AND manual=0 AND session<>'' AND status='completed' ORDER BY started DESC LIMIT 1", planID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

type SessionPlan struct {
	ID, Run string
	Latest  bool
}

// SessionPlans 仅从当前会话列表选择最近入口；已预留但未建成的编号不占用名额。
func (s *Store) SessionPlans(available map[string]bool) (map[string]SessionPlan, error) {
	// 回到来源聊天的提醒不应把普通聊天归为自动创建的计划会话。
	rows, err := s.db.Query(`SELECT r.session, r.plan, r.id, p.deleted=0 AND hidden.run IS NULL
		FROM runs r JOIN plans p ON p.id=r.plan
		LEFT JOIN removed_runs hidden ON hidden.run=r.id
		WHERE r.session<>'' AND r.session<>COALESCE(json_extract(r.spec,'$.originSession'),'')
		ORDER BY r.started DESC, r.rowid DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	plans := make(map[string]SessionPlan)
	seen := make(map[string]bool)
	for rows.Next() {
		var id string
		var plan SessionPlan
		var visible bool
		if err := rows.Scan(&id, &plan.ID, &plan.Run, &visible); err != nil {
			return nil, err
		}
		if !available[id] {
			continue
		}
		if !visible {
			if _, ok := plans[id]; !ok {
				plans[id] = SessionPlan{}
			}
			continue
		}
		if plans[id].Run == "" {
			plan.Latest = !seen[plan.ID]
			plans[id] = plan
		}
		seen[plan.ID] = true
	}
	return plans, rows.Err()
}
func (s *Store) Finish(id, status, detail string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var plan string
	err = tx.QueryRow("UPDATE runs SET status=?,detail=? WHERE id=? AND status='running' RETURNING plan", status, detail, id).Scan(&plan)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = pruneAttachments(tx, plan); err != nil {
		return err
	}
	return tx.Commit()
}
