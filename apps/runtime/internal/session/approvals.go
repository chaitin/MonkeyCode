// [INPUT]: 依赖会话控制端、持久交互记录和引擎应答回调。
// [OUTPUT]: 向观察者扇出交互，答案受理前保留投递占位，持久受理首答后提交引擎；确认失效独立于用户取消和答案。
// [POS]: 会话审批与提问的仲裁层。锁外查询会话与控制端，锁内按待决版本认领首答。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type interactionDelivery struct {
	client    Client
	cancel    context.CancelFunc
	versioned bool
	bodyID    string
	ctx       context.Context
}

// Interaction 的版本绑定一次引擎请求；重连投递保留同一版本。
type Interaction struct {
	slot       *ScheduledSlot
	Kind       string
	RequestID  string
	Method     string
	Params     map[string]any
	Version    string
	deliveries map[Client]*interactionDelivery
	blocked    map[Client]bool
}

type ApprovalDeps struct {
	Targets           func(sessionID string) []Client
	Alive             func(Client) bool
	Exists            func(string) bool
	Flush             func(string)
	Journal           *store.Interactions
	InteractionRPC    func(Client) bool
	InteractionHTTP   func(Client) bool
	RespondPermission func(context.Context, string, bool, bool) error
	RespondQuestion   func(context.Context, string, []json.RawMessage, bool, bool) error
	// PendingChanged 在待决交互增删后调用：列表摘要要跟着变，否则别的端看不到
	// 「等你确认」出现和消失。调用时不得持有任何队列或管理器锁。
	PendingChanged func(sessionID string)
	Log            func(string)
}

type ApprovalQueue struct {
	mu      sync.Mutex
	pending map[string]map[string]*Interaction
	deps    ApprovalDeps
	active  map[string]string
}

func NewApprovalQueue(deps ApprovalDeps) *ApprovalQueue {
	return &ApprovalQueue{pending: map[string]map[string]*Interaction{}, active: map[string]string{}, deps: deps}
}

func (q *ApprovalQueue) Enqueue(sessionID string, entry *Interaction) {
	q.mu.Lock()
	entries := q.pending[sessionID]
	if entries == nil {
		entries = map[string]*Interaction{}
		q.pending[sessionID] = entries
	}
	if entries[entry.RequestID] == nil {
		entry.slot.park()
		entry.deliveries = map[Client]*interactionDelivery{}
		entry.blocked = map[Client]bool{}
		entries[entry.RequestID] = entry
	}
	q.mu.Unlock()
	q.Deliver(sessionID)
	q.pendingChanged(sessionID)
}

/*
PendingKind 返回这条会话最该展示的待回答交互种类，没有则空串。

审批优先于提问：行内只有一个位置，审批通常卡着更危险的下一步。
列表页靠它标出「等你确认」，不必等客户端打开过这条会话。
*/
func (q *ApprovalQueue) PendingKind(sessionID string) string {
	q.mu.Lock()
	defer q.mu.Unlock()
	kind := ""
	for _, entry := range q.pending[sessionID] {
		if entry.Kind == "permission" {
			return "permission"
		}
		if entry.Kind == "question" {
			kind = "question"
		}
	}
	return kind
}

// pendingChanged 在队列增删之后通知观察端刷新摘要；调用方不得持有 q.mu 或 Manager 锁。
func (q *ApprovalQueue) pendingChanged(sessionID string) {
	if q.deps.PendingChanged != nil {
		q.deps.PendingChanged(sessionID)
	}
}

