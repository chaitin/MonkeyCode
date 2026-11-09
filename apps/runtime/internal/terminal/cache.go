// [INPUT]: 依赖终端事件序号、profile 总量及退出保留期限。
// [OUTPUT]: 保存有界历史及有限旧实例；过期后只保留末次槽位摘要。
// [POS]: 管理器锁内的缓存规则；慢附着不持有整份历史快照。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

func (m *Manager) dropFirst(t *instance) {
	if len(t.cache) == 0 {
		return
	}
	n := len(t.cache[0].Data)
	t.cache[0] = Event{}
	t.cache = t.cache[1:]
	t.cacheBytes -= n
	m.cacheBytes -= n
	m.cacheEvents--
}

func (m *Manager) append(t *instance, event Event) {
	t.sequence++
	m.order++
	event.Seq = t.sequence
	event.order = m.order
	t.cache = append(t.cache, event)
	t.cacheBytes += len(event.Data)
	m.cacheBytes += len(event.Data)
	m.cacheEvents++
	for t.cacheBytes > MaxOutputBytes || len(t.cache) > MaxOutputEvents {
		m.dropFirst(t)
	}
	for m.cacheBytes > MaxTotalOutputBytes || m.cacheEvents > MaxTotalOutputEvents {
		var oldest *instance
		for _, candidate := range m.instances {
			if len(candidate.cache) == 0 {
				continue
			}
			if oldest == nil || candidate.released && !oldest.released || candidate.released == oldest.released && candidate.cache[0].order < oldest.cache[0].order {
				oldest = candidate
			}
		}
		if oldest == nil {
			break
		}
		m.dropFirst(oldest)
	}
	m.notify(t)
}

func (m *Manager) expire() {
	now := m.options.now()
	watching := make(map[*instance]bool, len(m.connections))
	for _, c := range m.connections {
		if !c.invalid && c.term != nil {
			watching[c.term] = true
		}
	}
	retained := 0
	for _, t := range m.instances {
		if !t.released {
			continue
		}
		if !t.ended.IsZero() && now.Sub(t.ended) >= OutputRetention {
			m.cacheBytes -= t.cacheBytes
			m.cacheEvents -= len(t.cache)
			t.cacheBytes = 0
			t.cache = nil
			if !watching[t] {
				m.retire(t)
				continue
			}
		}
		retained++
	}
	for retained > MaxRetainedTerminals {
		var oldest *instance
		for _, t := range m.instances {
			if t.released && !watching[t] && (oldest == nil || t.ended.Before(oldest.ended)) {
				oldest = t
			}
		}
		if oldest == nil {
			break
		}
		m.retire(oldest)
		retained--
	}
}

func (m *Manager) retire(t *instance) {
	if s := m.slots[slotKey(t.session.ID, t.request.Slot)]; s.current == t {
		s.last = &retired{request: t.request, state: m.state(t)}
		s.last.state.FirstSeq = t.sequence + 1
		s.current = nil
	}
	m.cacheBytes -= t.cacheBytes
	m.cacheEvents -= len(t.cache)
	delete(m.instances, t.request.TerminalID)
}

// Read 只取有限个事件，返回同一锁内取得的状态与唤醒信号。
func (m *Manager) Read(identity Identity, after uint64, maximum int) ([]Event, State, <-chan struct{}, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.expire()
	t, err := m.find(identity)
	if err != nil {
		return nil, State{}, nil, err
	}
	state := m.state(t)
	if after > t.sequence || after > MaxSafeInteger {
		return nil, state, nil, failure("invalid_terminal_sequence")
	}
	if after+1 < state.FirstSeq {
		return nil, state, nil, failure("terminal_history_lost")
	}
	maximum = min(max(maximum, 1), 16)
	events := make([]Event, 0, maximum)
	for _, event := range t.cache {
		if event.Seq > after {
			events = append(events, event)
			if len(events) == maximum {
				break
			}
		}
	}
	return events, state, t.changed, nil
}
