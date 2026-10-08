package session

import (
	"context"
	"encoding/json"
	"sync"
)

// 引擎发来的审批与提问的待处理队列。没有在线客户端时留在队列，连接打开本会话时再投递；
// 连接断开不算用户拒绝，请求改投其它客户端或等待重连。引擎取消的请求作废；会话关闭时以拒绝收尾。

// Interaction 是一条待处理的审批或提问。
type Interaction struct {
	Kind      string
	RequestID string
	Method    string
	Params    map[string]any
	target    Client
}

// ApprovalDeps 是队列的依赖。
type ApprovalDeps struct {
	Pick              func(sessionID string) Client
	Alive             func(client Client) bool
	Exists            func(sessionID string) bool
	Flush             func(sessionID string)
	RespondPermission func(ctx context.Context, requestID string, approved, remember bool) error
	RespondQuestion   func(ctx context.Context, requestID string, answers []json.RawMessage, cancelled bool) error
	Log               func(line string)
}

// ApprovalQueue 按会话保存待处理项。
type ApprovalQueue struct {
	mu      sync.Mutex
	pending map[string]map[string]*Interaction
	deps    ApprovalDeps
}

// NewApprovalQueue 建队列。
func NewApprovalQueue(deps ApprovalDeps) *ApprovalQueue {
	return &ApprovalQueue{pending: map[string]map[string]*Interaction{}, deps: deps}
}

// Enqueue 登记一条新的审批或提问并尝试投递。
func (q *ApprovalQueue) Enqueue(sessionID string, entry *Interaction) {
	q.mu.Lock()
	entries := q.pending[sessionID]
	if entries == nil {
		entries = map[string]*Interaction{}
		q.pending[sessionID] = entries
	}
	entries[entry.RequestID] = entry
	q.mu.Unlock()
	q.Deliver(sessionID)
}

// Deliver 把没有投递目标的请求交给在线客户端；没有就留在队列。
func (q *ApprovalQueue) Deliver(sessionID string) {
	q.mu.Lock()
	entries := q.pending[sessionID]
	var waiting []*Interaction
	for _, entry := range entries {
		if entry.target == nil {
			waiting = append(waiting, entry)
		}
	}
	q.mu.Unlock()
	for _, entry := range waiting {
		client := q.deps.Pick(sessionID)
		if client == nil {
			q.deps.Log("session " + sessionID + ": " + entry.Kind + " " + entry.RequestID + " is waiting for a client")
			return
		}
		q.mu.Lock()
		if current := q.pending[sessionID][entry.RequestID]; current != entry || entry.target != nil {
			q.mu.Unlock()
			continue
		}
		entry.target = client
		q.mu.Unlock()
		go q.dispatch(sessionID, entry, client)
	}
}

// Cancel：引擎已取消，不再投递也不答复；返回被撤回的项。
func (q *ApprovalQueue) Cancel(sessionID, requestID string) *Interaction {
	q.mu.Lock()
	defer q.mu.Unlock()
	entries := q.pending[sessionID]
	entry := entries[requestID]
	delete(entries, requestID)
	return entry
}

// ApprovePermissions：切到免审批，等待中的审批全部放行（不记住），提问照旧等用户。
func (q *ApprovalQueue) ApprovePermissions(ctx context.Context, sessionID string) []*Interaction {
	q.mu.Lock()
	entries := q.pending[sessionID]
	var approved []*Interaction
	for _, entry := range entries {
		if entry.Kind == "permission" {
			approved = append(approved, entry)
		}
	}
	for _, entry := range approved {
		delete(entries, entry.RequestID)
	}
	q.mu.Unlock()
	if len(approved) == 0 {
		return nil
	}
	q.deps.Flush(sessionID)
	var wg sync.WaitGroup
	for _, entry := range approved {
		wg.Add(1)
		go func(entry *Interaction) {
			defer wg.Done()
			if err := q.deps.RespondPermission(ctx, entry.RequestID, true, false); err != nil {
				q.deps.Log("could not approve permission " + entry.RequestID + ": " + err.Error())
			}
		}(entry)
	}
	wg.Wait()
	return approved
}

