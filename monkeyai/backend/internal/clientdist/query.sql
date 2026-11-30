-- name: ReadState :one
SELECT s.mode,s.destination,s.revision,coalesce(s.active::text,'')::text AS active_id,coalesce(s.previous::text,'')::text AS previous_id,coalesce(r.version,'')::text AS version,s.secret FROM client_dist_state s LEFT JOIN client_dist_releases r ON r.id=s.active WHERE singleton;
-- name: SaveState :execrows
UPDATE client_dist_state SET mode=$1,destination=$2,secret=$3,revision=revision+1 WHERE singleton AND revision=$4;
-- name: RollbackRelease :execrows
UPDATE client_dist_state SET active=previous,previous=active,revision=revision+1 WHERE singleton AND revision=$1 AND previous IS NOT NULL;
-- name: ReleaseConflict :one
SELECT EXISTS(SELECT 1 FROM client_dist_releases WHERE publisher=$1 AND release_id=$2 AND digest<>$3);
-- name: InsertRelease :exec
INSERT INTO client_dist_releases(id,publisher,release_id,digest,version,root_url,downloads,targets,actor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,sqlc.arg(actor_id)::uuid);
-- name: Activate :execrows
UPDATE client_dist_state SET previous=active,active=sqlc.arg(release)::uuid,revision=revision+1 WHERE singleton AND revision=sqlc.arg(revision);
-- name: Source :one
SELECT mode,coalesce(r.root_url,'')::text AS root FROM client_dist_state s LEFT JOIN client_dist_releases r ON r.id=s.active WHERE singleton;
-- name: Downloads :one
SELECT (CASE WHEN mode='online' THEN $1::jsonb ELSE coalesce(r.downloads,'{}'::jsonb) END)::jsonb FROM client_dist_state s LEFT JOIN client_dist_releases r ON r.id=s.active WHERE singleton;