// Deliver 包含后来打开会话的控制端；不会重新分配已有投递的所有权。
func (q *ApprovalQueue) Deliver(sessionID string) {
	q.mu.Lock()
	empty := len(q.pending[sessionID]) == 0
	q.mu.Unlock()
	if empty {
		return
	}
	targets := q.deps.Targets(sessionID)
	q.mu.Lock()
	for _, entry := range q.pending[sessionID] {
		if entry.Version == "" {
			record, err := q.deps.Journal.Begin(sessionID, entry.RequestID, entry.Kind)
			if err != nil {
				q.deps.Log("interaction persist: " + err.Error())
				continue
			}
			entry.Version = record.Version
		}
		for _, client := range targets {
			if entry.deliveries[client] != nil || entry.blocked[client] || !q.deps.Alive(client) || !canAnswer(client) {
				continue
			}
			ctx, cancel := context.WithCancel(client.Context())
			delivery := &interactionDelivery{client: client, cancel: cancel, versioned: q.deps.InteractionRPC != nil && q.deps.InteractionRPC(client)}
			delivery.ctx = ctx
			if delivery.versioned && q.deps.InteractionHTTP != nil && q.deps.InteractionHTTP(client) {
				delivery.bodyID = uuid.NewString()
			}
			entry.deliveries[client] = delivery
			go q.dispatch(ctx, sessionID, entry, delivery)
		}
	}
	q.mu.Unlock()
}

func (q *ApprovalQueue) detachLocked(entry *Interaction) []*interactionDelivery {
	var deliveries []*interactionDelivery
	for _, delivery := range entry.deliveries {
		deliveries = append(deliveries, delivery)
	}
	entry.deliveries = map[Client]*interactionDelivery{}
	return deliveries
}

func closeInteraction(sessionID string, entry *Interaction, deliveries []*interactionDelivery, winner Client, reason string) {
	params := map[string]any{"sessionId": sessionID, "requestId": entry.RequestID, "reason": reason}
	if tool, ok := entry.Params["toolCall"].(map[string]any); ok {
		params["toolCallId"] = tool["toolCallId"]
	}
	for _, delivery := range deliveries {
		delivery.cancel()
		if delivery.client != winner {
			value := params
			if delivery.versioned {
				value = make(map[string]any, len(params)+1)
				for key, item := range params {
					value[key] = item
				}
				value["interactionVersion"] = entry.Version
			}
			delivery.client.Notify("_monkeyai/session/request_cancelled", value)
		}
	}
}

func (q *ApprovalQueue) Cancel(sessionID, requestID string) *Interaction {
	q.mu.Lock()
	entry := q.pending[sessionID][requestID]
	if entry == nil {
		q.mu.Unlock()
		return nil
	}
	delete(q.pending[sessionID], requestID)
	deliveries := q.detachLocked(entry)
	if entry.Version != "" {
		if err := q.deps.Journal.Cancel(sessionID, entry.Version); err != nil {
			q.deps.Log("interaction cancel persist: " + err.Error())
		}
	}
	q.mu.Unlock()
	// 取消通知由调用方给会话观察者广播；这里只回收每个连接上的等待。
	for _, delivery := range deliveries {
		delivery.cancel()
	}
	q.pendingChanged(sessionID)
	return entry
}

func (q *ApprovalQueue) Clear(sessionID string) {
	q.mu.Lock()
	entries := q.pending[sessionID]
	delete(q.pending, sessionID)
	var deliveries []*interactionDelivery
	for _, entry := range entries {
		deliveries = append(deliveries, q.detachLocked(entry)...)
		if entry.Version != "" {
			if err := q.deps.Journal.Cancel(sessionID, entry.Version); err != nil {
				q.deps.Log("interaction clear persist: " + err.Error())
			}
		}
	}
	q.mu.Unlock()
	for _, delivery := range deliveries {
		delivery.cancel()
	}
	/*
	  这里不调 pendingChanged：Clear 的唯一调用方是引擎退出，那条路径正持有
	  Manager 锁，再进去会死锁。它紧接着会 writeState/finishTurn，摘要照样会
	  带着新的（空的）待决状态广播出去。
	*/
}

