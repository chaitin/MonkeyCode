BEGIN;
-- 未清理的大包会阻止回退，不删除用户正在上传的文件。
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_index_check, ADD CHECK (index BETWEEN 0 AND 31);
ALTER TABLE resource_import_uploads DROP CONSTRAINT resource_import_uploads_total_size_check, ADD CHECK (total_size BETWEEN 1 AND 2147483648), DROP COLUMN purpose;

DROP VIEW resource_import_history;
ALTER VIEW resource_batch_history RENAME TO resource_import_history;
DELETE FROM settings WHERE key='object_storage';
ALTER TABLE settings DROP CONSTRAINT settings_key_check,
    ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency'));
DROP TABLE client_distribution, client_releases;
COMMIT;
