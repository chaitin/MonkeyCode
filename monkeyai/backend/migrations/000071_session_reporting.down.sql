BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':session-turns-monthly',0));
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':reporting-facts',0));
LOCK TABLE reporting_backfill_issues,sessions,session_turn_content,session_turn_resource_usage,session_resource_snapshot_items,experts,skills,reporting_skill_keys IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE p session_turns_partition_state; rel regclass; used boolean; old_name name;
BEGIN
    SELECT * INTO STRICT p FROM session_turns_partition_state FOR UPDATE;
    IF EXISTS (SELECT FROM reporting_backfill_issues) THEN RAISE EXCEPTION '已有不兼容记录，不得丢弃核查结果'; END IF;
    IF EXISTS (SELECT FROM session_turn_content) OR EXISTS (SELECT FROM session_turn_resource_usage)
       OR EXISTS (SELECT FROM sessions WHERE machine_id IS NOT NULL)
       OR EXISTS (SELECT FROM session_resource_snapshot_items WHERE catalog_resource_id IS NOT NULL)
       OR EXISTS (SELECT FROM reporting_skill_keys) OR EXISTS (SELECT FROM experts WHERE origin='builtin')
       OR EXISTS (SELECT FROM skills WHERE origin='builtin') THEN
        RAISE EXCEPTION '已有新版上报数据，请回退读取开关，不得直接降级结构';
    END IF;
    DROP INDEX sessions_reporting_cohort,session_turns_expert_coverage,session_turns_expert_window;
    DROP VIEW session_turns_original;
    FOREACH rel IN ARRAY ARRAY[p.source_relation,p.target_relation] LOOP
        EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',rel);
        EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE expert_known IS NOT NULL OR expert_id IS NOT NULL OR snapshot_covered_types IS NOT NULL OR usage_covered_types IS NOT NULL)',rel) INTO used;
        IF used THEN RAISE EXCEPTION '已有新版轮次，不能降级'; END IF;
        EXECUTE format('ALTER TABLE %s DROP COLUMN expert_id, DROP COLUMN expert_known, DROP COLUMN snapshot_covered_types, DROP COLUMN usage_covered_types',rel);
    END LOOP;
    EXECUTE format('CREATE VIEW session_turns_original AS SELECT * FROM %s',p.source_relation);
    FOREACH rel IN ARRAY ARRAY['experts'::regclass,'skills'::regclass] LOOP
        SELECT c.conname INTO STRICT old_name FROM pg_constraint c WHERE c.conrelid=rel AND c.contype='c' AND
        (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid=rel AND a.attnum=ANY(c.conkey))=ARRAY['origin','ownership_type'];
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CHECK (origin IN (''local'',''package'') AND (origin=''local'' OR ownership_type=''system''))',rel,old_name);
    END LOOP;
END $$;
DROP FUNCTION reporting_purge_legacy(uuid[]);
DROP FUNCTION reporting_advance(integer,text,boolean);
DROP FUNCTION reporting_backfill_batch(integer);
DROP FUNCTION reporting_expected_skills(uuid,integer);
DROP FUNCTION reporting_catalog_resource(text,text);
DROP FUNCTION reporting_project_skills(uuid,integer);
DROP FUNCTION reporting_seed_catalog(uuid);
DROP TABLE reporting_backfill_issues,reporting_writer_leases,reporting_backfill;
DROP TABLE reporting_skill_keys,session_turn_content,session_turn_resource_usage;
ALTER TABLE sessions DROP COLUMN machine_id;
ALTER TABLE session_resource_snapshot_items DROP COLUMN catalog_resource_id;
COMMIT;
