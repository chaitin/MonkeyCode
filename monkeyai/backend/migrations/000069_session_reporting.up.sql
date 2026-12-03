BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':session-turns-monthly',0));
ALTER TABLE sessions ADD COLUMN machine_id uuid;
ALTER TABLE session_resource_snapshot_items ADD COLUMN catalog_resource_id uuid;

-- 老客户端的 jsonb_populate_record 会显式插入 NULL，不能强制新列非空。
ALTER TABLE session_turns ADD COLUMN expert_id uuid REFERENCES experts(id),
    ADD COLUMN expert_known boolean,
    ADD COLUMN snapshot_covered_types text[],
    ADD COLUMN usage_covered_types text[] CHECK (usage_covered_types <@ ARRAY['rule','knowledge_base']::text[]),
    ADD CHECK (expert_id IS NULL OR expert_known IS TRUE),
    ADD CHECK (snapshot_covered_types <@ ARRAY['knowledge_base','skill','expert','connector','rule']::text[]);
DO $$
DECLARE p session_turns_partition_state; other_table regclass;
BEGIN
    SELECT * INTO STRICT p FROM session_turns_partition_state FOR UPDATE;
    other_table := CASE WHEN p.phase='backfill' THEN p.target_relation ELSE p.source_relation END;
    EXECUTE format('ALTER TABLE %s ADD COLUMN expert_id uuid, ADD COLUMN expert_known boolean, ADD COLUMN snapshot_covered_types text[], ADD CHECK (expert_id IS NULL OR expert_known IS TRUE), ADD CHECK (snapshot_covered_types <@ ARRAY[''knowledge_base'',''skill'',''expert'',''connector'',''rule'']::text[])',other_table);
    EXECUTE format('ALTER TABLE %s ADD COLUMN usage_covered_types text[] CHECK (usage_covered_types <@ ARRAY[''rule'',''knowledge_base'']::text[])',other_table);
    IF p.phase='backfill' OR p.mirror_legacy THEN
        EXECUTE format('ALTER TABLE %s ADD FOREIGN KEY (expert_id) REFERENCES experts(id)',other_table);
    END IF;
    EXECUTE format('CREATE OR REPLACE VIEW session_turns_original AS SELECT * FROM %s',p.source_relation);
END $$;

CREATE TABLE session_turn_content (
    session_id           uuid NOT NULL,
    turn_index           integer NOT NULL,
    input_text           text CHECK (octet_length(input_text) <= 8192),
    input_text_truncated boolean NOT NULL DEFAULT false,
    title                text CHECK (octet_length(title) <= 512),
    title_source         text,
    PRIMARY KEY (session_id, turn_index),
    FOREIGN KEY (session_id, turn_index) REFERENCES session_turns_keys(session_id, turn_index) ON DELETE CASCADE
);

CREATE TABLE session_turn_resource_usage (
    session_id    uuid NOT NULL,
    turn_index    integer NOT NULL,
    resource_type text NOT NULL CHECK (resource_type IN ('knowledge_base', 'skill', 'rule')),
    resource_id   uuid,
    reported_key  text CHECK (btrim(reported_key) <> ''),
    use_count     integer NOT NULL CHECK (use_count > 0),
    failed_count  integer CHECK (failed_count BETWEEN 0 AND use_count),
    UNIQUE NULLS NOT DISTINCT (session_id, turn_index, resource_type, resource_id, reported_key),
    CHECK (resource_id IS NOT NULL OR resource_type = 'skill'),
    CHECK (resource_id IS NULL OR reported_key IS NULL),
    CHECK (resource_type <> 'skill' OR resource_id IS NOT NULL OR failed_count IS NOT NULL),
    FOREIGN KEY (session_id, turn_index) REFERENCES session_turns_keys(session_id, turn_index) ON DELETE CASCADE,
    CHECK (resource_type <> 'rule' OR (use_count = 1 AND failed_count IS NULL))
);

