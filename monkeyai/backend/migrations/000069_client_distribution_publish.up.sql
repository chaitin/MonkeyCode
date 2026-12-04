BEGIN;
ALTER TABLE resource_import_uploads ADD COLUMN purpose text NOT NULL DEFAULT 'resources' CHECK (purpose IN ('resources','client'));
ALTER TABLE resource_import_uploads DROP CONSTRAINT resource_import_uploads_total_size_check,
    ADD CONSTRAINT resource_import_uploads_total_size_check CHECK (total_size BETWEEN 1 AND CASE WHEN purpose='client' THEN 6442450944 ELSE 2147483648 END);
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_index_check, ADD CHECK (index BETWEEN 0 AND 95);
CREATE TABLE client_releases (
    id uuid PRIMARY KEY, publisher text NOT NULL, release_id text NOT NULL, digest text NOT NULL,
    version text NOT NULL, root_url text NOT NULL, downloads jsonb NOT NULL, targets jsonb NOT NULL,
    actor uuid REFERENCES users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_releases_identity ON client_releases(publisher, release_id);
CREATE INDEX client_releases_history_idx ON client_releases (created_at DESC, id DESC);
CREATE TABLE client_distribution (
    singleton boolean PRIMARY KEY CHECK (singleton), mode text NOT NULL DEFAULT 'offline' CHECK (mode IN ('online','offline')),
    active uuid REFERENCES client_releases(id), previous uuid REFERENCES client_releases(id), revision bigint NOT NULL DEFAULT 1
);
-- 与原分步迁移完成后的初始修订号一致。
INSERT INTO client_distribution(singleton,revision) VALUES(true,2);

ALTER TABLE settings DROP CONSTRAINT settings_key_check,
    ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency','object_storage'));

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
COMMIT;
