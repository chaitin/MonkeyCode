/**
 * [INPUT]: 依据服务端一期上报契约和客户端同步预算。
 * [OUTPUT]: 提供报告体积、批次、重试与告警常量。
 * [POS]: reporting 的限制定义；采集与传输共享同一口径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import "time"

const (
	maxSnapshotItems      = 1000
	maxToolsPerTurn       = 500
	maxSkillsPerTurn      = 200
	maxInputTextChars     = 2000
	maxTurnsPerBatch      = 50
	maxCompressedBytes    = 4 << 20
	targetCompressedBytes = 1 << 20
	maxDecodedBytes       = 32 << 20
	backlogWarningBytes   = 50 << 20
	backlogWarningAge     = 7 * 24 * time.Hour
	policyInterval        = 5 * time.Minute
	deviceInterval        = 24 * time.Hour
	uploadInterval        = 2100 * time.Millisecond
	retryInitial          = 5 * time.Second
	retryMaximum          = 5 * time.Minute
	retryShelved          = 24 * time.Hour
)
