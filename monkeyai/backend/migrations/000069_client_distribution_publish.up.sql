ALTER TABLE resource_import_uploads ADD COLUMN purpose text NOT NULL DEFAULT 'resources' CHECK (purpose IN ('resources','client'));
ALTER TABLE resource_import_uploads DROP CONSTRAINT resource_import_uploads_total_size_check,
    ADD CONSTRAINT resource_import_uploads_total_size_check CHECK (total_size BETWEEN 1 AND CASE WHEN purpose='client' THEN 6442450944 ELSE 2147483648 END);
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_index_check, ADD CHECK (index BETWEEN 0 AND 95);
CREATE TABLE client_dist_releases (
    id uuid PRIMARY KEY, publisher text NOT NULL, release_id text NOT NULL, digest text NOT NULL,
    version text NOT NULL, root_url text NOT NULL, downloads jsonb NOT NULL, targets jsonb NOT NULL,
    actor uuid REFERENCES users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_dist_releases_identity ON client_dist_releases(publisher, release_id);
CREATE TABLE client_dist_state (
    singleton boolean PRIMARY KEY CHECK (singleton), mode text NOT NULL DEFAULT 'online' CHECK (mode IN ('online','offline')),
    destination jsonb NOT NULL DEFAULT '{"kind":"instance"}', secret bytea,
    active uuid REFERENCES client_dist_releases(id), previous uuid REFERENCES client_dist_releases(id), revision bigint NOT NULL DEFAULT 1
);
INSERT INTO client_dist_state(singleton) VALUES(true);
