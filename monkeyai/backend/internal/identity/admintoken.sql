-- name: AuthenticateAdminToken :one
SELECT t.id AS token_id, u.id, u.name, u.email,
       coalesce(nullif(btrim(u.custom_avatar_url), ''), nullif(btrim(u.avatar_url), ''), '')::text AS avatar_url,
       u.role, u.status, u.joined_at, u.last_login_at
FROM admin_api_tokens t JOIN users u ON u.id = t.created_by
WHERE t.secret_hash = $1 AND NOT t.disabled AND t.expires_at > now()
  AND u.status = 'active' AND u.deleted_at IS NULL;

-- name: ListAdminTokens :many
SELECT t.id, t.name, t.created_by, u.name AS creator_name, t.expires_at, t.disabled
FROM admin_api_tokens t JOIN users u ON u.id = t.created_by
ORDER BY t.created_at DESC, t.id;

-- name: CreateAdminToken :one
INSERT INTO admin_api_tokens (name, created_by, secret_hash, expires_at)
VALUES ($1, $2, $3, $4) RETURNING id;

-- name: LockAdminToken :one
SELECT t.id, t.name, t.created_by, u.name AS creator_name, t.expires_at, t.disabled
FROM admin_api_tokens t JOIN users u ON u.id = t.created_by
WHERE t.id = $1 FOR UPDATE OF t;

-- name: RenewAdminToken :exec
UPDATE admin_api_tokens SET expires_at = $2 WHERE id = $1;

-- name: RotateAdminToken :exec
UPDATE admin_api_tokens SET secret_hash = $2 WHERE id = $1;

-- name: SetAdminTokenDisabled :exec
UPDATE admin_api_tokens SET disabled = $2 WHERE id = $1;

-- name: DeleteAdminToken :exec
DELETE FROM admin_api_tokens WHERE id = $1;
