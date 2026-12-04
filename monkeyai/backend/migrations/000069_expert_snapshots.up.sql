BEGIN;
ALTER TABLE rules DROP CONSTRAINT rules_ownership_type_check,
    ADD COLUMN snapshot_expert_id uuid REFERENCES experts(id),
    ADD CONSTRAINT rules_ownership_type_check CHECK ((ownership_type IN ('user','system') AND snapshot_expert_id IS NULL)
        OR (ownership_type IN ('expert','system_expert') AND snapshot_expert_id IS NOT NULL));
ALTER TABLE skills DROP CONSTRAINT skills_ownership_type_check,
    ADD COLUMN snapshot_expert_id uuid REFERENCES experts(id),
    ADD CONSTRAINT skills_ownership_type_check CHECK ((ownership_type IN ('user','system') AND snapshot_expert_id IS NULL)
        OR (ownership_type IN ('expert','system_expert') AND snapshot_expert_id IS NOT NULL));
ALTER TABLE connectors DROP CONSTRAINT connectors_ownership_type_check,
    ADD COLUMN snapshot_expert_id uuid REFERENCES experts(id),
    ADD CONSTRAINT connectors_ownership_type_check CHECK ((ownership_type IN ('user','system') AND snapshot_expert_id IS NULL)
        OR (ownership_type IN ('expert','system_expert') AND snapshot_expert_id IS NOT NULL));
ALTER TABLE knowledge_bases DROP CONSTRAINT kb_ownership_type_check,
    ADD COLUMN snapshot_expert_id uuid REFERENCES experts(id),
    ADD CONSTRAINT kb_ownership_type_check CHECK ((ownership_type IN ('user','system') AND snapshot_expert_id IS NULL)
        OR (ownership_type IN ('expert','system_expert') AND snapshot_expert_id IS NOT NULL));

CREATE TABLE expert_snapshot_assets (
    kb_id uuid NOT NULL REFERENCES knowledge_bases(id),
    name text NOT NULL,
    object_namespace uuid NOT NULL,
    PRIMARY KEY (kb_id,name)
);
CREATE INDEX expert_snapshot_assets_namespace_idx ON expert_snapshot_assets(object_namespace);

CREATE VIEW expert_snapshot_links AS
SELECT 'rule'::text AS resource_type,d.id AS resource_id,x.expert_id
FROM expert_rules x JOIN rules d ON d.id=x.rule_id AND d.snapshot_expert_id=x.expert_id
UNION ALL
SELECT 'skill'::text AS resource_type,d.id AS resource_id,x.expert_id
FROM expert_skills x JOIN skills d ON d.id=x.skill_id AND d.snapshot_expert_id=x.expert_id
UNION ALL
SELECT 'connector'::text AS resource_type,d.id AS resource_id,x.expert_id
FROM expert_connectors x JOIN connectors d ON d.id=x.connector_id AND d.snapshot_expert_id=x.expert_id
UNION ALL
SELECT 'kb'::text AS resource_type,d.id AS resource_id,x.expert_id
FROM expert_knowledge_bases x JOIN knowledge_bases d ON d.id=x.kb_id AND d.snapshot_expert_id=x.expert_id;

DROP VIEW effective_resource_grants;
CREATE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement
FROM resource_access_grants
UNION ALL
SELECT 'kb', k.id, g.user_id, g.group_id, g.all_users, 'read_only', 'optional'
FROM resource_access_grants g
JOIN experts e ON g.resource_type = 'expert' AND e.id = g.resource_id
JOIN expert_knowledge_bases x ON x.expert_id = e.id
JOIN knowledge_bases k ON k.id = x.kb_id
WHERE e.ownership_type = 'user' AND e.enabled AND e.deleted_at IS NULL
    AND k.ownership_type = 'user' AND k.owner_user_id = e.owner_user_id AND k.enabled
UNION ALL
SELECT x.resource_type,x.resource_id,g.user_id,g.group_id,g.all_users,'read_only','optional'
FROM expert_snapshot_links x JOIN experts e ON x.expert_id=e.id
JOIN resource_access_grants g ON g.resource_type='expert' AND g.resource_id=e.id
WHERE e.enabled AND e.deleted_at IS NULL
UNION ALL
SELECT x.resource_type,x.resource_id,e.owner_user_id,NULL::uuid,false,'read_only','optional'
FROM expert_snapshot_links x JOIN experts e ON x.expert_id=e.id
WHERE e.ownership_type='user' AND e.enabled AND e.deleted_at IS NULL;
COMMIT;
