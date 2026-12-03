BEGIN;
ALTER TABLE client_distribution ADD COLUMN destination jsonb NOT NULL DEFAULT '{"kind":"instance"}', ADD COLUMN secret bytea;
UPDATE client_distribution SET destination=s.value->'destination', secret=decode(s.value->>'secret','base64')
FROM settings s WHERE s.key='object_storage';
DELETE FROM settings WHERE key='object_storage';
ALTER TABLE settings DROP CONSTRAINT settings_key_check,
 ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency'));
COMMIT;
