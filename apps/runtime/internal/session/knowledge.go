// [INPUT]: 依赖账号连接器目录的服务端知识库调用能力。
// [OUTPUT]: 校验当前服务器可执行知识库工具。
// [POS]: 会话知识库的准备边界；库权限由 knowledge.Gateway 校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func (l *Library) validateKnowledgeService() error {
	if l.source != nil {
		for _, connector := range l.source.Connectors() {
			if connector["id"] == store.KnowledgeBaseConnectorID && resourcesync.IsCallableConnector(connector) {
				return nil
			}
		}
	}
	return errors.New("当前服务器的知识库调用能力暂不可用，请刷新后重试")
}