CREATE TABLE reporting_skill_keys (
    resource_key text PRIMARY KEY CHECK (btrim(resource_key) <> ''),
    skill_id uuid NOT NULL REFERENCES skills(id)
);

DO $$
DECLARE tbl regclass; old_name name;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['experts'::regclass,'skills'::regclass] LOOP
        SELECT c.conname INTO STRICT old_name FROM pg_constraint c
        WHERE c.conrelid=tbl AND c.contype='c' AND
        (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
          WHERE a.attrelid=tbl AND a.attnum=ANY(c.conkey))=ARRAY['origin','ownership_type'];
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CHECK (origin IN (''local'',''package'',''builtin'') AND (origin=''local'' OR ownership_type=''system''))',tbl,old_name);
    END LOOP;
END $$;

-- 用户由部署初始化，迁移空库时并不存在。由初始化方传入已确认的系统资源负责人。
CREATE TABLE reporting_backfill (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    catalog_ready boolean NOT NULL DEFAULT false,
    writers_ready boolean NOT NULL DEFAULT false,
    paused boolean NOT NULL DEFAULT false,
    phase text NOT NULL DEFAULT 'waiting' CHECK (phase IN ('waiting','backfill','complete')),
    end_session uuid, cursor_session uuid, cursor_turn integer,
    checked_turns bigint NOT NULL DEFAULT 0,
    error_code text, error_at timestamptz,
    failures integer NOT NULL DEFAULT 0,
    retry_at timestamptz,
    read_new boolean NOT NULL DEFAULT false CHECK (NOT read_new OR phase='complete')
);
INSERT INTO reporting_backfill DEFAULT VALUES;

CREATE FUNCTION reporting_seed_catalog(owner_id uuid) RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (SELECT catalog_ready FROM reporting_backfill WHERE singleton FOR UPDATE) THEN RETURN; END IF;
    INSERT INTO experts (id,name,description,prompt,ownership_type,origin,created_by_user_id,owner_user_id,enabled)
    VALUES ('00000000-0000-8000-8000-000000000001','设计专家','客户端内置设计专家','','system','builtin',owner_id,owner_id,false);