// Retarget 释放断线投递并补发给当前观察者，不把断线当作拒绝。
func (q *ApprovalQueue) Retarget() {
	q.mu.Lock()
	var sessions []string
	for sessionID, entries := range q.pending {
		sessions = append(sessions, sessionID)
		for _, entry := range entries {
			for client, delivery := range entry.deliveries {
				if !q.deps.Alive(client) || !canAnswer(client) {
					delivery.cancel()
					delete(entry.deliveries, client)
				}
			}
			for client := range entry.blocked {
				if !q.deps.Alive(client) {
					delete(entry.blocked, client)
				}
			}
		}
	}
	q.mu.Unlock()
	for _, id := range sessions {
		q.Deliver(id)
	}
}

func (q *ApprovalQueue) eligible(sessionID string, client Client) bool {
	if client == nil {
		return true
	} // 仅内部关闭与模式切换路径使用。
	if !q.deps.Alive(client) || !canAnswer(client) {
		return false
	}
	for _, target := range q.deps.Targets(sessionID) {
		if target == client {
			return true
		}
	}
	return false
}

// Answer 可供显式应答路由复用；相同 answerId 只读取原状态。
func (q *ApprovalQueue) Answer(ctx context.Context, sessionID, requestID, version, answerID string, response json.RawMessage, client Client) (*store.InteractionRecord, error) {
	return q.answer(ctx, sessionID, requestID, version, answerID, response, client, true)
}

func (q *ApprovalQueue) answer(ctx context.Context, sessionID, requestID, version, answerID string, response json.RawMessage, client Client, notify bool) (*store.InteractionRecord, error) {
	if err := store.ValidateInteractionResponse(response); err != nil {
		return nil, err
	}
	// 在持久受理前等名额：连接取消或轮次关闭不能让仍待回答的审批消失。
	q.mu.Lock()
	var slot *ScheduledSlot
	var kind string
	if entry := q.pending[sessionID][requestID]; entry != nil && entry.Version == version {
		slot = entry.slot
		kind = entry.Kind
	}
	q.mu.Unlock()
	if slot != nil {
		if !q.eligible(sessionID, client) {
			return nil, errors.New("permission_denied")
		}
		if _, err := normalizeAnswer(kind, response); err != nil {
			return nil, err
		}
	}
	var record *store.InteractionRecord
	err := slot.answer(ctx, func() (bool, error) {
		var err error
		var dispatched bool
		record, err = q.acceptAnswer(ctx, sessionID, requestID, version, answerID, response, client, notify, &dispatched)
		return dispatched, err
	})
	return record, err
}

