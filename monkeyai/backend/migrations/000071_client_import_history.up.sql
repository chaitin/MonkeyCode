BEGIN;
ALTER VIEW resource_import_history RENAME TO resource_batch_history;
CREATE VIEW resource_import_history AS
SELECT id, created_at, data FROM resource_batch_history
UNION ALL
SELECT r.id, r.created_at, jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'actor_user_id', r.actor,
    'publisher', r.publisher, 'release_id', r.release_id,
    'status', 'succeeded', 'version', 0, 'result_counts', '{}'::jsonb,
    'client_release', jsonb_build_object('version', r.version, 'targets', r.targets)
) AS data FROM client_releases r;
CREATE INDEX client_releases_history_idx ON client_releases (created_at DESC, id DESC);
COMMIT;
