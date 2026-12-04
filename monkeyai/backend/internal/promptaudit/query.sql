-- name: RulePrompt :one
SELECT content FROM rules WHERE id = $1 AND deleted_at IS NULL;

-- name: SaveRuleAudit :execrows
UPDATE rules SET audit_safe = sqlc.arg(safe)::boolean, audit_reason = sqlc.narg(reason)::text WHERE id = sqlc.arg(id) AND deleted_at IS NULL;

-- name: SaveSkillAudit :execrows
UPDATE skills SET audit_safe = sqlc.arg(safe)::boolean, audit_reason = sqlc.narg(reason)::text WHERE id = sqlc.arg(id) AND deleted_at IS NULL;
