// [INPUT]: 依赖设备身份、UUID、文件摘要和可确认落盘。
// [OUTPUT]: 定义上传槽位、限额、错误及持久记录校验。
// [POS]: 远程附件的恢复边界；客户端文件路径不进入记录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

const (
	MaxFileBytes           int64 = 64 << 20
	MaxChunkBytes          int64 = 1 << 20
	MaxDesignImportBytes   int64 = 30 << 20
	MaxDesignExportBytes   int64 = 16 << 30
	MaxDesignReservedBytes int64 = 2 * MaxDesignExportBytes
	MaxReservedBytes       int64 = 512 << 20
	MaxSlots                     = 128
	SlotTTL                      = 24 * time.Hour
	maxRecordBytes               = 16 << 10
)

var (
	ErrInvalid     = errors.New("invalid_upload")
	ErrNotFound    = errors.New("upload_not_found")
	ErrConflict    = errors.New("upload_conflict")
	ErrOffset      = errors.New("upload_offset_mismatch")
	ErrIncomplete  = errors.New("upload_incomplete")
	ErrDigest      = errors.New("upload_digest_mismatch")
	ErrExpired     = errors.New("upload_expired")
	ErrQuota       = errors.New("upload_quota_exceeded")
	ErrBusy        = errors.New("upload_busy")
	ErrUnavailable = errors.New("upload_unavailable")
	ErrTooLarge    = errors.New("upload_too_large")
	digestPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	sessionPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
	fileExtension  = regexp.MustCompile(`^\.[a-zA-Z0-9]{1,15}$`)
)

type Request struct {
	Purpose   string `json:"purpose,omitempty"`
	UploadID  string `json:"uploadId"`
	SessionID string `json:"sessionId"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
}

type Snapshot struct {
	Request
	Target    device.Identity `json:"target"`
	Offset    int64           `json:"offset"`
	State     string          `json:"state"`
	ExpiresAt time.Time       `json:"expiresAt"`
	FileRef   *device.FileRef `json:"fileRef,omitempty"`
}

type record struct {
	Version int `json:"version"`
	Snapshot
	Workspace string `json:"workspace"`
}

func validID(id string) bool {
	value, err := uuid.Parse(id)
	return err == nil && value.String() == id
}

// FileLimit 的负值使未知用途在创建和重启恢复时均被拒绝。
func FileLimit(purpose string) int64 {
	switch purpose {
	case "":
		return MaxFileBytes
	case "design-import":
		return MaxDesignImportBytes
	case "design-export":
		return MaxDesignExportBytes
	default:
		return -1
	}
}

func validRequest(r Request) bool {
	if !validID(r.UploadID) || !sessionPattern.MatchString(r.SessionID) || r.Size < 0 || r.Size > FileLimit(r.Purpose) || !digestPattern.MatchString(r.SHA256) {
		return false
	}
	if r.Name == "" || len(r.Name) > 1024 || !utf8.ValidString(r.Name) || utf8.RuneCountInString(r.Name) > 255 || strings.ContainsAny(r.Name, `/\`) {
		return false
	}
	for _, ch := range r.Name {
		if unicode.IsControl(ch) {
			return false
		}
	}
	return r.Name != "." && r.Name != ".."
}

func finalPath(r Request) string {
	ext := filepath.Ext(r.Name)
	if !fileExtension.MatchString(ext) {
		ext = ""
	}
	return ".monkeyai/uploads/upload-" + r.UploadID + "/content" + ext
}

func readRecord(path string) (record, error) {
	var r record
	f, err := os.Open(path)
	if err != nil {
		return r, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxRecordBytes+1))
	if err != nil {
		return r, err
	}
	if len(data) > maxRecordBytes || json.Unmarshal(data, &r) != nil {
		return r, ErrInvalid
	}
	target, err := r.Target.Normalized()
	if err != nil || target != r.Target || r.Version != 1 || !validRequest(r.Request) || !filepath.IsAbs(r.Workspace) || r.ExpiresAt.IsZero() || r.Offset < 0 || r.Offset > r.Size {
		return r, ErrInvalid
	}
	switch r.State {
	case "uploading":
		if r.FileRef != nil {
			return r, ErrInvalid
		}
	case "completed":
		expected := device.FileRef{Identity: r.Target, SessionID: r.SessionID, Path: finalPath(r.Request)}
		if r.Offset != r.Size || r.FileRef == nil || *r.FileRef != expected {
			return r, ErrInvalid
		}
	case "cancelled":
	default:
		return r, ErrInvalid
	}
	return r, nil
}

func (s *Service) save(r record) error {
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	return s.writeFile(filepath.Join(s.root, r.UploadID, "slot.json"), data)
}

// 快照不共享可变指针，调用方不能修改槽位的文件引用。
func snapshot(r record) Snapshot {
	out := r.Snapshot
	if r.FileRef != nil {
		ref := *r.FileRef
		out.FileRef = &ref
	}
	return out
}

var durableWrite = store.WriteDurable
