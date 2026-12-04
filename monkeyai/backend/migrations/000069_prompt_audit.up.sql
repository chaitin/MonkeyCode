ALTER TABLE rules ADD COLUMN IF NOT EXISTS audit_safe boolean, ADD COLUMN IF NOT EXISTS audit_reason text;
ALTER TABLE skills ADD COLUMN IF NOT EXISTS audit_safe boolean, ADD COLUMN IF NOT EXISTS audit_reason text;

CREATE OR REPLACE FUNCTION clear_prompt_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.audit_safe := NULL;
    NEW.audit_reason := NULL;
    RETURN NEW;
END;
$$;
-- Cover console, agent, approval and import writes, but not the audit-only update.
DROP TRIGGER IF EXISTS clear_prompt_audit ON rules;
CREATE TRIGGER clear_prompt_audit BEFORE UPDATE OF revision, name, description, content, enabled ON rules
    FOR EACH ROW EXECUTE FUNCTION clear_prompt_audit();
DROP TRIGGER IF EXISTS clear_prompt_audit ON skills;
CREATE TRIGGER clear_prompt_audit BEFORE UPDATE OF revision, name, description, package_sha256, package_s3_key, enabled ON skills
    FOR EACH ROW EXECUTE FUNCTION clear_prompt_audit();
