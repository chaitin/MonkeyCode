/**
 * [INPUT]: 依赖当前 ConfigSync 的公开品牌接口与生命周期锁。
 * [OUTPUT]: 提供品牌内存快照、并发请求合并、失败保留和变化通知。退出时取消在途读取。
 * [POS]: 身份同步独立于模型目录版本；每次会话输入重新验证，定时刷新覆盖自主轮次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

// Branding returns a copy; this cache belongs to one account/server runtime.
func (c *ConfigSync) Branding() *controlplane.Branding {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.branding == nil {
		return nil
	}
	value := *c.branding
	return &value
}

// RefreshBranding always revalidates before user input. Concurrent callers join
// the same bounded request; failures retain this server's last valid identity.
func (c *ConfigSync) RefreshBranding(ctx context.Context) {
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return
	}
	if c.brandingRun != nil {
		done := c.brandingRun
		c.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
		}
		return
	}
	done := make(chan struct{})
	c.brandingRun = done
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.brandingRun = nil
		close(done)
		c.mu.Unlock()
	}()
	read, cancelRead := c.readContext(ctx)
	value, err := c.o.API.Branding(read)
	cancelRead()
	c.mu.Lock()
	stopped := c.stopped
	changed := false
	if err == nil && !stopped {
		changed = c.branding == nil || *c.branding != *value
		c.branding = value
	}
	c.mu.Unlock()
	if stopped {
		return
	}
	if err != nil {
		c.log("品牌同步失败：" + err.Error())
	} else if changed && c.OnChanged != nil {
		c.OnChanged()
	}
}
