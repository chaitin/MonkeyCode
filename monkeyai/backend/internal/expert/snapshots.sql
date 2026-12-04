-- name: UnfrozenDependencies :many
SELECT dep.kind::text, dep.id::text FROM (
    SELECT 'rule' AS kind, d.id FROM expert_rules x JOIN rules d ON d.id=x.rule_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id IS DISTINCT FROM x.expert_id
    UNION ALL
    SELECT 'skill' AS kind, d.id FROM expert_skills x JOIN skills d ON d.id=x.skill_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id IS DISTINCT FROM x.expert_id
    UNION ALL
    SELECT 'connector' AS kind, d.id FROM expert_connectors x JOIN connectors d ON d.id=x.connector_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id IS DISTINCT FROM x.expert_id
    UNION ALL
    SELECT 'kb' AS kind, d.id FROM expert_knowledge_bases x JOIN knowledge_bases d ON d.id=x.kb_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id IS DISTINCT FROM x.expert_id
) dep ORDER BY dep.kind, dep.id;

-- name: SnapshotOptions :many
SELECT jsonb_build_object('kind', kind, 'id', id, 'name', name, 'description', description) FROM (
    SELECT 'rule' AS kind,d.id,d.name,d.description FROM expert_rules x JOIN rules d ON d.id=x.rule_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id=x.expert_id
    UNION ALL
    SELECT 'skill' AS kind,d.id,d.name,d.description FROM expert_skills x JOIN skills d ON d.id=x.skill_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id=x.expert_id
    UNION ALL
    SELECT 'connector' AS kind,d.id,d.name,d.description FROM expert_connectors x JOIN connectors d ON d.id=x.connector_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id=x.expert_id
    UNION ALL
    SELECT 'kb' AS kind,d.id,d.name,d.description FROM expert_knowledge_bases x JOIN knowledge_bases d ON d.id=x.kb_id
    WHERE x.expert_id=$1 AND d.snapshot_expert_id=x.expert_id
) options ORDER BY kind,name,id;

-- name: SnapshotRule :execrows
WITH copied AS (
    INSERT INTO rules (id, snapshot_expert_id, owner_user_id, ownership_type, name, description, content, enabled, name_i18n, description_i18n)
    SELECT sqlc.arg(dst)::uuid, e.id, e.owner_user_id,
        CASE WHEN e.ownership_type='system' THEN 'system_expert' ELSE 'expert' END,
        d.name, d.description, d.content, d.enabled, d.name_i18n, d.description_i18n
    FROM rules d JOIN experts e ON e.id=sqlc.arg(expert)::uuid
    WHERE d.id=sqlc.arg(src)::uuid AND d.deleted_at IS NULL AND (
        (e.ownership_type='system' AND d.ownership_type IN ('system','system_expert')) OR
        (e.ownership_type='user' AND d.ownership_type='user' AND d.owner_user_id=e.owner_user_id AND d.enabled))
    FOR SHARE OF d RETURNING id
)
UPDATE expert_rules x SET rule_id=copied.id FROM copied
WHERE x.expert_id=sqlc.arg(expert) AND x.rule_id=sqlc.arg(src);

-- name: SnapshotSkill :execrows
WITH copied AS (
    INSERT INTO skills (id, snapshot_expert_id, owner_user_id, ownership_type, name, description, enabled, name_i18n, description_i18n, package_file_name, package_s3_key, package_size_bytes, package_sha256, file_count)
    SELECT sqlc.arg(dst)::uuid, e.id, e.owner_user_id,
        CASE WHEN e.ownership_type='system' THEN 'system_expert' ELSE 'expert' END,
        d.name, d.description, d.enabled, d.name_i18n, d.description_i18n, d.package_file_name, d.package_s3_key, d.package_size_bytes, d.package_sha256, d.file_count
    FROM skills d JOIN experts e ON e.id=sqlc.arg(expert)::uuid
    WHERE d.id=sqlc.arg(src)::uuid AND d.deleted_at IS NULL AND (
        (e.ownership_type='system' AND d.ownership_type IN ('system','system_expert')) OR
        (e.ownership_type='user' AND d.ownership_type='user' AND d.owner_user_id=e.owner_user_id AND d.enabled))
    FOR SHARE OF d RETURNING id
)
UPDATE expert_skills x SET skill_id=copied.id FROM copied
WHERE x.expert_id=sqlc.arg(expert) AND x.skill_id=sqlc.arg(src);

