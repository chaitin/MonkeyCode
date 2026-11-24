/**
 * [INPUT]: 依赖 JSON-RPC 连接、远程访问租约与会话订阅关系。
 * [OUTPUT]: 提供 Client、Registry 与客户端注册、界面语言、订阅和通知路由；关闭中的连接不再参与选择。
 * [POS]: session 的连接登记边界；创建与调度入口通过登记表选择通知接收者。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package session 是会话的生命周期：新建、恢复、关闭、一轮对话、模型与模式切换，以及引擎事件到客户端的投递。
// 与原 TS 内核（已删除）的 packages/runtime/src/server/{session-manager,live-session,engine-events,approvals,client-registry,one-shot}.ts 对应。
package session

import (
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

// Client 是一条在线的客户端连接。
type Client = *jsonrpc.Conn

type clientState struct {
	capability bool
	language   string
	// page：握手带了 Origin 的页面连接；它不能自称能力进程（网关密钥、凭据操作只给能力进程）
	page               bool
	snapshots          bool
	interactionReplies bool
	historyHTTP        bool
	queueHTTP          bool
	historyRefresh     bool
	configHTTP         bool
	stateHTTP          bool
	interactionHTTP    bool
}

type links struct {
	// last 是最近在本会话上活跃的连接；断开后为空
	last     Client
	language string
	watchers map[Client]bool
}

// Registry 登记在线客户端连接，以及"哪些连接打开了哪个会话"。
type Registry struct {
	mu       sync.Mutex
	order    []Client
	clients  map[Client]*clientState
	sessions map[string]*links
	onClosed func(client Client)
}

// NewRegistry 建登记表；onClosed 在连接关闭并清理引用后调用。
func NewRegistry(onClosed func(client Client)) *Registry {
	if onClosed == nil {
		onClosed = func(Client) {}
	}
	return &Registry{clients: map[Client]*clientState{}, sessions: map[string]*links{}, onClosed: onClosed}
}

// Add 登记新连接。
func (r *Registry) Add(client Client) {
	r.mu.Lock()
	r.clients[client] = &clientState{}
	r.order = append(r.order, client)
	r.mu.Unlock()
}

// Remove 在连接关闭时清理所有指向它的引用，再通知运行时处理审批改投等后续动作。
func (r *Registry) Remove(client Client) {
	r.mu.Lock()
	delete(r.clients, client)
	for i, item := range r.order {
		if item == client {
			r.order = append(r.order[:i], r.order[i+1:]...)
			break
		}
	}
	for _, l := range r.sessions {
		delete(l.watchers, client)
		if l.last == client {
			l.last = nil
		}
	}
	r.mu.Unlock()
	r.onClosed(client)
}

// SetLanguage 记录客户端当前界面语言，已打开的会话保留最后使用的展示语言。
func (r *Registry) SetLanguage(client Client, language string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.language = language
		for _, l := range r.sessions {
			if l.last == client {
				l.language = language
			}
		}
	}
}

func (r *Registry) Language(client Client) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		return state.language
	}
	return ""
}

func (r *Registry) SessionLanguage(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if l := r.sessions[id]; l != nil {
		return l.language
	}
	return ""
}

// SetSnapshots 记录连接是否声明了 messageSnapshots。
func (r *Registry) SetSnapshots(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state, ok := r.clients[client]; ok {
		state.snapshots = enabled
	}
}

func (r *Registry) SetHistoryHTTP(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.historyHTTP = enabled
	}
}

func (r *Registry) HistoryHTTP(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.historyHTTP
}

// SetQueueHTTP 只由远程握手设置；队列正文改由数据通道读取。
func (r *Registry) SetQueueHTTP(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.queueHTTP = enabled
	}
}

func (r *Registry) QueueHTTP(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.queueHTTP
}

func (r *Registry) SetHistoryRefresh(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.historyRefresh = enabled
	}
}

func (r *Registry) HistoryRefresh(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.historyRefresh
}

func (r *Registry) SetConfigHTTP(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.configHTTP = enabled
	}
}

func (r *Registry) ConfigHTTP(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.configHTTP
}

func (r *Registry) SetStateHTTP(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.stateHTTP = enabled
	}
}

func (r *Registry) StateHTTP(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.stateHTTP
}

func (r *Registry) SetInteractionHTTP(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.interactionHTTP = enabled
	}
}

func (r *Registry) InteractionHTTP(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.interactionHTTP
}

// Snapshots 判断连接是否接收消息快照。
func (r *Registry) Snapshots(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state, ok := r.clients[client]
	return ok && state.snapshots
}

func (r *Registry) SetInteractionReplies(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state := r.clients[client]; state != nil {
		state.interactionReplies = enabled
	}
}

func (r *Registry) InteractionReplies(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state := r.clients[client]
	return state != nil && state.interactionReplies
}

// SetPage 记录连接来自页面（握手带 Origin）。
func (r *Registry) SetPage(client Client) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state, ok := r.clients[client]; ok {
		state.page = true
	}
}

// IsPage 判断连接是否来自页面。
func (r *Registry) IsPage(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state, ok := r.clients[client]
	return ok && state.page
}

// SetCapability 记录连接在 initialize 里声明自己是能力进程。
func (r *Registry) SetCapability(client Client, enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if state, ok := r.clients[client]; ok {
		state.capability = enabled && access.FromContext(client.Context()) == nil
	}
}

// IsCapability 判断连接是否是能力进程。
func (r *Registry) IsCapability(client Client) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	state, ok := r.clients[client]
	return ok && state.capability
}

// aliveLocked：context 在关闭清理开始时取消，早于登记移除与挂起请求的失败通知。
func (r *Registry) aliveLocked(client Client) bool {
	_, registered := r.clients[client]
	return registered && client != nil && client.Context().Err() == nil
}

// Alive 判断连接是否仍可用；不能只靠尚未移除的登记记录。
func (r *Registry) Alive(client Client) bool {
	if client == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.aliveLocked(client)
}

// Latest 是最近连上的界面客户端；能力进程的连接不算。
func (r *Registry) Latest() Client {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.order) - 1; i >= 0; i-- {
		if state := r.clients[r.order[i]]; state != nil && !state.capability && r.aliveLocked(r.order[i]) {
			return r.order[i]
		}
	}
	return nil
}

// All 是全部在线连接（按连上的先后）。
func (r *Registry) All() []Client {
	r.mu.Lock()
	defer r.mu.Unlock()
	var clients []Client
	for _, client := range r.order {
		if r.aliveLocked(client) {
			clients = append(clients, client)
		}
	}
	return clients
}

// Broadcast 给所有在线连接发一条通知。
func (r *Registry) Broadcast(method string, params any) {
	for _, client := range r.All() {
		client.Notify(method, params)
	}
}

// Watch 记录连接打开了会话并成为它最近活跃的连接。
func (r *Registry) Watch(sessionID string, client Client) {
	if client == nil {
		return
	} // 后台输入不取代用户的观察连接。
	r.mu.Lock()
	defer r.mu.Unlock()
	l := r.links(sessionID)
	l.last = client
	if state := r.clients[client]; state != nil && state.language != "" {
		l.language = state.language
	}
	l.watchers[client] = true
}

// Targets 是打开过会话且仍在线的连接（按连上的先后）。
func (r *Registry) Targets(sessionID string) []Client {
	r.mu.Lock()
	defer r.mu.Unlock()
	l, ok := r.sessions[sessionID]
	if !ok {
		return nil
	}
	var out []Client
	for _, client := range r.order {
		if l.watchers[client] && r.aliveLocked(client) {
			out = append(out, client)
		}
	}
	for client := range l.watchers {
		if !r.aliveLocked(client) {
			delete(l.watchers, client)
		}
	}
	return out
}

// Pick 是投递目标：本会话最近活跃的连接，其次打开过本会话的，最后任意在线客户端。
func (r *Registry) Pick(sessionID string) Client {
	r.mu.Lock()
	l, ok := r.sessions[sessionID]
	if ok && l.last != nil {
		if r.aliveLocked(l.last) && canAnswer(l.last) {
			last := l.last
			r.mu.Unlock()
			return last
		}
	}
	r.mu.Unlock()
	targets := r.Targets(sessionID)
	for i := len(targets) - 1; i >= 0; i-- {
		if canAnswer(targets[i]) {
			return targets[i]
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.order) - 1; i >= 0; i-- {
		client := r.order[i]
		if state := r.clients[client]; state != nil && !state.capability && r.aliveLocked(client) && canAnswer(client) {
			return client
		}
	}
	return nil
}

func canAnswer(client Client) bool {
	if client == nil {
		return false
	}
	authorization := access.FromContext(client.Context())
	return authorization == nil || authorization.Allows(access.SessionControl)
}

// Controllers 仅返回仍观察本会话的控制端；能力进程和只读观察者不参加审批。
func (r *Registry) Controllers(sessionID string) []Client {
	r.mu.Lock()
	defer r.mu.Unlock()
	links := r.sessions[sessionID]
	if links == nil {
		return nil
	}
	var targets []Client
	for _, client := range r.order {
		if state := r.clients[client]; state != nil && !state.capability && links.watchers[client] && r.aliveLocked(client) && canAnswer(client) {
			targets = append(targets, client)
		}
	}
	return targets
}

// Forget：会话关闭，不再跟踪谁打开过它。
func (r *Registry) Forget(sessionID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.sessions, sessionID)
}

func (r *Registry) links(sessionID string) *links {
	l, ok := r.sessions[sessionID]
	if !ok {
		l = &links{watchers: map[Client]bool{}}
		r.sessions[sessionID] = l
	}
	return l
}
