// [INPUT]: 依赖 profile 目录、UUID、JSON 与可确认原子落盘。
// [OUTPUT]: 校验答案转义后预算，保存交互版本、唯一答案与引擎确认状态。
// [POS]: 审批持久边界；交互版本是随机 UUID，同一请求重发保留版本，新交互另分配。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/google/uuid"
)

var (
	ErrInteractionResolved       = errors.New("already_resolved")
	ErrInteractionConflict       = errors.New("idempotency_conflict")
	ErrInteractionMissing        = errors.New("interaction_not_found")
	ErrInteractionAnswerTooLarge = errors.New("interaction_answer_too_large")
)

const InteractionAnswerMaxBytes = 64 << 10
const interactionRecordMaxBytes = 128 << 10

// ValidateInteractionResponse 按持久 JSON 的转义后大小限制原始答案。
// 规范化会补充少量字段，记录预算另为版本、请求标识及这些字段保留空间。
func ValidateInteractionResponse(response json.RawMessage) error {
	encoded, err := json.Marshal(response)
	if err != nil {
		return err
	}
	if len(encoded) > InteractionAnswerMaxBytes {
		return ErrInteractionAnswerTooLarge
	}
	return nil
}

type InteractionRecord struct {
	Version   string          `json:"interactionVersion"`
	SessionID string          `json:"sessionId"`
	RequestID string          `json:"requestId"`
	Kind      string          `json:"kind"`
	State     string          `json:"state"`
	AnswerID  string          `json:"answerId,omitempty"`
	Response  json.RawMessage `json:"response,omitempty"`
}

type Interactions struct {
	root  string
	mu    sync.Mutex
	write func(string, []byte) error
}

func NewInteractions(profile string) *Interactions {
	if profile == "" {
		return &Interactions{write: WriteDurable}
	}
	return &Interactions{root: filepath.Join(profile, "runtime", "interactions"), write: WriteDurable}
}

func (s *Interactions) path(sessionID, version string) (string, error) {
	if s.root == "" {
		return "", errors.New("interaction_store_unavailable")
	}
	if !sessionIDPattern(sessionID) {
		return "", ErrInteractionMissing
	}
	id, err := uuid.Parse(version)
	if err != nil || id.String() != version {
		return "", ErrInteractionMissing
	}
	return filepath.Join(s.root, sessionID, version+".json"), nil
}

func sessionIDPattern(id string) bool { return sessionID.MatchString(id) }

func (s *Interactions) save(value *InteractionRecord) error {
	path, err := s.path(value.SessionID, value.Version)
	if err != nil {
		return err
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if len(data) > interactionRecordMaxBytes {
		return errors.New("interaction record exceeds size limit")
	}
	return s.write(path, data)
}

func (s *Interactions) read(sessionID, version string) (*InteractionRecord, error) {
	path, err := s.path(sessionID, version)
	if err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrInteractionMissing
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, interactionRecordMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > interactionRecordMaxBytes {
		return nil, errors.New("interaction record exceeds size limit")
	}
	var record InteractionRecord
	if err := json.Unmarshal(data, &record); err != nil {
		return nil, err
	}
	if record.SessionID != sessionID || record.Version != version || record.RequestID == "" || (record.Kind != "permission" && record.Kind != "question") {
		return nil, errors.New("invalid interaction record")
	}
	switch record.State {
	case "pending", "cancelled":
		if record.AnswerID != "" || len(record.Response) != 0 {
			return nil, errors.New("invalid unanswered interaction")
		}
	case "answering", "resolved", "outcome_unknown":
		if _, err := uuid.Parse(record.AnswerID); err != nil || !json.Valid(record.Response) {
			return nil, errors.New("invalid interaction answer")
		}
	default:
		return nil, errors.New("invalid interaction state")
	}
	return &record, nil
}

func (s *Interactions) Begin(sessionID, requestID, kind string) (*InteractionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if requestID == "" || len(requestID) > 512 || (kind != "permission" && kind != "question") {
		return nil, errors.New("invalid interaction")
	}
	value := &InteractionRecord{Version: uuid.NewString(), SessionID: sessionID, RequestID: requestID, Kind: kind, State: "pending"}
	if err := s.save(value); err != nil {
		return nil, err
	}
	return value, nil
}

// Claim 的落盘是唯一答案的受理点；失败时调用方不能向引擎提交。
func (s *Interactions) Claim(sessionID, version, requestID, answerID string, response json.RawMessage) (*InteractionRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := uuid.Parse(answerID)
	if err != nil || id.String() != answerID || !json.Valid(response) {
		return nil, false, errors.New("invalid_answer")
	}
	value, err := s.read(sessionID, version)
	if err != nil {
		return nil, false, err
	}
	if value.RequestID != requestID {
		return nil, false, ErrInteractionMissing
	}
	if value.State != "pending" {
		if value.AnswerID == answerID {
			if !bytes.Equal(value.Response, response) {
				return nil, false, ErrInteractionConflict
			}
			return value, false, nil
		}
		return value, false, ErrInteractionResolved
	}
	value.State, value.AnswerID, value.Response = "answering", answerID, append(json.RawMessage(nil), response...)
	if err := s.save(value); err != nil {
		return nil, false, err
	}
	return value, true, nil
}

func (s *Interactions) Finish(sessionID, version, answerID, state string) (*InteractionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if state != "resolved" && state != "outcome_unknown" {
		return nil, errors.New("invalid interaction state")
	}
	value, err := s.read(sessionID, version)
	if err != nil {
		return nil, err
	}
	if value.AnswerID != answerID {
		return nil, ErrInteractionResolved
	}
	if value.State == "resolved" || value.State == "outcome_unknown" {
		return value, nil
	}
	if value.State != "answering" {
		return nil, ErrInteractionResolved
	}
	value.State = state
	if err := s.save(value); err != nil {
		return nil, err
	}
	return value, nil
}

func (s *Interactions) Cancel(sessionID, version string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, err := s.read(sessionID, version)
	if err != nil {
		return err
	}
	if value.State != "pending" {
		return nil
	}
	value.State = "cancelled"
	return s.save(value)
}

func (s *Interactions) Get(sessionID, version string) (*InteractionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.read(sessionID, version)
}