-- name: SnapshotConnector :execrows
WITH copied AS (
    INSERT INTO connectors (id, snapshot_expert_id, owner_user_id, ownership_type, name, description, enabled, name_i18n, description_i18n, url, authorization_mode, authorization_method, oauth_config, oauth_client_secret, auth_header_name, timeout_ms, proxy_id, skip_tls_verify, config_revision, connection_status, tools_synced_at, icon_s3_key)
    SELECT sqlc.arg(dst)::uuid, e.id, e.owner_user_id,
        CASE WHEN e.ownership_type='system' THEN 'system_expert' ELSE 'expert' END,
        d.name, d.description, d.enabled, d.name_i18n, d.description_i18n, d.url, d.authorization_mode, d.authorization_method, d.oauth_config, d.oauth_client_secret, d.auth_header_name, d.timeout_ms, d.proxy_id, d.skip_tls_verify, d.config_revision, d.connection_status, d.tools_synced_at, d.icon_s3_key
    FROM connectors d JOIN experts e ON e.id=sqlc.arg(expert)::uuid
    WHERE d.id=sqlc.arg(src)::uuid AND d.deleted_at IS NULL AND (
        (e.ownership_type='system' AND d.ownership_type IN ('system','system_expert')) OR
        (e.ownership_type='user' AND d.ownership_type='user' AND d.owner_user_id=e.owner_user_id AND d.enabled))
    FOR SHARE OF d RETURNING id
)
UPDATE expert_connectors x SET connector_id=copied.id FROM copied
WHERE x.expert_id=sqlc.arg(expert) AND x.connector_id=sqlc.arg(src);

-- name: SnapshotKnowledge :execrows
WITH copied AS (
    INSERT INTO knowledge_bases (id, snapshot_expert_id, owner_user_id, ownership_type, name, description, enabled, created_by_user_id, embedding_model_id, embedding_dimension, fusion_config, avatar_s3_key)
    SELECT sqlc.arg(dst)::uuid, e.id, e.owner_user_id,
        CASE WHEN e.ownership_type='system' THEN 'system_expert' ELSE 'expert' END,
        d.name, d.description, d.enabled, d.created_by_user_id, d.embedding_model_id, d.embedding_dimension, d.fusion_config, d.avatar_s3_key
    FROM knowledge_bases d JOIN experts e ON e.id=sqlc.arg(expert)::uuid
    WHERE d.id=sqlc.arg(src)::uuid AND (
        (e.ownership_type='system' AND d.ownership_type IN ('system','system_expert')) OR
        (e.ownership_type='user' AND d.ownership_type='user' AND d.owner_user_id=e.owner_user_id AND d.enabled))
    FOR SHARE OF d RETURNING id
)
UPDATE expert_knowledge_bases x SET kb_id=copied.id FROM copied
WHERE x.expert_id=sqlc.arg(expert) AND x.kb_id=sqlc.arg(src);

-- name: SnapshotTags :exec
INSERT INTO resource_tags(resource_type,resource_id,tag_id,assigned_by_user_id)
SELECT t.resource_type,sqlc.arg(dst)::uuid,t.tag_id,t.assigned_by_user_id FROM resource_tags t
WHERE t.resource_type=sqlc.arg(kind) AND t.resource_id=sqlc.arg(src)::uuid;

