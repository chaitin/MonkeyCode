DROP TRIGGER IF EXISTS clear_prompt_audit ON rules;
DROP TRIGGER IF EXISTS clear_prompt_audit ON skills;
DROP FUNCTION IF EXISTS clear_prompt_audit();
ALTER TABLE rules DROP COLUMN IF EXISTS audit_safe, DROP COLUMN IF EXISTS audit_reason;
ALTER TABLE skills DROP COLUMN IF EXISTS audit_safe, DROP COLUMN IF EXISTS audit_reason;
