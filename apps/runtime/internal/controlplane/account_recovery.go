// [INPUT]: 依赖控制面请求的最终鉴权结果及请求开始顺序。
// [OUTPUT]: 提供 Recovery 和共享的账号恢复状态；状态变化通知配置视图。
// [POS]: 同一账号的控制面传输共用一份状态，设备票据和第三方凭证有各自的恢复流程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
)

// accountRecovery 区分续期暂不可用和续期后仍被拒绝的账号请求。
func accountRecovery(err error) string {
	var failure *Error
	if errors.As(err, &failure) {
		switch {
		case failure.Status == http.StatusUnauthorized:
			return "sign_in"
		case failure.Status == 0 && failure.Code == "token_refresh_failed":
			return "retry"
		}
	}
	return ""
}

type accountState struct {
	started atomic.Uint64
	mu      sync.Mutex
	last    uint64
	action  string
}

// Recovery 返回当前账号需要的恢复动作；空值表示没有待恢复的鉴权失败。
func (a *API) Recovery() string {
	a.account.mu.Lock()
	defer a.account.mu.Unlock()
	return a.account.action
}

// 同一次 401 自动换 token 只发布最终结果。晚到的旧响应不能覆盖新请求验证过的状态。
func (a *API) observeAccount(sequence uint64, err error) {
	action := accountRecovery(err)
	if err != nil && action == "" {
		return
	}
	s := a.account
	s.mu.Lock()
	if sequence <= s.last {
		s.mu.Unlock()
		return
	}
	changed := s.action != action
	s.last, s.action = sequence, action
	s.mu.Unlock()
	if changed && a.OnAccountChanged != nil {
		a.OnAccountChanged()
	}
}
