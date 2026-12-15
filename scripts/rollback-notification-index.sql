-- 8.3.0 -> 7.11.0. Stop Madar first. Run with psql -X -v ON_ERROR_STOP=1
-- -v madar_schema=<active schema> -f scripts/rollback-notification-index.sql.
BEGIN;
SET LOCAL search_path TO pg_catalog;
SET LOCAL lock_timeout TO '5s';
SET LOCAL madar.rollback_schema TO :'madar_schema';
DO $rollback$
DECLARE
  ns text := current_setting('madar.rollback_schema');
  idx regclass := to_regclass(format('%I.idx_notification_action_link', ns));
  versions integer[];
  expected text := format($ddl$CREATE INDEX idx_notification_action_link ON %I.entities USING btree ((((data)::json ->> 'linkUrl'::text))) WHERE ((collection = 'notifications'::text) AND (deleted = 0) AND (((data)::json ->> 'actionKind'::text) <> 'task-completed'::text) AND (((data)::json ->> 'resolvedAt'::text) IS NULL))$ddl$, ns);
BEGIN
  EXECUTE format('LOCK TABLE %I.entities IN ACCESS EXCLUSIVE MODE', ns);
  EXECUTE format('SELECT array_agg(version ORDER BY version) FROM %I.schema_migrations', ns) INTO versions;
  IF versions IS DISTINCT FROM ARRAY(SELECT generate_series(1, 15)) THEN
    RAISE EXCEPTION 'Unexpected migration history for 7.11.0 rollback' USING ERRCODE = 'P8301';
  END IF;
  IF idx IS NULL THEN RETURN; END IF;
  IF pg_get_indexdef(idx) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Unexpected notification index definition, refusing rollback' USING ERRCODE = 'P8302';
  END IF;
  EXECUTE format('DROP INDEX %I.idx_notification_action_link RESTRICT', ns);
END;
$rollback$;
COMMIT;