WITH builtin(id, slug) AS (VALUES
    ('00000000-0000-8000-8001-000000000001'::uuid, 'craft-color'),
    ('00000000-0000-8000-8001-000000000002'::uuid, 'craft-typography'),
    ('00000000-0000-8000-8001-000000000003'::uuid, 'craft-anti-ai-slop'),
    ('00000000-0000-8000-8001-000000000004'::uuid, 'craft-state-coverage'),
    ('00000000-0000-8000-8001-000000000005'::uuid, 'design-review'),
    ('00000000-0000-8000-8001-000000000006'::uuid, 'canvas-workflow'),
    ('00000000-0000-8000-8001-000000000007'::uuid, 'craft-accessibility-baseline'),
    ('00000000-0000-8000-8001-000000000008'::uuid, 'html-design'),
    ('00000000-0000-8000-8001-000000000009'::uuid, 'design-discovery'),
    ('00000000-0000-8000-8001-000000000010'::uuid, 'design-refine'),
    ('00000000-0000-8000-8001-000000000011'::uuid, 'poster-design'),
    ('00000000-0000-8000-8001-000000000012'::uuid, 'image-production'),
    ('00000000-0000-8000-8001-000000000013'::uuid, 'image-design'),
    ('00000000-0000-8000-8001-000000000014'::uuid, 'visual-direction'),
    ('00000000-0000-8000-8001-000000000015'::uuid, 'ppt-designer'),
    ('00000000-0000-8000-8001-000000000016'::uuid, 'logo-design'),
    ('00000000-0000-8000-8001-000000000017'::uuid, 'greeting-card-design'),
    ('00000000-0000-8000-8001-000000000018'::uuid, 'image-generation'),
    ('00000000-0000-8000-8001-000000000019'::uuid, 'reference-image-style'),
    ('00000000-0000-8000-8001-000000000020'::uuid, 'short-drama-production-protocol'),
    ('00000000-0000-8000-8001-000000000021'::uuid, 'short-drama-storyboard'),
    ('00000000-0000-8000-8001-000000000022'::uuid, 'creative-director'),
    ('00000000-0000-8000-8001-000000000023'::uuid, 'short-drama-storyboard-workflow'),
    ('00000000-0000-8000-8001-000000000024'::uuid, 'short-drama-write'),
    ('00000000-0000-8000-8001-000000000025'::uuid, 'short-drama-assets'),
    ('00000000-0000-8000-8001-000000000026'::uuid, 'impeccable-design-polish'),
    ('00000000-0000-8000-8001-000000000027'::uuid, 'design-taste-frontend'),
    ('00000000-0000-8000-8001-000000000028'::uuid, 'emilkowalski-motion'),
    ('00000000-0000-8000-8001-000000000029'::uuid, 'short-drama-produce'),
    ('00000000-0000-8000-8001-000000000030'::uuid, 'image-style-generation'),
    ('00000000-0000-8000-8001-000000000031'::uuid, 'frontend-design'),
    ('00000000-0000-8000-8001-000000000032'::uuid, 'short-drama-develop'),
    ('00000000-0000-8000-8001-000000000033'::uuid, 'short-drama-video-prompts'),
    ('00000000-0000-8000-8001-000000000034'::uuid, 'threejs')
), seeded AS (
    INSERT INTO skills (id, ownership_type, owner_user_id, name, description, origin,
                        package_file_name, package_s3_key, package_size_bytes, package_sha256, file_count, enabled)
    SELECT id, 'system', owner_id, slug, '', 'builtin',
           '', '', 0, '', 0, false FROM builtin RETURNING id
), aliases AS (
    INSERT INTO reporting_skill_keys(resource_key, skill_id)
    SELECT 'skill:expert:monkeyai-design:' || b.slug, s.id FROM builtin b JOIN seeded s USING(id)
    RETURNING skill_id
)
INSERT INTO expert_skills(expert_id, skill_id)
SELECT '00000000-0000-8000-8000-000000000001'::uuid, skill_id FROM aliases;
    UPDATE reporting_backfill SET catalog_ready=true;
END $$;

CREATE FUNCTION reporting_project_skills(sid uuid,idx integer) RETURNS void
LANGUAGE sql SET search_path FROM CURRENT AS $$
    DELETE FROM session_turn_resource_usage WHERE session_id=sid AND turn_index=idx AND resource_type='skill';
    INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,resource_id,reported_key,use_count,failed_count)
    SELECT sid,idx,'skill',catalog_id,unresolved,count(*),count(*) FILTER (WHERE NOT ok)
    FROM (SELECT e.ok,coalesce(s.id,k.skill_id) catalog_id,
        CASE WHEN s.id IS NULL AND k.skill_id IS NULL THEN nullif(btrim(e.skill_id),'') END unresolved
        FROM session_skill_events e LEFT JOIN reporting_skill_keys k ON k.resource_key=e.skill_id
        LEFT JOIN skills s ON s.id=CASE WHEN e.skill_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN e.skill_id::uuid END
        WHERE e.session_id=sid AND e.turn_index=idx) events GROUP BY catalog_id,unresolved;
$$;
CREATE FUNCTION reporting_catalog_resource(kind text, raw_key text) RETURNS uuid
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    WITH candidate AS (SELECT CASE WHEN raw_key ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN raw_key::uuid END id)
    SELECT coalesce((SELECT CASE kind
        WHEN 'skill' THEN (SELECT s.id FROM skills s WHERE s.id=c.id)
        WHEN 'expert' THEN (SELECT e.id FROM experts e WHERE e.id=c.id OR (e.origin='builtin' AND raw_key='monkeyai-design' AND e.id='00000000-0000-8000-8000-000000000001'))
        WHEN 'rule' THEN (SELECT r.id FROM rules r WHERE r.id=c.id)
        WHEN 'knowledge_base' THEN (SELECT k.id FROM knowledge_bases k WHERE k.id=c.id)
        WHEN 'connector' THEN (SELECT t.id FROM connectors t WHERE t.id=c.id) END FROM candidate c),
        (SELECT skill_id FROM reporting_skill_keys WHERE kind='skill' AND resource_key=raw_key));
