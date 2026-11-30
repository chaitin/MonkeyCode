DROP TABLE client_dist_state, client_dist_releases;
-- 未清理的大包会阻止回退，不删除用户正在上传的文件。
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_index_check, ADD CHECK (index BETWEEN 0 AND 31);
ALTER TABLE resource_import_uploads DROP CONSTRAINT resource_import_uploads_total_size_check, ADD CHECK (total_size BETWEEN 1 AND 2147483648), DROP COLUMN purpose;
