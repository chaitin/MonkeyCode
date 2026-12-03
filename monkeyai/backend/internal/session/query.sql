-- name: UsageCatalogItem :one
SELECT jsonb_build_object('id',id,'ownership_type',ownership_type,'owner_user_id',owner_user_id,'enabled',enabled) FROM knowledge_bases WHERE sqlc.arg(kind)::text='knowledge_base' AND id=sqlc.arg(id)::uuid
UNION ALL SELECT jsonb_build_object('id',id,'ownership_type',ownership_type,'owner_user_id',owner_user_id,'enabled',enabled) FROM rules WHERE sqlc.arg(kind)::text='rule' AND id=sqlc.arg(id)::uuid AND deleted_at IS NULL;

-- name: SaveActualUsage :exec
INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,resource_id,use_count) VALUES(sqlc.arg(session_id)::uuid,sqlc.arg(turn_index)::integer,sqlc.arg(kind)::text,sqlc.arg(resource_id)::uuid,sqlc.arg(uses)::integer);

-- name: RenewReportingLease :exec
INSERT INTO reporting_writer_leases(plane,expires_at) VALUES($1,clock_timestamp()+interval '2 minutes')
ON CONFLICT(plane) DO UPDATE SET expires_at=excluded.expires_at;

-- name: BackfillReportingFacts :one
SELECT reporting_advance(100,sqlc.arg(initial_admin)::text,sqlc.arg(standalone)::boolean)::integer AS advanced;

-- name: ResolveReportedExpert :one
SELECT coalesce(reporting_catalog_resource('expert',$1::text)::text,'')::text AS id;

-- name: SaveTurnContent :exec
INSERT INTO session_turn_content(session_id,turn_index,input_text,input_text_truncated,title,title_source) VALUES($1,$2,$3,$4,$5,$6);

-- name: ProjectTurnSkills :exec
SELECT reporting_project_skills($1::uuid,$2::integer);

-- name: GetSession :one
SELECT jsonb_build_object(
 'id',id,'owner_user_id',owner_user_id,'group_id',group_id,'parent_session_id',parent_session_id,
 'model_id',model_id,'device_id',device_id,'title',title,'title_source',title_source,'session_type',session_type,
 'client_type',client_type,'client_name',client_name,'started_at',started_at,
 'last_active_at',last_active_at,'ended_at',ended_at,'deleted_at',deleted_at,'purged_at',purged_at,
 'placeholder',placeholder,'started_provis',started_at_provisional,'clock_suspect',clock_suspect,
 'state_seq',state_seq,'state_hash',encode(state_hash,'base64'),'state_received_at',state_received_at,
 'resources_id',resources_snapshot_id,'acked_turn',acked_turn,'facts_version',facts_version,
 'last_stop_reason',last_stop_reason,'active_seconds',active_seconds,
 'client_deleted_at',client_deleted_at,'reporting_enabled_at',reporting_enabled_at,'host_verified',host_verified
) AS data FROM sessions WHERE id = $1::uuid;

-- name: LockSession :one
SELECT jsonb_build_object(
 'id',id,'owner_user_id',owner_user_id,'group_id',group_id,'parent_session_id',parent_session_id,
 'model_id',model_id,'device_id',device_id,'title',title,'title_source',title_source,'session_type',session_type,
 'client_type',client_type,'client_name',client_name,'started_at',started_at,
 'last_active_at',last_active_at,'ended_at',ended_at,'deleted_at',deleted_at,'purged_at',purged_at,
 'placeholder',placeholder,'started_provis',started_at_provisional,'clock_suspect',clock_suspect,
 'state_seq',state_seq,'state_hash',encode(state_hash,'base64'),'state_received_at',state_received_at,
 'resources_id',resources_snapshot_id,'acked_turn',acked_turn,'facts_version',facts_version,
 'last_stop_reason',last_stop_reason,'active_seconds',active_seconds,
 'client_deleted_at',client_deleted_at,'reporting_enabled_at',reporting_enabled_at,'host_verified',host_verified
) AS data FROM sessions WHERE id = $1::uuid FOR NO KEY UPDATE;

-- name: GetParent :one
SELECT jsonb_build_object('owner',owner_user_id,'parent',parent_session_id,'purged',purged_at,'deleted',deleted_at) AS data
FROM sessions WHERE id = $1::uuid FOR NO KEY UPDATE;

-- name: TakeReportingRateLimit :one
INSERT INTO session_reporting_rate_limits (user_id, kind, bucket_start, request_count)
VALUES (sqlc.arg(user_id)::uuid, sqlc.arg(kind)::text, sqlc.arg(bucket_start)::timestamptz, 1)
ON CONFLICT (user_id, kind) DO UPDATE SET
    request_count = CASE
        WHEN session_reporting_rate_limits.bucket_start = EXCLUDED.bucket_start
            THEN session_reporting_rate_limits.request_count + 1
        ELSE 1
    END,
    bucket_start = EXCLUDED.bucket_start