-- name: SnapshotConnectorTools :exec
WITH credential AS (
    INSERT INTO connector_credentials (connector_id,name,http_headers,oauth_access_token,oauth_refresh_token,
        oauth_expires_at,config_revision,connection_status,tools_synced_at)
    SELECT sqlc.arg(dst)::uuid,cr.name,cr.http_headers,cr.oauth_access_token,cr.oauth_refresh_token,
        cr.oauth_expires_at,cr.config_revision,cr.connection_status,cr.tools_synced_at
    FROM connector_credentials cr JOIN connectors c ON c.id=cr.connector_id
    WHERE cr.connector_id=sqlc.arg(src)::uuid AND c.authorization_mode='centralized'
        AND cr.user_id IS NULL AND cr.revoked_at IS NULL AND cr.config_revision=c.config_revision
    RETURNING id
)
INSERT INTO mcp_tools (connector_id,credential_id,name,description,input_schema,enabled,credits_per_call,config_revision,discovered_at)
SELECT sqlc.arg(dst), (SELECT id FROM credential), t.name,t.description,t.input_schema,t.enabled,t.credits_per_call,t.config_revision,t.discovered_at
FROM mcp_tools t JOIN connectors c ON c.id=t.connector_id
LEFT JOIN connector_credentials cr ON cr.id=t.credential_id
WHERE t.connector_id=sqlc.arg(src) AND t.config_revision=c.config_revision AND t.deleted_at IS NULL AND
    ((c.authorization_mode='none' AND t.credential_id IS NULL) OR
    (c.authorization_mode='centralized' AND cr.id IS NOT NULL AND cr.user_id IS NULL AND cr.revoked_at IS NULL AND EXISTS (SELECT 1 FROM credential)));

-- name: SnapshotKnowledgeContents :exec
WITH docs AS MATERIALIZED (
    SELECT d.*, gen_random_uuid() AS new_id FROM knowledge_base_documents d WHERE d.kb_id=sqlc.arg(src)::uuid
), assets AS (
    SELECT DISTINCT m[1] AS name FROM docs d CROSS JOIN LATERAL regexp_matches(d.content,
        '/api/kb/' || sqlc.arg(src)::text || '/assets/([0-9a-f]{64}[.](?:png|jpg|gif|webp|bmp|tiff))','g') m
), saved_assets AS (
    INSERT INTO expert_snapshot_assets(kb_id,name,object_namespace)
    SELECT sqlc.arg(dst)::uuid,a.name,COALESCE(old.object_namespace,sqlc.arg(src)::uuid)
    FROM assets a LEFT JOIN expert_snapshot_assets old ON old.kb_id=sqlc.arg(src)::uuid AND old.name=a.name
), saved_docs AS (
    INSERT INTO knowledge_base_documents (id,kb_id,parent_id,title,source_type,content,file_name,file_type,mime_type,
        size_bytes,storage_key,content_sha256,status,error_message,chunk_count,created_by_user_id,learned_at,node_type,position,updated_by_user_id,content_updated_at)
    SELECT d.new_id,sqlc.arg(dst)::uuid,parent.new_id,d.title,d.source_type,
        replace(d.content,'/api/kb/' || sqlc.arg(src)::text || '/assets/','/api/kb/' || sqlc.arg(dst)::text || '/assets/'),
        d.file_name,d.file_type,d.mime_type,d.size_bytes,d.storage_key,d.content_sha256,
        CASE WHEN d.status='learning' THEN 'pending' ELSE d.status END,d.error_message,d.chunk_count,d.created_by_user_id,
        d.learned_at,d.node_type,d.position,d.updated_by_user_id,d.content_updated_at FROM docs d LEFT JOIN docs parent ON parent.id=d.parent_id
    RETURNING id,status,node_type
), jobs AS (
    INSERT INTO knowledge_base_learning_jobs(kb_id,document_id,operation,document_revision,embedding_model_id,embedding_dimension)
    SELECT k.id,d.id,'learn',1,k.embedding_model_id,k.embedding_dimension FROM saved_docs d,knowledge_bases k
    WHERE k.id=sqlc.arg(dst)::uuid AND d.status='pending' AND d.node_type='document'
)
INSERT INTO knowledge_base_chunks (kb_id,document_id,chunk_index,content,token_count,embedding,metadata,
    embedding_model_id,search_tokens,search_tsv,heading_path,page_no,source_url)
SELECT sqlc.arg(dst)::uuid,d.new_id,c.chunk_index,
    replace(c.content,'/api/kb/' || sqlc.arg(src)::text || '/assets/','/api/kb/' || sqlc.arg(dst)::text || '/assets/'),
    c.token_count,c.embedding,c.metadata,c.embedding_model_id,c.search_tokens,c.search_tsv,c.heading_path,c.page_no,c.source_url
FROM knowledge_base_chunks c JOIN docs d ON d.id=c.document_id WHERE c.kb_id=sqlc.arg(src)::uuid;
