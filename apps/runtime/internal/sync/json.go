/**
 * [INPUT]: 依赖 encoding/json。
 * [OUTPUT]: 提供允许空输入的 JSON 编解码函数。
 * [POS]: sync 的配置转换辅助，供 ConfigSync 解码模型与网关目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import "encoding/json"

func controlplaneMarshal(value any) ([]byte, error) {
	if value == nil {
		return nil, nil
	}
	return json.Marshal(value)
}

func controlplaneUnmarshal(data []byte, out any) error {
	if len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}
