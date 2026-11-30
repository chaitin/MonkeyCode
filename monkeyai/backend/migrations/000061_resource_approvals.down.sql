DO $$ BEGIN
 IF EXISTS (SELECT FROM approval_requests) OR EXISTS (SELECT FROM settings WHERE key = 'member_resource_policy') THEN
 RAISE EXCEPTION 'resource approvals or policy exist; refusing data loss'; END IF;
END $$;
DROP VIEW approval_request_details;
DROP TABLE approval_share_items;
DROP VIEW review_resource_inventory;
DROP TABLE resource_drafts;
DROP TABLE approval_requests;
ALTER TABLE settings DROP CONSTRAINT settings_key_check, ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network'));
