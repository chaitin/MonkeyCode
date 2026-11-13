// [INPUT]: 依赖资源 UUID 校验与会话选择上限。
// [OUTPUT]: 提供内置知识库服务标识和规范化的会话知识库选择。
// [POS]: 知识库选择的持久契约；空选择关闭知识库，不沿用旧连接器总开关。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"errors"
	"fmt"
)

const KnowledgeBaseConnectorID = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"

// 服务端 kb_search 一次最多检索 50 个知识库。
const KnowledgeSelectionLimit = 50

func ValidateKnowledgeSelection(ids []string) ([]string, error) {
	if len(ids) > KnowledgeSelectionLimit {
		return nil, fmt.Errorf("知识库选择最多 %d 项", KnowledgeSelectionLimit)
	}
	var result []string
	seen := map[string]bool{}
	for _, id := range ids {
		clean, err := ResourceID(id)
		if err != nil {
			return nil, errors.New("无效的知识库标识")
		}
		if !seen[clean] {
			result = append(result, clean)
			seen[clean] = true
		}
	}
	return result, nil
}
