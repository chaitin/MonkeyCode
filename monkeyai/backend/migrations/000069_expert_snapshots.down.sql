BEGIN;
CREATE OR REPLACE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement
FROM resource_access_grants
UNION ALL
SELECT 'kb', k.id, g.user_id, g.group_id, g.all_users, 'read_only', 'optional'
FROM resource_access_grants g
JOIN experts e ON g.resource_type = 'expert' AND e.id = g.resource_id
JOIN expert_knowledge_bases x ON x.expert_id = e.id
JOIN knowledge_bases k ON k.id = x.kb_id
WHERE e.ownership_type = 'user' AND e.enabled AND e.deleted_at IS NULL
    AND k.ownership_type = 'user' AND k.owner_user_id = e.owner_user_id AND k.enabled;
DROP VIEW expert_snapshot_links;
DROP TABLE expert_snapshot_assets;
-- 如已有快照，所有权约束会阻止有损降级。
ALTER TABLE rules DROP CONSTRAINT rules_ownership_type_check, DROP COLUMN snapshot_expert_id,
    ADD CONSTRAINT rules_ownership_type_check CHECK (ownership_type IN ('user','system'));
ALTER TABLE skills DROP CONSTRAINT skills_ownership_type_check, DROP COLUMN snapshot_expert_id,
    ADD CONSTRAINT skills_ownership_type_check CHECK (ownership_type IN ('user','system'));
ALTER TABLE connectors DROP CONSTRAINT connectors_ownership_type_check, DROP COLUMN snapshot_expert_id,
    ADD CONSTRAINT connectors_ownership_type_check CHECK (ownership_type IN ('user','system'));
ALTER TABLE knowledge_bases DROP CONSTRAINT kb_ownership_type_check, DROP COLUMN snapshot_expert_id,
    ADD CONSTRAINT kb_ownership_type_check CHECK (ownership_type IN ('user','system'));
COMMIT;
