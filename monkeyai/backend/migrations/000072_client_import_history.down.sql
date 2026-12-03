BEGIN;
DROP INDEX client_releases_history_idx;
DROP VIEW resource_import_history;
ALTER VIEW resource_batch_history RENAME TO resource_import_history;
COMMIT;
