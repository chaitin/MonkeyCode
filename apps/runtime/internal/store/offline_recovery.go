// [INPUT]: 已退出运行时的账号目录、明确指定的会话和操作系统账号锁。
// [OUTPUT]: RecoverCheckpointOffline 核对已提交日志的终点，仅在证实旧检查点可恢复时写入。
// [POS]: 旧客户端的支持入口。临时投影置于系统临时目录，已提交检查点后的事件由客户端打开时重放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"errors"
	"fmt"
	"os"

	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

// RecoverCheckpointOffline 取得账号锁，核对一个已存在的会话。健康会话返回 false。
func RecoverCheckpointOffline(profileDir, id string) (bool, error) {
	lock, err := profilelock.Acquire(profileDir)
	if err != nil {
		return false, fmt.Errorf("无法取得账号锁，请从托盘完全退出 MonkeyAI 后重试：%w", err)
	}
	defer lock.Release()
	s, err := NewStore(profileDir, nil)
	if err != nil {
		return false, err
	}
	plan, err := s.plan(id)
	if err != nil {
		return false, err
	}
	if plan == nil {
		return false, errors.New("会话目录不存在")
	}
	files, ok := sessionFiles(plan.path)
	if !ok {
		return false, errors.New("无法读取会话文件")
	}
	if plan.valid {
		return false, nil
	}
	if !plan.canRecoverCheckpoint(files) {
		return false, errors.New("该会话的检查点或回放不符合本次恢复条件，已保留原文件")
	}
	tmp, err := os.CreateTemp("", "monkeyai-replay-*.tmp")
	if err != nil {
		return false, err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Close(); err != nil {
		return false, err
	}
	st := s.rebuildState(plan)
	end, err := s.replayEvents(st, plan.eventPath, tmp.Name())
	if err == nil {
		return false, plan.checkEventEnd(end, st.lastSeq)
	}
	var bad invalidRecord
	if !errors.As(err, &bad) || bad.offset >= *plan.saved.EventsOffset {
		return false, err
	}
	if err := plan.recoverCheckpoint(files, tmp.Name(), bad); err != nil {
		return false, err
	}
	return true, nil
}
