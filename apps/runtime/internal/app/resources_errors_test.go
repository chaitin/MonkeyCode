/**
 * [INPUT]: 依赖技能上传错误转换和控制面拒绝哨兵。
 * [OUTPUT]: 验证 RPC 保留具体拒绝原因，其他错误仍交给原有边界。
 * [POS]: 技能上传控制面到界面的错误契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package app

import (
	"errors"
	"fmt"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func TestSkillUploadErrorPreservesSpecificReason(t *testing.T) {
	for _, failure := range []error{controlplane.ErrSkillPackageRejected, fmt.Errorf("%w: 技能包包含根目录外文件", controlplane.ErrSkillPackageRejected)} {
		var rpc *jsonrpc.Error
		if !errors.As(skillUploadError(failure), &rpc) {
			t.Fatal("missing RPC error")
		}
		if rpc.Data.(map[string]any)["reason"] != failure.Error() {
			t.Fatalf("lost reason: %#v", rpc.Data)
		}
	}
	failure := errors.New("skill_content_too_large")
	if skillUploadError(failure) != failure {
		t.Fatal("changed local validation error")
	}
}
