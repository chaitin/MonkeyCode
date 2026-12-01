-- Only select display metadata here; payloads can contain credentials and staged packages.
-- name: ClientCatalogDrafts :many
SELECT jsonb_build_object('id',d.resource_id,'action',a.action,'status',a.status,'approval_id',a.id,'reason',a.reason,
    'name',COALESCE(NULLIF(a.summary->>'display_name',''),a.summary->>'name',a.summary->>'model_id',''),
    'description',COALESCE(a.summary->>'description',''),'tag_ids',a.summary->'tag_ids',
    'user',jsonb_build_object('id',u.id,'name',u.name,'email',u.email))::jsonb
FROM resource_drafts d JOIN approval_requests a ON a.id=d.approval_id JOIN users u ON u.id=d.owner_id
WHERE d.owner_id=$1 AND d.resource_type=$2 ORDER BY d.resource_id;

-- name: ClientEditDraft :one
SELECT d.payload,a.action,a.status,a.reason,a.id AS approval_id FROM resource_drafts d JOIN approval_requests a ON a.id=d.approval_id
WHERE d.owner_id=$1 AND d.resource_type=$2 AND d.resource_id=$3;

-- name: ClientPendingShareTargets :many
SELECT jsonb_build_object('subject_type',i.subject_type,'subject_id',i.subject_id,'name',COALESCE(u.name,g.name,''),
    'requested_access_level',i.access_level,'approval_id',a.id,'status',CASE WHEN a.status='approved' THEN 'waiting_for_content' ELSE 'pending' END)::jsonb
FROM approval_share_items i JOIN approval_requests a ON a.id=i.approval_id
LEFT JOIN users u ON i.subject_type='user' AND u.id=i.subject_id LEFT JOIN groups g ON i.subject_type='group' AND g.id=i.subject_id
WHERE i.resource_type=$1 AND i.resource_id=$2 AND a.requester_id=$3 AND i.withdrawn_at IS NULL
AND (a.status='pending' OR (a.status='approved' AND EXISTS (SELECT 1 FROM resource_drafts d JOIN approval_requests c ON c.id=d.approval_id WHERE d.resource_type=i.resource_type AND d.resource_id=i.resource_id AND d.owner_id=a.requester_id AND c.action='create')))
ORDER BY i.subject_type,i.subject_id,a.created_at DESC,a.id;

-- name: ReviewPolicy :one
SELECT (SELECT value FROM settings WHERE key='member_resource_policy')::jsonb AS policy FROM users u WHERE u.id=$1 AND u.status='active' AND u.deleted_at IS NULL;
-- name: DraftAction :one
SELECT r.action FROM resource_drafts d JOIN approval_requests r ON r.id=d.approval_id WHERE d.resource_type=$1 AND d.resource_id=$2 AND d.owner_id=$3;
-- name: AdvanceDraftMatch :exec
UPDATE resource_drafts SET payload = jsonb_set(payload, '{_match}', to_jsonb(sqlc.arg(next_match)::text))
WHERE resource_type=sqlc.arg(resource_type) AND resource_id=sqlc.arg(resource_id) AND payload->>'_match'=sqlc.arg(previous_match)::text;