func (q *ApprovalQueue) acceptAnswer(ctx context.Context, sessionID, requestID, version, answerID string, response json.RawMessage, client Client, notify bool, dispatched *bool) (*store.InteractionRecord, error) {
	if !q.eligible(sessionID, client) {
		return nil, errors.New("permission_denied")
	}
	exists := q.deps.Exists(sessionID)
	q.mu.Lock()
	entry := q.pending[sessionID][requestID]
	if client != nil && (!q.deps.Alive(client) || !canAnswer(client)) {
		q.mu.Unlock()
		return nil, errors.New("permission_denied")
	}
	if entry == nil || entry.Version != version {
		record, err := q.deps.Journal.Get(sessionID, version)
		if err == nil && record.State == "answering" && q.active[version] != record.AnswerID {
			record.State = "outcome_unknown"
		}
		q.mu.Unlock()
		if err != nil {
			return nil, err
		}
		if record.RequestID != requestID {
			return nil, store.ErrInteractionMissing
		}
		if record.AnswerID != answerID || record.State == "pending" || record.State == "cancelled" {
			return record, store.ErrInteractionResolved
		}
		normalized, err := normalizeAnswer(record.Kind, response)
		if err != nil {
			return nil, err
		}
		if string(normalized) != string(record.Response) {
			return nil, store.ErrInteractionConflict
		}
		return record, nil
	}
	normalized, err := normalizeAnswer(entry.Kind, response)
	if err != nil {
		q.mu.Unlock()
		return nil, err
	}
	if !exists {
		q.mu.Unlock()
		return nil, store.ErrInteractionMissing
	}
	record, claimed, err := q.deps.Journal.Claim(sessionID, version, requestID, answerID, normalized)
	if err != nil || !claimed {
		q.mu.Unlock()
		return record, err
	}
	delete(q.pending[sessionID], requestID)
	q.active[version] = answerID
	deliveries := q.detachLocked(entry)
	q.mu.Unlock()
	defer func() { q.mu.Lock(); delete(q.active, version); q.mu.Unlock() }()
	if notify {
		closeInteraction(sessionID, entry, deliveries, client, "answered_elsewhere")
	} else {
		for _, delivery := range deliveries {
			delivery.cancel()
		}
	}
	q.deps.Flush(sessionID)
	// 队列里已经没有这条了，摘要要立刻反映「不再等你确认」。
	q.pendingChanged(sessionID)
	// Answer 的 context 属于已受理任务，dispatch 不传连接 context。
	*dispatched = true
	err = q.respond(ctx, entry.Kind, requestID, normalized)
	state := "resolved"
	if err != nil {
		state = "outcome_unknown"
		q.deps.Log("interaction acknowledgement: " + err.Error())
	}
	finished, persistErr := q.deps.Journal.Finish(sessionID, version, answerID, state)
	if persistErr != nil {
		q.deps.Log("interaction result persist: " + persistErr.Error())
		record.State = "outcome_unknown"
		return record, persistErr
	}
	return finished, err
}

func (q *ApprovalQueue) dispatch(ctx context.Context, sessionID string, entry *Interaction, delivery *interactionDelivery) {
	params, method := interactionParams(entry, delivery.versioned), entry.Method
	if delivery.bodyID != "" {
		params, method = interactionReference(sessionID, entry, delivery), "_monkeyai/session/interaction/request"
	}
	result, err := delivery.client.Request(ctx, method, params)
	q.mu.Lock()
	current := q.pending[sessionID][entry.RequestID] == entry && entry.deliveries[delivery.client] == delivery
	if current && err != nil {
		delete(entry.deliveries, delivery.client)
	}
	if current && err != nil && q.deps.Alive(delivery.client) {
		entry.blocked[delivery.client] = true
	}
	q.mu.Unlock()
	// 答案解析和持久受理期间仍占住投递，避免重连补发与首答交错时再次弹出同一请求。
	defer func() {
		delivery.cancel()
		q.mu.Lock()
		if entry.deliveries[delivery.client] == delivery {
			delete(entry.deliveries, delivery.client)
		}
		q.mu.Unlock()
	}()
	if !current {
		return
	}
	if err != nil {
		q.Deliver(sessionID)
		return
	}
	var metadata struct {
		Meta struct {
			AnswerID  string `json:"answerId"`
			Version   string `json:"interactionVersion"`
			Abandoned bool   `json:"abandoned"`
		} `json:"_meta"`
	}
	_ = json.Unmarshal(result, &metadata)
	if metadata.Meta.Abandoned {
		return
	}
	if metadata.Meta.Version != "" && metadata.Meta.Version != entry.Version {
		return
	}
	answerID := metadata.Meta.AnswerID
	if answerID == "" {
		answerID = uuid.NewString()
	}
	if _, err := q.Answer(context.Background(), sessionID, entry.RequestID, entry.Version, answerID, result, delivery.client); err != nil {
		q.deps.Log("interaction answer: " + err.Error())
	}
}

