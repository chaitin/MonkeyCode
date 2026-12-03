BEGIN;
ALTER TABLE settings DROP CONSTRAINT settings_key_check,
 ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency','object_storage'));
-- 旧版未记录配置人；已有自定义目标时以实例管理员作为迁移记录的所有者。
INSERT INTO settings (key,value,updated_by_user_id)
SELECT 'object_storage',jsonb_strip_nulls(jsonb_build_object('destination',destination,'secret',encode(secret,'base64'))),
 (SELECT id FROM users WHERE role='admin' ORDER BY (deleted_at IS NULL) DESC,created_at,id LIMIT 1)
FROM client_distribution WHERE destination <> '{"kind":"instance"}'::jsonb OR secret IS NOT NULL;
ALTER TABLE client_distribution DROP COLUMN destination, DROP COLUMN secret;
COMMIT;