-- name: QueueRequest :one
INSERT INTO approval_requests(requester_id,resource_type,resource_id,action,summary) VALUES($1,$2,$3,$4,$5) RETURNING id;
-- name: LockReviewOwner :exec
SELECT pg_advisory_xact_lock(hashtextextended('member-review:' || sqlc.arg(owner)::text,0));
-- name: RefreshRequest :one
UPDATE approval_requests a SET summary=$4,updated_at=now() WHERE a.id=(SELECT d.approval_id FROM resource_drafts d WHERE d.resource_type=$1 AND d.resource_id=$2 AND d.owner_id=$3) AND a.status='pending' RETURNING a.id;
-- name: PutDraft :exec
INSERT INTO resource_drafts(resource_type,resource_id,owner_id,approval_id,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT(resource_type,resource_id) DO UPDATE SET approval_id=excluded.approval_id,payload=excluded.payload WHERE resource_drafts.owner_id=excluded.owner_id;
-- name: ClearDraft :exec
WITH removed AS (DELETE FROM resource_drafts d WHERE d.resource_type=$1 AND d.resource_id=$2 AND d.owner_id=$3 RETURNING d.approval_id) UPDATE approval_requests a SET status='rejected',decided_at=now(),updated_at=now(),reason=sqlc.arg(reason) WHERE a.id IN(SELECT approval_id FROM removed) AND a.status='pending';
-- name: ReviewIsAdmin :one
SELECT EXISTS(SELECT 1 FROM users WHERE id=$1 AND role='admin' AND status='active' AND deleted_at IS NULL);
-- name: LockApproval :one
SELECT id FROM approval_requests WHERE id=$1 FOR UPDATE;
-- name: ApprovalOwner :one
SELECT requester_id FROM approval_requests WHERE id=$1;
-- name: ReadApproval :one
SELECT to_jsonb(a) FROM approval_request_details a WHERE a.id=$1 AND (sqlc.arg(owner)::text='' OR a.requester_id::text=sqlc.arg(owner));
-- name: DraftPayload :one
SELECT payload FROM resource_drafts WHERE approval_id=$1 AND owner_id=$2 FOR UPDATE;
-- name: DropDraft :exec
DELETE FROM resource_drafts WHERE approval_id=$1;

-- name: OwnerDraft :one
SELECT d.payload, a.summary, a.action FROM resource_drafts d JOIN approval_requests a ON a.id=d.approval_id WHERE d.resource_type=$1 AND d.resource_id=$2 AND d.owner_id=$3 FOR UPDATE OF d;

-- name: DecideApproval :exec
UPDATE approval_requests SET status=$2,reviewer_id=sqlc.arg(reviewer)::uuid,reason=$3,decided_at=now(),updated_at=now() WHERE id=$1;
-- name: ListApprovals :one
WITH filtered AS (SELECT a.* FROM approval_request_details a WHERE (sqlc.arg(owner)::text='' OR a.requester_id::text=sqlc.arg(owner)) AND (sqlc.arg(state)::text='' OR a.status=sqlc.arg(state)) AND strpos(lower(a.requester),lower(sqlc.arg(requester)::text))>0 AND (sqlc.arg(kind)::text='' OR a.resource_type=sqlc.arg(kind)) AND (sqlc.arg(operation)::text='' OR a.action=sqlc.arg(operation)) AND (NOT sqlc.arg(drafts)::bool OR EXISTS(SELECT 1 FROM resource_drafts d WHERE d.approval_id=a.id)))
SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'items',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC,t.id) FROM (SELECT * FROM filtered ORDER BY created_at DESC,id LIMIT sqlc.arg(page_size)::int OFFSET sqlc.arg(page_offset)::int)t),'[]'))::jsonb;
-- name: MemberInventory :one
WITH active AS (SELECT * FROM review_resource_inventory f WHERE f.owner_user_id=sqlc.arg(owner)::uuid AND f.kind=sqlc.arg(kind)::text), draft AS (SELECT d.resource_id AS id,a.summary,a.status,a.id AS approval_id,a.reason,a.updated_at FROM resource_drafts d JOIN approval_requests a ON a.id=d.approval_id WHERE d.owner_id=sqlc.arg(owner) AND d.resource_type=sqlc.arg(kind)), items AS (SELECT coalesce(d.id,f.id) AS id,coalesce(d.summary->>'display_name',d.summary->>'name',f.name) AS name,d.summary AS draft,d.status AS review_status,d.approval_id,d.reason,(f.id IS NOT NULL) AS has_effective_content,greatest(f.updated_at,d.updated_at) AS updated_at FROM active f FULL JOIN draft d ON f.id=d.id) SELECT jsonb_build_object('total',(SELECT count(*) FROM items),'items',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.updated_at DESC,t.id) FROM (SELECT * FROM items ORDER BY updated_at DESC,id LIMIT sqlc.arg(page_size)::int OFFSET sqlc.arg(page_offset)::int)t),'[]'))::jsonb;
-- name: ShareHistory :many
SELECT to_jsonb(a) FROM approval_request_details a WHERE a.requester_id=$1 AND EXISTS (
 SELECT 1 FROM approval_share_items i WHERE i.approval_id=a.id AND i.resource_type=sqlc.arg(kind)::text AND i.resource_id=sqlc.arg(resource)::uuid
) ORDER BY a.created_at DESC,a.id;
-- name: ReviewResourceName :one
SELECT name FROM review_resource_inventory WHERE kind=$1 AND id=$2;
-- name: AutoApproveShare :exec
UPDATE approval_requests SET status='approved',decided_at=now() WHERE id=$1 AND status='pending';

-- name: LatestApprovedSubjects :many
SELECT DISTINCT ON(i.subject_type,i.subject_id) i.subject_type,i.subject_id,i.approval_id
FROM approval_share_items i JOIN approval_requests a ON a.id=i.approval_id
WHERE i.resource_type=$1 AND i.resource_id=$2 AND a.requester_id=$3 AND a.status='approved' AND i.withdrawn_at IS NULL
ORDER BY i.subject_type,i.subject_id,a.decided_at DESC NULLS LAST,a.id DESC;

-- name: InsertShareItems :exec
INSERT INTO approval_share_items(approval_id,resource_type,resource_id,subject_type,subject_id,access_level)
SELECT sqlc.arg(approval_id)::uuid, i.resource_type,i.resource_id,i.subject_type,i.subject_id,i.access_level
FROM jsonb_to_recordset(sqlc.arg(items)::jsonb) AS i(resource_type text,resource_id uuid,subject_type text,subject_id uuid,access_level text);
-- name: RequestedShareItems :many
SELECT resource_type,resource_id,subject_type,subject_id,access_level FROM approval_share_items WHERE approval_id=$1 AND withdrawn_at IS NULL ORDER BY resource_type,resource_id,subject_type,subject_id;
-- name: WithdrawShareItems :many
UPDATE approval_share_items i SET withdrawn_at=now() FROM approval_requests a WHERE i.approval_id=a.id AND a.requester_id=sqlc.arg(owner)::uuid AND (a.status='pending' OR (NOT sqlc.arg(pending_only)::boolean AND a.status='approved')) AND i.resource_type=sqlc.arg(kind)::text AND i.resource_id=sqlc.arg(resource)::uuid AND i.withdrawn_at IS NULL AND (sqlc.arg(whole_resource)::boolean OR (i.subject_type='user' AND i.subject_id::text=ANY(sqlc.arg(user_ids)::text[])) OR (i.subject_type='group' AND i.subject_id::text=ANY(sqlc.arg(group_ids)::text[]))) RETURNING i.approval_id;
-- name: CloseEmptyShareRequests :exec
UPDATE approval_requests a SET status='rejected', reason=sqlc.arg(reason),decided_at=now(),updated_at=now() WHERE a.status='pending' AND a.id::text=ANY(sqlc.arg(ids)::text[]) AND NOT EXISTS(SELECT 1 FROM approval_share_items i WHERE i.approval_id=a.id AND i.withdrawn_at IS NULL);