// Clear：引擎退出，请求全部作废。
func (q *ApprovalQueue) Clear(sessionID string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.pending, sessionID)
}

// Drain：会话关闭，以拒绝收尾，引擎那边不会永久挂起。
func (q *ApprovalQueue) Drain(ctx context.Context, sessionID string) {
	q.mu.Lock()
	entries := q.pending[sessionID]
	delete(q.pending, sessionID)
	q.mu.Unlock()
	var wg sync.WaitGroup
	for _, entry := range entries {
		wg.Add(1)
		go func(entry *Interaction) {
			defer wg.Done()
			q.decline(ctx, entry)
		}(entry)
	}
	wg.Wait()
}

// Retarget：连接关闭，它手里的请求改投其它客户端或等待重连。
func (q *ApprovalQueue) Retarget() {
	q.mu.Lock()
	var changed []string
	for sessionID, entries := range q.pending {
		touched := false
		for _, entry := range entries {
			if entry.target != nil && !q.deps.Alive(entry.target) {
				entry.target = nil
				touched = true
			}
		}
		if touched {
			changed = append(changed, sessionID)
		}
	}
	q.mu.Unlock()
	for _, sessionID := range changed {
		q.Deliver(sessionID)
	}
}

func (q *ApprovalQueue) current(sessionID string, entry *Interaction, client Client) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.pending[sessionID][entry.RequestID] == entry && entry.target == client
}

func (q *ApprovalQueue) dispatch(sessionID string, entry *Interaction, client Client) {
	ctx := context.Background()
	result, err := client.Request(ctx, entry.Method, entry.Params)
	if err != nil {
		if !q.current(sessionID, entry, client) {
			return
		}
		if !q.deps.Alive(client) {
			// 连接断开不是用户拒绝：保留请求，交给其它客户端或等待重连
			q.mu.Lock()
			entry.target = nil
			q.mu.Unlock()
			q.Deliver(sessionID)
			return
		}
		q.mu.Lock()
		delete(q.pending[sessionID], entry.RequestID)
		q.mu.Unlock()
		if q.deps.Exists(sessionID) {
			q.decline(ctx, entry)
		}
		return
	}
	// 引擎已取消、会话已关闭或请求已改投他处：这个回答作废
	if !q.current(sessionID, entry, client) {
		return
	}
	q.mu.Lock()
	delete(q.pending[sessionID], entry.RequestID)
	q.mu.Unlock()
	if !q.deps.Exists(sessionID) {
		return
	}
	q.deps.Flush(sessionID)
	q.answer(ctx, entry, result)
}

func (q *ApprovalQueue) answer(ctx context.Context, entry *Interaction, result json.RawMessage) {
	var err error
	if entry.Kind == "permission" {
		var response struct {
			Outcome struct {
				Outcome  string `json:"outcome"`
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		}
		_ = json.Unmarshal(result, &response)
		if response.Outcome.Outcome == "cancelled" {
			err = q.deps.RespondPermission(ctx, entry.RequestID, false, false)
		} else {
			approved := response.Outcome.OptionID == "allow" || response.Outcome.OptionID == "allow_always"
			err = q.deps.RespondPermission(ctx, entry.RequestID, approved, response.Outcome.OptionID == "allow_always")
		}
	} else {
		var response struct {
			Answers   []json.RawMessage `json:"answers"`
			Cancelled bool              `json:"cancelled"`
		}
		_ = json.Unmarshal(result, &response)
		if response.Cancelled || len(response.Answers) == 0 {
			err = q.deps.RespondQuestion(ctx, entry.RequestID, nil, true)
		} else {
			err = q.deps.RespondQuestion(ctx, entry.RequestID, response.Answers, false)
		}
	}
	if err != nil {
		q.deps.Log("could not answer " + entry.Kind + " " + entry.RequestID + ": " + err.Error())
	}
}

func (q *ApprovalQueue) decline(ctx context.Context, entry *Interaction) {
	if entry.Kind == "permission" {
		_ = q.deps.RespondPermission(ctx, entry.RequestID, false, false)
	} else {
		_ = q.deps.RespondQuestion(ctx, entry.RequestID, nil, true)
	}
}
