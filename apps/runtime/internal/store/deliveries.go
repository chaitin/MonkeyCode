// [INPUT]: 依赖真实活动轮次、工具记录和原子持久写入。
// [OUTPUT]: 保存独立交付事实、幂等回执和展示结果，并按历史页轮次读取。
// [POS]: 交付账本独立于原始日志。更新替换整份记录切片，分页可按读取修订取交付事实。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"path/filepath"
)

const DeliveryToolName = "PresentFiles"

type Deliverable struct {
	ID         string `json:"id"`
	Target     string `json:"target"`
	Title      string `json:"title"`
	Kind       string `json:"kind"`
	Index      int    `json:"index"`
	Preview    string `json:"preview,omitempty"`
	Loopback   bool   `json:"loopback,omitempty"`
	VerifiedAt int64  `json:"verifiedAt"`
}
type DeliveryFailure struct {
	Index  int    `json:"index"`
	Reason string `json:"reason"`
}
type DeliveryPresentation struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
}
type Delivery struct {
	ID           string               `json:"id"`
	TurnID       string               `json:"turnId"`
	MessageID    string               `json:"messageId"`
	ToolCallID   string               `json:"toolCallId"`
	InputID      string               `json:"inputId,omitempty"`
	At           int64                `json:"at"`
	Items        []Deliverable        `json:"items"`
	Failed       []DeliveryFailure    `json:"failed"`
	Explanation  string               `json:"explanation,omitempty"`
	First        bool                 `json:"first"`
	Presentation DeliveryPresentation `json:"presentation"`
	Revision     int64                `json:"revision"`
}
type deliveryRecord struct {
	Hash     string   `json:"hash"`
	Delivery Delivery `json:"delivery"`
}
type DeliveryCall struct {
	TurnID, MessageID, InputID, Cwd string
	Foreground                      bool
	Input                           json.RawMessage
}

func cloneDelivery(d Delivery) Delivery {
	d.Items = append([]Deliverable{}, d.Items...)
	d.Failed = append([]DeliveryFailure{}, d.Failed...)
	return d
}
func loadDeliveries(st *state) error {
	if st.deliveries != nil {
		return nil
	}
	var records []deliveryRecord
	if _, err := readJSON(filepath.Join(st.path, "deliveries.json"), &records); err != nil {
		return err
	}
	st.deliveries = append([]deliveryRecord{}, records...)
	for _, r := range records {
		if r.Delivery.Revision > st.viewSeq {
			st.viewSeq = r.Delivery.Revision
			st.dirty = true
		}
	}
	return nil
}
func (s *Store) DeliveryCall(id, callID string) (*DeliveryCall, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, err
	}
	if st == nil || st.pending == nil {
		return nil, errors.New("交付来源轮次已结束")
	}
	tool := st.pending.toolCalls[callID]
	if tool == nil || tool.Name != DeliveryToolName || tool.Status != "in_progress" {
		return nil, errors.New("交付必须来自当前轮次的真实 PresentFiles 调用")
	}
	c := &DeliveryCall{TurnID: st.pending.id, Cwd: st.info.Cwd, Input: append(json.RawMessage{}, tool.Input...)}
	if h := st.pending.handoffInput; h != nil && h.QueueMessageID != "" && st.info.Parent == nil {
		c.InputID, c.Foreground = h.QueueMessageID, true
	}
	for _, m := range st.pending.messages {
		if m.Role == "user" && c.InputID == "" && (m.Origin == nil || m.Origin.Type != "steer") {
			c.InputID = m.QueueMessageID
			c.Foreground = st.info.Parent == nil && m.Origin == nil
		}
		for _, p := range m.Parts {
			if p.Type == "tool_call" && p.ToolCallID == callID {
				c.MessageID = m.ID
			}
		}
	}
	if c.MessageID == "" {
		return nil, errors.New("找不到交付调用所属消息")
	}
	return c, nil
}
func (s *Store) FindDelivery(id, callID, hash string) (*Delivery, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil {
		return nil, err
	}
	if err = loadDeliveries(st); err != nil {
		return nil, err
	}
	for _, r := range st.deliveries {
		if r.Delivery.ToolCallID == callID {
			if r.Hash != hash {
				return nil, errors.New("相同工具调用的交付参数发生冲突")
			}
			d := cloneDelivery(r.Delivery)
			return &d, nil
		}
	}
	return nil, nil
}
func (s *Store) SaveDelivery(id, hash string, d Delivery) (*Delivery, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return nil, 0, err
	}
	if st == nil || st.pending == nil || st.pending.id != d.TurnID || st.pending.toolCalls[d.ToolCallID] == nil {
		return nil, 0, errors.New("交付来源轮次已变化")
	}
	if err = loadDeliveries(st); err != nil {
		return nil, 0, err
	}
	for _, r := range st.deliveries {
		if r.Delivery.ToolCallID == d.ToolCallID {
			return nil, 0, errors.New("交付调用已经受理")
		}
		if r.Delivery.TurnID == d.TurnID && len(r.Delivery.Items) > 0 {
			d.First = false
		}
	}
	if !d.First && d.Presentation.Status == "pending" {
		d.Presentation = DeliveryPresentation{Status: "skipped", Reason: "本轮首次交付已经处理"}
	}
	if err = s.persist(st); err != nil {
		return nil, 0, err
	}
	d.Revision = st.viewSeq + 1
	next := append(append([]deliveryRecord{}, st.deliveries...), deliveryRecord{Hash: hash, Delivery: cloneDelivery(d)})
	data, err := marshal(next)
	if err != nil {
		return nil, 0, err
	}
	if err = WriteDurable(filepath.Join(st.path, "deliveries.json"), data); err != nil {
		return nil, 0, err
	}
	st.deliveries = next
	st.viewSeq = d.Revision
	st.dirty = true
	// 独立账本已确认落盘；派生元数据失败不能把已受理交付误报为失败。
	if err = s.persist(st); err != nil {
		s.onError(id, err)
	}
	out := cloneDelivery(d)
	return &out, st.viewSeq, nil
}
func (s *Store) DeliveryResult(id, deliveryID, status, reason string) (*Delivery, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil || st == nil {
		return nil, 0, err
	}
	if err = loadDeliveries(st); err != nil {
		return nil, 0, err
	}
	next := append([]deliveryRecord{}, st.deliveries...)
	for i, r := range next {
		if r.Delivery.ID != deliveryID {
			continue
		}
		d := cloneDelivery(r.Delivery)
		if d.Presentation.Status != "pending" {
			return &d, st.viewSeq, nil
		}
		d.Presentation = DeliveryPresentation{Status: status, Reason: reason}
		d.Revision = st.viewSeq + 1
		next[i].Delivery = d
		data, err := marshal(next)
		if err != nil {
			return nil, 0, err
		}
		if err = WriteDurable(filepath.Join(st.path, "deliveries.json"), data); err != nil {
			return nil, 0, err
		}
		st.deliveries = next
		st.viewSeq = d.Revision
		st.dirty = true
		if err = s.persist(st); err != nil {
			s.onError(id, err)
		}
		return &d, st.viewSeq, nil
	}
	return nil, 0, errors.New("交付记录不存在")
}
func pageDeliveries(records []deliveryRecord, messages []*Message) []Delivery {
	turns := map[string]bool{}
	for _, m := range messages {
		if m.TurnID != "" {
			turns[m.TurnID] = true
		}
	}
	out := []Delivery{}
	for _, r := range records {
		if turns[r.Delivery.TurnID] {
			out = append(out, cloneDelivery(r.Delivery))
		}
	}
	return out
}
