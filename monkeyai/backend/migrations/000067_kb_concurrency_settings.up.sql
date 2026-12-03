ALTER TABLE settings DROP CONSTRAINT settings_key_check;
ALTER TABLE settings ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency'));
