CREATE TABLE expert_session_scopes (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id uuid NOT NULL,
    expert_id uuid REFERENCES experts(id) ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision > 0),
    scope_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    PRIMARY KEY (user_id, session_id)
);
CREATE OR REPLACE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement
FROM resource_access_grants;