$$;

CREATE TABLE reporting_writer_leases (
    plane text PRIMARY KEY CHECK (plane IN ('control','proxy','standalone')),
    expires_at timestamptz NOT NULL
);

CREATE TABLE reporting_backfill_issues (
    session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turn_index integer NOT NULL CHECK (turn_index >= 0),
    reason text NOT NULL,
    PRIMARY KEY(session_id,turn_index,reason)
);
CREATE FUNCTION reporting_expected_skills(sid uuid,idx integer)
RETURNS TABLE(catalog_id uuid,unresolved text,uses bigint,failures bigint)
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT catalog_id,unresolved,count(*) AS uses,count(*) FILTER (WHERE NOT ok) AS failures
    FROM (SELECT e.ok,coalesce(s.id,k.skill_id) catalog_id,
        CASE WHEN s.id IS NULL AND k.skill_id IS NULL THEN nullif(btrim(e.skill_id),'') END unresolved
        FROM session_skill_events e LEFT JOIN reporting_skill_keys k ON k.resource_key=e.skill_id
        LEFT JOIN skills s ON s.id=CASE WHEN e.skill_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN e.skill_id::uuid END
        WHERE e.session_id=sid AND e.turn_index=idx) events GROUP BY catalog_id,unresolved;
$$;
CREATE FUNCTION reporting_backfill_batch(batch_size integer) RETURNS integer
LANGUAGE plpgsql SET search_path FROM CURRENT SET lock_timeout='2s' AS $$
DECLARE p reporting_backfill; sid uuid; idx integer; item record; n integer:=0; gone boolean; stop_at uuid; dev text; machine uuid; reasons text[]; mapped record;
BEGIN
    IF batch_size NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '批次应为 1 至 500 轮'; END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':reporting-facts',0)) THEN RETURN 0; END IF;
    SELECT * INTO STRICT p FROM reporting_backfill WHERE singleton FOR UPDATE;
    IF NOT p.writers_ready OR p.paused OR NOT p.catalog_ready OR p.phase='complete' OR session_turns_backfilling() THEN RETURN 0; END IF;
    IF p.phase='waiting' THEN
        SELECT id INTO stop_at FROM sessions ORDER BY id DESC LIMIT 1;
        UPDATE reporting_backfill SET end_session=stop_at,phase='backfill'; p.end_session:=stop_at;
    END IF;
    IF p.cursor_turn IS NULL THEN
        SELECT id INTO sid FROM sessions WHERE id<=p.end_session AND (p.cursor_session IS NULL OR id>p.cursor_session) ORDER BY id LIMIT 1;
    ELSE sid:=p.cursor_session; END IF;
    IF sid IS NULL THEN
        UPDATE reporting_backfill SET phase='complete', read_new=true WHERE singleton;
        RETURN 0;
    END IF;
    PERFORM 1 FROM sessions WHERE id=sid FOR NO KEY UPDATE;
    SELECT purged_at IS NOT NULL OR deleted_at IS NOT NULL INTO gone FROM sessions WHERE id=sid;
    IF NOT coalesce(gone,true) THEN
        IF p.cursor_turn IS NULL THEN
            SELECT device_id,machine_id INTO dev,machine FROM sessions WHERE id=sid;
            IF dev IS NOT NULL THEN
                IF dev !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
                    INSERT INTO reporting_backfill_issues VALUES (sid,0,'device_unmapped') ON CONFLICT DO NOTHING;
                ELSIF machine IS NULL THEN UPDATE sessions SET machine_id=dev::uuid WHERE id=sid;
                ELSIF machine<>dev::uuid THEN
                    INSERT INTO reporting_backfill_issues VALUES (sid,0,'device_conflict') ON CONFLICT DO NOTHING;
                END IF;
            END IF;
        END IF;
        FOR item IN SELECT k.turn_index,t.session_id AS fact,t.input_text,t.input_text_truncated,t.title,t.title_source,t.resources_snapshot_id
            FROM session_turns_keys k LEFT JOIN session_turns t USING(session_id,turn_index,started_at)
            WHERE k.session_id=sid AND k.turn_index>coalesce(p.cursor_turn,0) ORDER BY k.turn_index LIMIT batch_size LOOP
            idx:=item.turn_index;
            reasons:='{}';
            IF item.fact IS NULL THEN
                reasons:=array_append(reasons,'missing_fact');
            ELSE
                IF octet_length(item.input_text)>8192 OR octet_length(item.title)>512 THEN
                    reasons:=array_append(reasons,'content_too_long');
                ELSIF item.input_text IS NOT NULL OR item.title IS NOT NULL OR item.title_source IS NOT NULL OR item.input_text_truncated THEN
                    INSERT INTO session_turn_content VALUES (sid,idx,item.input_text,item.input_text_truncated,item.title,item.title_source)
                    ON CONFLICT (session_id,turn_index) DO NOTHING;
                    IF EXISTS (SELECT FROM session_turn_content c WHERE c.session_id=sid AND c.turn_index=idx AND
                        (c.input_text,c.input_text_truncated,c.title,c.title_source) IS DISTINCT FROM (item.input_text,item.input_text_truncated,item.title,item.title_source)) THEN
                        reasons:=array_append(reasons,'content_conflict');
                    END IF;
                END IF;
                IF EXISTS (SELECT FROM session_turn_resource_usage WHERE session_id=sid AND turn_index=idx AND resource_type='skill') THEN
                    IF EXISTS (WITH expected AS (SELECT * FROM reporting_expected_skills(sid,idx)), actual AS (
                        SELECT resource_id,reported_key,use_count,failed_count FROM session_turn_resource_usage WHERE session_id=sid AND turn_index=idx AND resource_type='skill')
                        (TABLE expected EXCEPT ALL TABLE actual) UNION ALL (TABLE actual EXCEPT ALL TABLE expected)) THEN
                        reasons:=array_append(reasons,'skill_conflict');
                    END IF;
                ELSE
                    BEGIN
                        INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,resource_id,reported_key,use_count,failed_count)
                        SELECT sid,idx,'skill',catalog_id,unresolved,uses,failures FROM reporting_expected_skills(sid,idx);
                    EXCEPTION WHEN numeric_value_out_of_range THEN reasons:=array_append(reasons,'skill_count_overflow');
                    END;
                END IF;
                IF EXISTS (SELECT FROM reporting_expected_skills(sid,idx) WHERE catalog_id IS NULL) THEN
                    reasons:=array_append(reasons,'skill_unmapped');
                END IF;
                FOR mapped IN SELECT i.kind,i.resource_id,i.catalog_resource_id,reporting_catalog_resource(i.kind,i.resource_id) AS expected
                    FROM session_resource_snapshot_items i WHERE i.session_id=sid AND i.snapshot_id=item.resources_snapshot_id LOOP
                    IF mapped.expected IS NULL THEN reasons:=array_append(reasons,'snapshot_unmapped');
                    ELSIF mapped.catalog_resource_id IS NULL THEN UPDATE session_resource_snapshot_items SET catalog_resource_id=mapped.expected
                        WHERE session_id=sid AND snapshot_id=item.resources_snapshot_id AND resource_id=mapped.resource_id;
                    ELSIF mapped.catalog_resource_id<>mapped.expected THEN reasons:=array_append(reasons,'snapshot_conflict'); END IF;
                END LOOP;
            END IF;
            INSERT INTO reporting_backfill_issues(session_id,turn_index,reason) SELECT DISTINCT sid,idx,r FROM unnest(reasons) r ON CONFLICT DO NOTHING;
            n:=n+1;
        END LOOP;
    END IF;
    UPDATE reporting_backfill SET cursor_session=sid,cursor_turn=CASE WHEN n=batch_size THEN idx END,checked_turns=checked_turns+n,error_code=NULL,error_at=NULL;
    RETURN greatest(n,1);
