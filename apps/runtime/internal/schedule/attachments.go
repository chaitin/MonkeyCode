package schedule

import (
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type Attachment struct {
	Name    string       `json:"name"`
	URI     string       `json:"uri"`
	Preview *cardPreview `json:"preview,omitempty"`
}

const maxAttachmentBytes = 64 << 20
const attachmentPrefix = "schedule-attachment:"

//go:embed onboarding/*/*
var onboardingSamples embed.FS

var onboardingNames = map[string]string{
	"zh/checklist": "入职首日清单.md", "zh/accounts": "账号开通指南.md", "zh/training": "首周培训安排.csv",
	"en/checklist": "First-day checklist.md", "en/accounts": "Account setup guide.md", "en/training": "First-week training.csv",
}

func attachmentSource(ref Attachment, remaining int64) ([]byte, error) {
	if key, sample := strings.CutPrefix(ref.URI, "schedule-sample:"); sample {
		name, ok := onboardingNames[key]
		if !ok || name != ref.Name {
			return nil, ErrAttachment
		}
		lang, _, _ := strings.Cut(key, "/")
		return onboardingSamples.ReadFile("onboarding/" + lang + "/" + name)
	}
	path, err := store.FileURLToPath(ref.URI)
	if !strings.HasPrefix(ref.URI, "file:") || err != nil || !filepath.IsAbs(path) {
		return nil, ErrAttachment
	}
	return readSnapshot(path, remaining)
}

var ErrAttachment = errors.New("schedule_attachment_unavailable")
var ErrAttachmentLimit = errors.New("schedule_attachment_limit")

// Save bytes once, not once per occurrence. Runs only snapshot the immutable references.
type AttachmentReader func(Attachment, int64) ([]byte, error)

// 聊天工具没有系统文件选择器的授权。通过目录句柄打开，禁止符号链接跳出会话工作区。
func WorkspaceAttachmentReader(cwd string) AttachmentReader {
	return func(ref Attachment, remaining int64) ([]byte, error) {
		path, ok := strings.CutPrefix(ref.URI, "workspace:")
		if !ok || !filepath.IsLocal(path) || cwd == "" {
			return nil, ErrAttachment
		}
		root, err := os.OpenRoot(cwd)
		if err != nil {
			return nil, ErrAttachment
		}
		defer root.Close()
		info, err := root.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			return nil, ErrAttachment
		}
		f, err := root.Open(path)
		if err != nil {
			return nil, ErrAttachment
		}
		defer f.Close()
		return readSnapshotFile(f, remaining)
	}
}

func snapshotAttachments(tx *sql.Tx, plan string, files []Attachment, read AttachmentReader) ([]Attachment, error) {
	if len(files) > 16 {
		return nil, ErrAttachmentLimit
	}
	var result []Attachment
	var total int64
	for i, f := range files {
		// Generate display content from the saved bytes, never trust a client-provided image URL.
		f.Preview = nil
		if strings.TrimSpace(f.Name) == "" || len(f.Name) > 1024 || strings.IndexFunc(f.Name, unicode.IsControl) >= 0 || strings.ContainsAny(f.Name, `/\`) {
			return nil, ErrAttachment
		}
		var size int64
		switch {
		case strings.HasPrefix(f.URI, attachmentPrefix):
			if err := tx.QueryRow("SELECT length(content) FROM plan_attachments WHERE plan=? AND uri=? AND name=?", plan, f.URI, f.Name).Scan(&size); err != nil {
				return nil, ErrAttachment
			}
			if limit := previewByteLimit(f.Name); i == 0 && limit > 0 && (limit == 512 || size <= int64(limit)) {
				var sample []byte
				if err := tx.QueryRow("SELECT substr(content,1,?) FROM plan_attachments WHERE plan=? AND uri=? AND name=?", limit, plan, f.URI, f.Name).Scan(&sample); err != nil {
					return nil, err
				}
				f.Preview = makeCardPreview(f.Name, sample)
			}
		default:
			content, err := read(f, maxAttachmentBytes-total)
			if err != nil {
				return nil, err
			}
			size = int64(len(content))
			if i == 0 {
				f.Preview = makeCardPreview(f.Name, content)
			}
			digest := sha256.Sum256(content)
			f.URI = attachmentPrefix + uuid.NewString()
			if _, err = tx.Exec("INSERT INTO plan_attachments(plan,uri,name,sha256,content) VALUES(?,?,?,?,?)", plan, f.URI, f.Name, hex.EncodeToString(digest[:]), content); err != nil {
				return nil, err
			}
		}
		total += size
		if total > maxAttachmentBytes {
			return nil, ErrAttachmentLimit
		}
		result = append(result, f)
	}
	return result, nil
}

func readSnapshot(path string, remaining int64) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, ErrAttachment
	}
	if info.Size() > remaining {
		return nil, ErrAttachmentLimit
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, ErrAttachment
	}
	defer f.Close()
	return readSnapshotFile(f, remaining)
}

func readSnapshotFile(f *os.File, remaining int64) ([]byte, error) {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, ErrAttachment
	}
	data, err := io.ReadAll(io.LimitReader(f, remaining+1))
	if err != nil {
		return nil, ErrAttachment
	}
	if int64(len(data)) > remaining {
		return nil, ErrAttachmentLimit
	}
	return data, nil
}

func (s *Store) AttachmentContent(plan string, ref Attachment) (data []byte, digest string, err error) {
	err = s.db.QueryRow("SELECT content,sha256 FROM plan_attachments WHERE plan=? AND uri=? AND name=?", plan, ref.URI, ref.Name).Scan(&data, &digest)
	return
}

// Detail-only: keep additional thumbnails out of plan lists and run snapshots.
func (s *Store) DetailImagePreviews(id string) (map[string]string, error) {
	p, err := s.Plan(id)
	if err != nil {
		return nil, err
	}
	images := make(map[string]string)
	for _, f := range p.Attachments {
		limit := previewByteLimit(f.Name)
		if limit <= 512 || f.Preview != nil {
			continue
		}
		var data []byte
		err := s.db.QueryRow("SELECT content FROM plan_attachments WHERE plan=? AND uri=? AND name=? AND length(content)<=?", id, f.URI, f.Name, limit).Scan(&data)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if preview := makeCardPreview(f.Name, data); preview != nil {
			images[f.URI] = preview.Image
		}
	}
	return images, nil
}

// A running turn may still be preparing input after the plan is edited or deleted.
func pruneAttachments(tx *sql.Tx, plan string) error {
	_, err := tx.Exec(`DELETE FROM plan_attachments WHERE plan=?1 AND uri NOT IN (
 SELECT json_extract(f.value,'$.uri') FROM plans p,json_each(p.spec,'$.attachments') f WHERE p.id=?1 AND p.deleted=0
 UNION ALL SELECT json_extract(f.value,'$.uri') FROM runs r,json_each(r.spec,'$.attachments') f WHERE r.plan=?1 AND r.status IN ('running','queued'))`, plan)
	return err
}
