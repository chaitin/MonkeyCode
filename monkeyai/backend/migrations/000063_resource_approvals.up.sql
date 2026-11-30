ALTER TABLE settings DROP CONSTRAINT settings_key_check,
 ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy'));
CREATE TABLE approval_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), requester_id uuid NOT NULL REFERENCES users(id),
 action text NOT NULL, resource_type text NOT NULL, resource_id uuid NOT NULL,
 summary jsonb NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 reviewer_id uuid REFERENCES users(id), reason text NOT NULL DEFAULT '', decided_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approval_inbox ON approval_requests(status, created_at DESC);
CREATE INDEX approval_owner ON approval_requests(requester_id, created_at DESC);
CREATE TABLE resource_drafts (
 resource_type text NOT NULL, resource_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES users(id),
 approval_id uuid NOT NULL UNIQUE REFERENCES approval_requests(id), payload jsonb NOT NULL,
 PRIMARY KEY(resource_type,resource_id)
);
CREATE VIEW review_resource_inventory AS
SELECT 'model'::text AS kind, id, owner_user_id, display_name AS name, updated_at FROM models WHERE ownership_type='user' AND deleted_at IS NULL
UNION ALL
SELECT 'rule'::text AS kind, id, owner_user_id, name AS name, updated_at FROM rules WHERE ownership_type='user' AND deleted_at IS NULL
UNION ALL
SELECT 'expert'::text AS kind, id, owner_user_id, name AS name, updated_at FROM experts WHERE ownership_type='user' AND deleted_at IS NULL
UNION ALL
SELECT 'skill'::text AS kind, id, owner_user_id, name AS name, updated_at FROM skills WHERE ownership_type='user' AND deleted_at IS NULL
UNION ALL
SELECT 'connector'::text AS kind, id, owner_user_id, name AS name, updated_at FROM connectors WHERE ownership_type='user' AND deleted_at IS NULL
UNION ALL
SELECT 'kb'::text AS kind, id, owner_user_id, name AS name, updated_at FROM knowledge_bases WHERE ownership_type='user';

CREATE TABLE approval_share_items (
 approval_id uuid NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
 resource_type text NOT NULL CHECK (resource_type IN ('model','kb','skill','expert','connector','rule')),
 resource_id uuid NOT NULL,
 subject_type text NOT NULL CHECK (subject_type IN ('user','group')),
 subject_id uuid NOT NULL,
 access_level text NOT NULL CHECK (access_level = 'read_only' OR (resource_type='kb' AND access_level='read_write')),
 withdrawn_at timestamptz,
 PRIMARY KEY (approval_id,resource_type,resource_id,subject_type,subject_id)
);
CREATE INDEX approval_share_resource ON approval_share_items(resource_type,resource_id,approval_id);

-- Read projection only. A decision never executes the display summary.
CREATE VIEW approval_request_details AS
SELECT a.id,a.requester_id,u.name AS requester,a.action,a.resource_type,a.resource_id,
       a.summary || CASE WHEN a.action IN ('share','permissions') THEN jsonb_build_object('items',COALESCE(targets.items,'[]'::jsonb)) ELSE '{}'::jsonb END AS summary,
       a.status,a.reviewer_id,a.reason,a.decided_at,a.created_at,a.updated_at,
       a.status <> 'rejected' AND COALESCE(targets.waiting,false) AS waiting_for_content
FROM approval_requests a JOIN users u ON u.id=a.requester_id
LEFT JOIN LATERAL (
 SELECT jsonb_agg(jsonb_build_object('type',i.resource_type,'id',i.resource_id,'subject_type',i.subject_type,'subject_id',i.subject_id,'access_level',i.access_level,'withdrawn',i.withdrawn_at IS NOT NULL) ORDER BY i.resource_type,i.resource_id,i.subject_type,i.subject_id) AS items,
        bool_or(i.withdrawn_at IS NULL AND d.resource_id IS NOT NULL AND f.id IS NULL) AS waiting
 FROM approval_share_items i
 LEFT JOIN resource_drafts d ON d.resource_type=i.resource_type AND d.resource_id=i.resource_id AND d.owner_id=a.requester_id
 LEFT JOIN review_resource_inventory f ON f.kind=i.resource_type AND f.id=i.resource_id
 WHERE i.approval_id=a.id
) targets ON true;