func normalizeAnswer(kind string, raw json.RawMessage) (json.RawMessage, error) {
	if kind == "permission" {
		var value struct {
			Outcome struct {
				Outcome  string `json:"outcome"`
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		}
		if json.Unmarshal(raw, &value) != nil {
			return nil, errors.New("invalid_answer")
		}
		if value.Outcome.Outcome == "cancelled" {
			return json.Marshal(map[string]any{"approved": false, "remember": false})
		}
		if value.Outcome.Outcome != "selected" || (value.Outcome.OptionID != "allow" && value.Outcome.OptionID != "allow_always" && value.Outcome.OptionID != "reject") {
			return nil, errors.New("invalid_answer")
		}
		return json.Marshal(map[string]any{"approved": value.Outcome.OptionID != "reject", "remember": value.Outcome.OptionID == "allow_always"})
	}
	var value struct {
		Answers     []json.RawMessage `json:"answers"`
		Cancelled   bool              `json:"cancelled"`
		Invalidated bool              `json:"invalidated"`
	}
	if json.Unmarshal(raw, &value) != nil {
		return nil, errors.New("invalid_answer")
	}
	if value.Invalidated {
		if value.Cancelled || len(value.Answers) > 0 {
			return nil, errors.New("invalid_answer")
		}
		return json.Marshal(map[string]any{"invalidated": true})
	}
	if value.Cancelled {
		return json.Marshal(map[string]any{"answers": []any{}, "cancelled": true})
	}
	if len(value.Answers) == 0 || len(value.Answers) > 64 {
		return nil, errors.New("invalid_answer")
	}
	var answers []map[string]any
	for _, raw := range value.Answers {
		var answer map[string]any
		if json.Unmarshal(raw, &answer) != nil || answer == nil {
			return nil, errors.New("invalid_answer")
		}
		selected, ok := answer["selected"].([]any)
		if !ok {
			return nil, errors.New("invalid_answer")
		}
		for _, item := range selected {
			if _, ok := item.(string); !ok {
				return nil, errors.New("invalid_answer")
			}
		}
		answers = append(answers, answer)
	}
	return json.Marshal(map[string]any{"answers": answers, "cancelled": false})
}

func (q *ApprovalQueue) respond(ctx context.Context, kind, requestID string, response json.RawMessage) error {
	if kind == "permission" {
		var value struct {
			Approved bool `json:"approved"`
			Remember bool `json:"remember"`
		}
		_ = json.Unmarshal(response, &value)
		return q.deps.RespondPermission(ctx, requestID, value.Approved, value.Remember)
	}
	var value struct {
		Answers     []json.RawMessage `json:"answers"`
		Cancelled   bool              `json:"cancelled"`
		Invalidated bool              `json:"invalidated"`
	}
	_ = json.Unmarshal(response, &value)
	return q.deps.RespondQuestion(ctx, requestID, value.Answers, value.Cancelled, value.Invalidated)
}

func (q *ApprovalQueue) ApprovePermissions(ctx context.Context, sessionID string) []*Interaction {
	q.mu.Lock()
	var entries []*Interaction
	for _, entry := range q.pending[sessionID] {
		if entry.Kind == "permission" {
			entries = append(entries, entry)
		}
	}
	q.mu.Unlock()
	var accepted []*Interaction
	for _, entry := range entries {
		answerID := uuid.NewString()
		record, _ := q.answer(ctx, sessionID, entry.RequestID, entry.Version, answerID, json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`), nil, false)
		if record != nil && record.AnswerID == answerID {
			accepted = append(accepted, entry)
		}
	}
	return accepted
}

func (q *ApprovalQueue) Drain(ctx context.Context, sessionID string) {
	q.mu.Lock()
	var entries []*Interaction
	for _, entry := range q.pending[sessionID] {
		entries = append(entries, entry)
	}
	q.mu.Unlock()
	for _, entry := range entries {
		response := json.RawMessage(`{"outcome":{"outcome":"cancelled"}}`)
		if entry.Kind == "question" {
			response = json.RawMessage(`{"cancelled":true}`)
		}
		_, _ = q.answer(ctx, sessionID, entry.RequestID, entry.Version, uuid.NewString(), response, nil, false)
	}
	q.pendingChanged(sessionID)
}
