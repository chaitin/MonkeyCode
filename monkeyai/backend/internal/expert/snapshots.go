package expert

import (
	"context"
	"fmt"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/expert/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

// 在保存关联的事务内转换存量引用；已绑定的快照保留 ID 和接收者自己的凭据。
func FreezeLinks(ctx context.Context, tx pgx.Tx, expertID string) (bool, error) {
	q := sqlc.New(tx)
	deps, err := q.UnfrozenDependencies(ctx, expertID)
	if err != nil {
		return false, err
	}
	for _, dep := range deps {
		a := sqlc.SnapshotRuleParams{Expert: expertID, Src: dep.DepID, Dst: resource.ID()}
		var n int64
		switch dep.DepKind {
		case "rule":
			n, err = q.SnapshotRule(ctx, a)
		case "skill":
			n, err = q.SnapshotSkill(ctx, sqlc.SnapshotSkillParams(a))
		case "connector":
			n, err = q.SnapshotConnector(ctx, sqlc.SnapshotConnectorParams(a))
		case "kb":
			n, err = q.SnapshotKnowledge(ctx, sqlc.SnapshotKnowledgeParams(a))
		default:
			return false, fmt.Errorf("未知的专家依赖类型：%s", dep.DepKind)
		}
		if err != nil {
			return false, err
		}
		if n != 1 {
			return false, resource.InvalidCode("expert_dependency_unavailable", "依赖不可用或不属于专家所有者，请移除该资源后再保存")
		}
		switch dep.DepKind {
		case "connector":
			err = q.SnapshotConnectorTools(ctx, sqlc.SnapshotConnectorToolsParams{Src: a.Src, Dst: a.Dst})
		case "kb":
			err = q.SnapshotKnowledgeContents(ctx, sqlc.SnapshotKnowledgeContentsParams{Src: a.Src, Dst: a.Dst})
		}
		if err != nil {
			return false, err
		}
		if err = q.SnapshotTags(ctx, sqlc.SnapshotTagsParams{Src: a.Src, Dst: a.Dst, Kind: dep.DepKind}); err != nil {
			return false, err
		}
	}
	return len(deps) > 0, nil
}
