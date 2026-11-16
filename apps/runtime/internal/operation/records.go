// [INPUT]: 依赖设备身份、JSON-RPC 错误和服务注入的可确认原子落盘。
// [OUTPUT]: 定义操作记录、请求摘要和有界记录读写。
// [POS]: 执行设备的操作日志；不保存请求正文，不依赖客户端连接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package operation

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

type State string

const (
	Accepted       State = "accepted"
	Running        State = "running"
	Completed      State = "completed"
	Failed         State = "failed"
	Unknown        State = "outcome_unknown"
	maxRecordBytes       = 2 << 20
)

var (
	idPattern      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	sessionPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
	digestPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	ErrUnknown     = errors.New("outcome_unknown")
)

// Request 的目标来自已验证身份，摘要由 runtime 从实际参数计算。
type Request struct {
	OperationID string          `json:"operationId"`
	Method      string          `json:"method"`
	Target      device.Identity `json:"target"`
	Digest      string          `json:"requestDigest"`
	Permissions string          `json:"permissions,omitempty"`
}

type Record struct {
	Version int `json:"version"`
	Request
	State           State           `json:"state"`
	SessionID       string          `json:"sessionId,omitempty"`
	ClientMessageID string          `json:"clientMessageId,omitempty"`
	AcceptedAt      string          `json:"acceptedAt"`
	UpdatedAt       string          `json:"updatedAt"`
	Result          json.RawMessage `json:"result,omitempty"`
	Error           *jsonrpc.Error  `json:"error,omitempty"`
}

func NormalizeID(value string) (string, error) {
	if !idPattern.MatchString(value) {
		return "", jsonrpc.InvalidParams("invalid_operationId")
	}
	return strings.ToLower(value), nil
}

// Digest 在 Go 解码后计算：对象键顺序不影响摘要，数组顺序仍有业务含义。
func Digest(value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

func normalizeRequest(value Request, owner string) (Request, error) {
	var err error
	value.OperationID, err = NormalizeID(value.OperationID)
	if err != nil {
		return Request{}, err
	}
	value.Target, err = value.Target.Normalized()
	if err != nil || value.Target.UserID != owner {
		return Request{}, jsonrpc.InvalidRequest("permission_denied")
	}
	if value.Method == "" || len(value.Method) > 128 || !digestPattern.MatchString(value.Digest) {
		return Request{}, jsonrpc.InvalidParams("invalid_operation")
	}
	return value, nil
}

func recordRoot(profile, owner string) string {
	sum := sha256.Sum256([]byte(owner))
	return filepath.Join(profile, "runtime", "operations", hex.EncodeToString(sum[:]))
}

func (s *Service) path(id string) string { return filepath.Join(s.root, id+".json") }

func (s *Service) read(id string) (*Record, error) {
	file, err := os.Open(s.path(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxRecordBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxRecordBytes {
		return nil, errors.New("operation record exceeds size limit")
	}
	var record Record
	if err := json.Unmarshal(data, &record); err != nil {
		return nil, err
	}
	request, err := normalizeRequest(record.Request, s.owner)
	if err != nil || request.OperationID != id || record.Version != 1 {
		return nil, errors.New("invalid operation record")
	}
	if record.SessionID != "" && !sessionPattern.MatchString(record.SessionID) {
		return nil, errors.New("invalid operation session")
	}
	if record.ClientMessageID != "" && (record.SessionID == "" || !sessionPattern.MatchString(record.ClientMessageID)) {
		return nil, errors.New("invalid operation message")
	}
	if _, err := time.Parse(time.RFC3339Nano, record.AcceptedAt); err != nil {
		return nil, err
	}
	if _, err := time.Parse(time.RFC3339Nano, record.UpdatedAt); err != nil {
		return nil, err
	}
	switch record.State {
	case Accepted, Running:
		if record.Error != nil || len(record.Result) != 0 {
			return nil, errors.New("invalid unfinished operation")
		}
	case Completed:
		if record.Error != nil || !json.Valid(record.Result) {
			return nil, errors.New("invalid completed operation")
		}
	case Failed, Unknown:
		if record.Error == nil || len(record.Result) != 0 {
			return nil, errors.New("invalid failed operation")
		}
	default:
		return nil, errors.New("invalid operation state")
	}
	record.Request = request
	return &record, nil
}

func (s *Service) write(record *Record) error {
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	if len(data) > maxRecordBytes {
		return errors.New("operation record exceeds size limit")
	}
	return s.writeFile(s.path(record.OperationID), data)
}

func unknownError(record *Record) *jsonrpc.Error {
	data := map[string]any{"reason": "outcome_unknown", "operationId": record.OperationID}
	if record.SessionID != "" {
		data["sessionId"] = record.SessionID
	}
	if record.ClientMessageID != "" {
		data["clientMessageId"] = record.ClientMessageID
	}
	return jsonrpc.InvalidParamsData(data)
}

func unknownRecord(record Record) Record {
	record.State, record.Result = Unknown, nil
	record.Error = unknownError(&record)
	return record
}

func result(record *Record) (json.RawMessage, error) {
	if record.State == Completed {
		return append(json.RawMessage(nil), record.Result...), nil
	}
	if record.Error != nil {
		return nil, record.Error
	}
	return nil, unknownError(record)
}