RETURNING request_count;

-- name: LockReportingUser :one
SELECT id::text FROM users WHERE id = $1::uuid FOR NO KEY UPDATE;

-- name: CountOpenPlaceholders :one
SELECT count(*) FROM sessions
WHERE owner_user_id = $1::uuid AND placeholder = true
  AND deleted_at IS NULL AND purged_at IS NULL;

-- name: CurrentSessionGroup :one
SELECT COALESCE(
    (SELECT s.group_id::text FROM sessions s
     WHERE s.id = NULLIF(sqlc.arg(parent_id)::text, '')::uuid
       AND s.owner_user_id = sqlc.arg(user_id)::uuid),
    (SELECT a.group_id::text FROM credit_accounts a
     WHERE a.user_id = sqlc.arg(user_id)::uuid
       AND a.period_start_at <= now() AND a.period_end_at > now()
       AND a.group_id IS NOT NULL
     ORDER BY a.period_start_at DESC LIMIT 1),
    (SELECT CASE WHEN count(*) = 1 THEN min(g.id::text) END
     FROM group_users gu JOIN groups g ON g.id = gu.group_id AND g.deleted_at IS NULL
     WHERE gu.user_id = sqlc.arg(user_id)::uuid AND gu.removed_at IS NULL),
    ''
)::text AS group_id;

-- name: InsertPlaceholder :exec
INSERT INTO sessions (
 id,owner_user_id,group_id,parent_session_id,title,session_type,client_type,client_name,
 device_id,started_at,last_active_at,placeholder,started_at_provisional,reporting_enabled_at
) VALUES (
 sqlc.arg(id)::uuid,sqlc.arg(owner_user_id)::uuid,NULLIF(sqlc.arg(group_id)::text,'')::uuid,
 NULLIF(sqlc.arg(parent_session_id)::text,'')::uuid,'','conversation','unknown','',
 NULLIF(sqlc.arg(machine_id)::text,''),sqlc.arg(started_at)::timestamptz,NULL,true,true,now()
) ON CONFLICT (id) DO NOTHING;

-- name: ClaimSession :exec
UPDATE sessions SET
 parent_session_id=COALESCE(parent_session_id,NULLIF(sqlc.arg(parent_id)::text,'')::uuid),
 group_id=COALESCE(group_id,NULLIF(sqlc.arg(group_id)::text,'')::uuid),
 device_id=COALESCE(device_id,NULLIF(sqlc.arg(machine_id)::text,'')),updated_at=now()
WHERE id=sqlc.arg(id)::uuid;

