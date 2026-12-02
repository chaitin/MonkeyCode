-- name: ReadState :one
SELECT s.mode, coalesce(o.value->'destination','{"kind":"instance"}'::jsonb)::jsonb AS destination,
 s.revision,coalesce(s.active::text,'')::text AS active_id,coalesce(s.previous::text,'')::text AS previous_id,
 coalesce(r.version,'')::text AS version,decode(o.value->>'secret','base64')::bytea AS secret
FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active
LEFT JOIN settings o ON o.key='object_storage' WHERE singleton;
-- name: SaveMode :execrows
UPDATE client_distribution SET mode=$1,revision=revision+1 WHERE singleton AND revision=$2;
-- name: SaveStorage :execrows
WITH changed AS (
 UPDATE client_distribution AS d SET revision=d.revision+1 WHERE d.singleton AND d.revision=sqlc.arg(revision) RETURNING d.singleton
)
INSERT INTO settings (key,value,updated_by_user_id)
SELECT 'object_storage',sqlc.arg(config)::jsonb,sqlc.arg(actor)::uuid FROM changed
ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_by_user_id=excluded.updated_by_user_id,updated_at=now();
-- name: RollbackRelease :execrows
UPDATE client_distribution SET active=previous,previous=active,revision=revision+1 WHERE singleton AND revision=$1 AND previous IS NOT NULL;
-- name: ReleaseConflict :one
SELECT EXISTS(SELECT 1 FROM client_releases WHERE publisher=$1 AND release_id=$2 AND digest<>$3);
-- name: InsertRelease :exec
INSERT INTO client_releases(id,publisher,release_id,digest,version,root_url,downloads,targets,actor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,sqlc.arg(actor_id)::uuid);
-- name: Activate :execrows
UPDATE client_distribution SET previous=active,active=sqlc.arg(release)::uuid,revision=revision+1 WHERE singleton AND revision=sqlc.arg(revision);
-- name: Source :one
SELECT mode,coalesce(r.root_url,'')::text AS root FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active WHERE singleton;
-- name: Downloads :one
SELECT (CASE WHEN mode='online' THEN $1::jsonb ELSE coalesce(r.downloads,'{}'::jsonb) END)::jsonb FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active WHERE singleton;