EXCEPTION WHEN lock_not_available THEN RETURN 0;
WHEN OTHERS THEN
    UPDATE reporting_backfill SET paused=true,error_code=SQLSTATE,error_at=clock_timestamp();
    RETURN -1;
END $$;

CREATE FUNCTION reporting_advance(batch_size integer, initial_admin text, standalone boolean) RETURNS integer
LANGUAGE plpgsql SET search_path FROM CURRENT SET lock_timeout='2s' AS $$
DECLARE p reporting_backfill; owner_id uuid; advanced integer; fault text;
BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':reporting-facts',0)) THEN RETURN 0; END IF;
    SELECT * INTO STRICT p FROM reporting_backfill WHERE singleton FOR UPDATE;
    IF p.phase='complete' OR p.paused OR p.retry_at>clock_timestamp() OR session_turns_backfilling() THEN RETURN 0; END IF;
    IF NOT (SELECT CASE WHEN standalone THEN count(*) FILTER (WHERE plane='standalone')=1
                   ELSE count(*) FILTER (WHERE plane IN ('control','proxy'))=2 END
            FROM reporting_writer_leases WHERE expires_at>clock_timestamp()) THEN RETURN 0; END IF;
    BEGIN
        IF NOT p.catalog_ready THEN
            SELECT id INTO owner_id FROM users WHERE role='admin' AND status='active' AND deleted_at IS NULL
            ORDER BY (lower(email)=lower(initial_admin)) DESC, joined_at,id LIMIT 1;
            IF owner_id IS NULL THEN RETURN 0; END IF;
            PERFORM reporting_seed_catalog(owner_id);
        END IF;
        IF NOT p.writers_ready THEN UPDATE reporting_backfill SET writers_ready=true; END IF;
        advanced:=reporting_backfill_batch(batch_size);
        IF advanced < 0 THEN SELECT error_code INTO fault FROM reporting_backfill;
        ELSE
            UPDATE reporting_backfill SET failures=0,retry_at=NULL,error_code=NULL,error_at=NULL
                WHERE failures<>0 OR retry_at IS NOT NULL OR error_code IS NOT NULL;
            RETURN advanced;
        END IF;
    EXCEPTION WHEN lock_not_available THEN RETURN 0;
              WHEN OTHERS THEN fault:=SQLSTATE;
    END;
    UPDATE reporting_backfill SET paused=false,failures=least(failures+1,6),error_code=fault,error_at=clock_timestamp(),
        retry_at=clock_timestamp()+least(1800,60*(1<<least(failures,5)))*interval '1 second';
    RETURN -1;
END $$;

-- 结束观察后正向清除不会再同步旧镜像，但墓碑仍须覆盖遗留正文。
CREATE FUNCTION reporting_purge_legacy(ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE p session_turns_partition_state; marker text:=coalesce(current_setting('monkeyai.turns_mirror',true),'');
BEGIN
    SELECT * INTO STRICT p FROM session_turns_partition_state;
    IF p.phase='partitioned' AND NOT p.mirror_legacy THEN
        PERFORM set_config('monkeyai.turns_mirror','purge',true);
        EXECUTE format('DELETE FROM %s WHERE session_id=ANY($1)',p.source_relation) USING ids;
        PERFORM set_config('monkeyai.turns_mirror',marker,true);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS session_turns_expert_window ON session_turns (started_at) INCLUDE (session_id,expert_id);
CREATE INDEX IF NOT EXISTS session_turns_expert_coverage ON session_turns (started_at,session_id)
    WHERE 'expert'=ANY(snapshot_covered_types) OR 'expert'=ANY(usage_covered_types);
CREATE INDEX IF NOT EXISTS sessions_reporting_cohort ON sessions (id) INCLUDE (owner_user_id,parent_session_id)
    WHERE NOT placeholder AND reporting_enabled_at IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL;
COMMIT;