-- name: SetState :exec
UPDATE sessions SET state_seq=(sqlc.arg(payload)::jsonb->>'state_seq')::bigint,
 state_hash=decode(sqlc.arg(payload)::jsonb->>'state_hash','hex'),
 state_received_at=(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz,
 updated_at=(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz
WHERE id=(sqlc.arg(payload)::jsonb->>'id')::uuid;

-- name: SaveSession :exec
UPDATE sessions SET
 machine_id=CASE WHEN device_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN device_id::uuid END,
 title=COALESCE(sqlc.arg(payload)::jsonb->>'title',title),
 title_source=COALESCE(sqlc.arg(payload)::jsonb->>'title_source',title_source),
 session_type=sqlc.arg(payload)::jsonb->>'session_type',
 client_type=sqlc.arg(payload)::jsonb->>'client_type',
 client_name=sqlc.arg(payload)::jsonb->>'client_type',
 client_version=sqlc.arg(payload)::jsonb->>'client_version',
 engine_version=sqlc.arg(payload)::jsonb->>'engine_version',
 runtime_version=sqlc.arg(payload)::jsonb->>'runtime_version',
 expert_id=NULLIF(sqlc.arg(payload)::jsonb->>'expert_id','')::uuid,
 model_id=NULLIF(sqlc.arg(payload)::jsonb->>'model_id','')::uuid,
 mode=sqlc.arg(payload)::jsonb->>'mode',
 workspace_kind=sqlc.arg(payload)::jsonb->>'workspace_kind',
 started_at=(sqlc.arg(payload)::jsonb->>'started_at')::timestamptz,
 client_deleted_at=(sqlc.arg(payload)::jsonb->>'client_deleted_at')::timestamptz,
 placeholder=false,started_at_provisional=false,
 reporting_enabled_at=COALESCE(reporting_enabled_at,(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz),
 updated_at=(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz
WHERE id=(sqlc.arg(payload)::jsonb->>'id')::uuid;

-- name: GetTurnHash :one
SELECT report_hash FROM session_turns WHERE session_id=$1::uuid AND turn_index=$2 AND started_at=session_turn_time($1::uuid,$2) FOR UPDATE;

-- name: ListTurnIndexes :many
SELECT k.turn_index::integer AS turn_index FROM session_turn_times($1::uuid) AS k(turn_index,started_at) ORDER BY k.turn_index;

-- name: ListTurnFacts :many
SELECT jsonb_build_object(
 'turn_index',t.turn_index,'started_at',t.started_at,'ended_at',ended_at,
 'stop_reason',stop_reason,'facts_version',facts_version,
 'resources_snapshot_id',resources_snapshot_id,'error_code',error_code
) AS data FROM session_turn_times($1::uuid) AS k(turn_index,started_at) CROSS JOIN LATERAL (SELECT t.* FROM session_turns t WHERE t.session_id=$1::uuid AND t.turn_index=k.turn_index AND t.started_at=k.started_at OFFSET 0) t ORDER BY t.turn_index;

-- name: SaveSnapshot :exec
INSERT INTO session_resource_snapshots(session_id,snapshot_id,revision,state_version,items)
VALUES ((sqlc.arg(payload)::jsonb->>'session_id')::uuid,sqlc.arg(payload)::jsonb->>'snapshot_id',
 (sqlc.arg(payload)::jsonb->>'revision')::bigint,(sqlc.arg(payload)::jsonb->>'state_version')::bigint,
 sqlc.arg(payload)::jsonb->'items')
ON CONFLICT (session_id,snapshot_id) DO NOTHING;

-- name: GetSnapshotItems :one
SELECT items FROM session_resource_snapshots WHERE session_id=$1::uuid AND snapshot_id=$2;

-- name: SaveSnapshotItem :exec
INSERT INTO session_resource_snapshot_items
SELECT (jsonb_populate_record(NULL::session_resource_snapshot_items,sqlc.arg(payload)::jsonb || jsonb_build_object('catalog_resource_id',reporting_catalog_resource(sqlc.arg(payload)::jsonb->>'kind',sqlc.arg(payload)::jsonb->>'resource_id')))).*
ON CONFLICT (session_id,snapshot_id,resource_id) DO NOTHING;

-- name: HasSnapshot :one
SELECT EXISTS(SELECT 1 FROM session_resource_snapshots WHERE session_id=$1::uuid AND snapshot_id=$2);

-- name: SaveTurn :exec
INSERT INTO session_turns
SELECT (jsonb_populate_record(NULL::session_turns,sqlc.arg(payload)::jsonb)).*;

-- name: SaveTool :exec
INSERT INTO session_turn_tools
SELECT (jsonb_populate_record(NULL::session_turn_tools,sqlc.arg(payload)::jsonb)).*;

-- name: SaveSkillEvent :exec
INSERT INTO session_skill_events
SELECT (jsonb_populate_record(NULL::session_skill_events,sqlc.arg(payload)::jsonb)).*;

-- name: RecomputeSession :exec
UPDATE sessions SET
 turn_count=(sqlc.arg(payload)::jsonb->>'turn_count')::integer,turn_count_verified=true,
 acked_turn=(sqlc.arg(payload)::jsonb->>'acked_turn')::integer,
 active_seconds=(sqlc.arg(payload)::jsonb->>'active_seconds')::bigint,
 started_at=CASE WHEN started_at_provisional AND
 (sqlc.arg(payload)::jsonb->>'first_started')::timestamptz < started_at
 THEN (sqlc.arg(payload)::jsonb->>'first_started')::timestamptz ELSE started_at END,
 last_active_at=(sqlc.arg(payload)::jsonb->>'last_active_at')::timestamptz,
 ended_at=(sqlc.arg(payload)::jsonb->>'ended_at')::timestamptz,
 facts_version=NULLIF((sqlc.arg(payload)::jsonb->>'facts_version')::integer,0),
 failure_code=sqlc.arg(payload)::jsonb->>'failure_code',
 last_stop_reason=NULLIF(sqlc.arg(payload)::jsonb->>'last_stop_reason',''),
 resources_snapshot_id=NULLIF(sqlc.arg(payload)::jsonb->>'resources_snapshot_id',''),
 reporting_enabled_at=COALESCE(reporting_enabled_at,(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz),
 updated_at=(sqlc.arg(payload)::jsonb->>'received_at')::timestamptz
WHERE id=(sqlc.arg(payload)::jsonb->>'id')::uuid;

-- name: SessionStats :one
SELECT jsonb_build_object(
 'turns',(SELECT count(*) FROM session_turn_times($1::uuid)),
 'tools',(SELECT count(*) FROM session_turn_tools WHERE session_id=$1::uuid),
 'skill_events',(SELECT count(*) FROM session_skill_events WHERE session_id=$1::uuid),
 'resource_snapshots',(SELECT count(*) FROM session_resource_snapshots WHERE session_id=$1::uuid),
 'model_calls',(SELECT count(*) FROM model_calls WHERE session_id=$1::uuid),
 'mcp_tool_calls',(SELECT count(*) FROM mcp_tool_calls WHERE session_id=$1::uuid),
 'image_calls',(SELECT count(*) FROM image_calls WHERE session_id=$1::uuid)
) AS data;

-- name: LockPurgeActor :one
SELECT id FROM users WHERE id=$1::uuid FOR KEY SHARE;

-- name: LockPurgeTarget :one
SELECT parent_session_id FROM sessions WHERE id=$1::uuid FOR UPDATE;

-- name: LockFamily :many
SELECT id::text FROM sessions WHERE id=$1::uuid OR parent_session_id=$1::uuid ORDER BY id FOR UPDATE;

-- name: DeleteModelCalls :exec
DELETE FROM model_calls WHERE session_id=ANY($1::uuid[]);
-- name: DeleteMCPCalls :exec
DELETE FROM mcp_tool_calls WHERE session_id=ANY($1::uuid[]);
-- name: DeleteImageCalls :exec
DELETE FROM image_calls WHERE session_id=ANY($1::uuid[]);
-- name: DeleteTurnTools :exec
DELETE FROM session_turn_tools WHERE session_id=ANY($1::uuid[]);
-- name: DeleteSkillEvents :exec
DELETE FROM session_skill_events WHERE session_id=ANY($1::uuid[]);
-- name: DeleteTurns :exec
DELETE FROM session_turns t USING unnest($1::uuid[]) sid, LATERAL session_turn_times(sid) AS k(turn_index,started_at)
WHERE t.session_id=sid AND t.turn_index=k.turn_index AND t.started_at=k.started_at;
-- name: DeleteObservedLegacyTurns :exec
SELECT reporting_purge_legacy($1::uuid[]);

-- name: DeleteSnapshotItems :exec
DELETE FROM session_resource_snapshot_items WHERE session_id=ANY($1::uuid[]);
-- name: DeleteSnapshots :exec
DELETE FROM session_resource_snapshots WHERE session_id=ANY($1::uuid[]);
-- name: PurgeSessions :exec
UPDATE sessions SET deleted_at=COALESCE(deleted_at,now()),client_deleted_at=COALESCE(client_deleted_at,now()),
 title='',title_source=NULL,purged_at=COALESCE(purged_at,now()),updated_at=now() WHERE id=ANY($1::uuid[]);

-- name: VerifySessionHost :exec
UPDATE sessions SET host_verified = true, host_revision = host_revision + 1
WHERE id = $1::uuid AND host_verified = false;

-- name: SetLiveSummary :exec
UPDATE sessions SET last_live_report_at=$2,live_boot_id=$3,live_lease_epoch=$4 WHERE id=$1;

-- name: SessionIndex :many
SELECT id,device_id,title,title_source,session_type,parent_session_id,state_seq,host_revision,
    started_at,last_active_at,state_received_at,last_live_report_at,live_boot_id,live_lease_epoch
FROM sessions WHERE owner_user_id=$1 AND device_id IS NOT NULL AND host_verified AND NOT placeholder
    AND deleted_at IS NULL AND client_deleted_at IS NULL AND purged_at IS NULL
    AND (sqlc.arg(machine_id)::text='' OR device_id=sqlc.arg(machine_id)::text)
    AND (sqlc.arg(session_id)::text='' OR id=NULLIF(sqlc.arg(session_id)::text,'')::uuid)
ORDER BY started_at DESC,id DESC LIMIT sqlc.arg(page_size)::integer OFFSET sqlc.arg(page_offset)::integer;

-- name: CountSessionIndex :one
SELECT count(*) FROM sessions WHERE owner_user_id=$1 AND device_id IS NOT NULL AND host_verified AND NOT placeholder
    AND deleted_at IS NULL AND client_deleted_at IS NULL AND purged_at IS NULL
    AND (sqlc.arg(machine_id)::text='' OR device_id=sqlc.arg(machine_id)::text)
    AND (sqlc.arg(session_id)::text='' OR id=NULLIF(sqlc.arg(session_id)::text,'')::uuid);

-- name: EnsureTurnMonths :one
SELECT session_ensure_turn_months(sqlc.arg(at_time)::timestamptz)::boolean;

-- name: CalibrateTurnCounts :one
SELECT session_calibrate_turn_counts(100)::integer;

-- name: CopyTurnBatch :one
SELECT session_copy_turn_batch(1000)::integer;

-- name: CutoverTurns :one
SELECT session_cutover_turns()::boolean;
