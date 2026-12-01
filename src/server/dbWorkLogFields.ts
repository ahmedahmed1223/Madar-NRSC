/** Derived index for the presence of a custom field in a particular department model. */
export const SQLITE_WORK_LOG_FIELDS = `
  CREATE TABLE work_log_field_index (
    department_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    PRIMARY KEY (department_id, template_id, field_id, entry_id)
  ) WITHOUT ROWID;
  CREATE INDEX idx_work_log_field_entry ON work_log_field_index(entry_id);

  INSERT INTO work_log_field_index
    SELECT json_extract(e.data, '$.departmentId'), json_extract(e.data, '$.templateId'), f.key, e.id
    FROM entities e, json_each(e.data, '$.values') f
    WHERE e.collection = 'workLogEntries' AND e.deleted = 0 AND json_type(e.data, '$.values') = 'object'
      AND json_type(e.data, '$.departmentId') = 'text' AND json_type(e.data, '$.templateId') = 'text';

  CREATE TRIGGER work_log_field_insert AFTER INSERT ON entities
    WHEN NEW.collection = 'workLogEntries' AND NEW.deleted = 0 BEGIN
      INSERT INTO work_log_field_index
        SELECT json_extract(NEW.data, '$.departmentId'), json_extract(NEW.data, '$.templateId'), f.key, NEW.id
        FROM json_each(NEW.data, '$.values') f
        WHERE json_type(NEW.data, '$.values') = 'object'
          AND json_type(NEW.data, '$.departmentId') = 'text' AND json_type(NEW.data, '$.templateId') = 'text';
    END;
  CREATE TRIGGER work_log_field_update AFTER UPDATE OF data, deleted ON entities
    WHEN NEW.collection = 'workLogEntries' BEGIN
      DELETE FROM work_log_field_index WHERE entry_id = NEW.id;
      INSERT INTO work_log_field_index
        SELECT json_extract(NEW.data, '$.departmentId'), json_extract(NEW.data, '$.templateId'), f.key, NEW.id
        FROM json_each(NEW.data, '$.values') f
        WHERE NEW.deleted = 0 AND json_type(NEW.data, '$.values') = 'object'
          AND json_type(NEW.data, '$.departmentId') = 'text' AND json_type(NEW.data, '$.templateId') = 'text';
    END;
  CREATE TRIGGER work_log_field_delete AFTER DELETE ON entities
    WHEN OLD.collection = 'workLogEntries' BEGIN
      DELETE FROM work_log_field_index WHERE entry_id = OLD.id;
    END;
`;

export const POSTGRES_WORK_LOG_FIELDS = `
  CREATE TABLE work_log_field_index (
    department_id TEXT COLLATE "C" NOT NULL,
    template_id TEXT COLLATE "C" NOT NULL,
    field_id TEXT COLLATE "C" NOT NULL,
    entry_id TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (department_id, template_id, field_id, entry_id)
  );
  CREATE INDEX idx_work_log_field_entry ON work_log_field_index(entry_id);

  INSERT INTO work_log_field_index
    SELECT e.data::jsonb ->> 'departmentId', e.data::jsonb ->> 'templateId', f.key, e.id
    FROM entities e CROSS JOIN LATERAL jsonb_object_keys(
      CASE WHEN jsonb_typeof(e.data::jsonb -> 'values') = 'object' THEN e.data::jsonb -> 'values' ELSE '{}'::jsonb END
    ) f(key)
    WHERE e.collection = 'workLogEntries' AND e.deleted = 0
      AND e.data::jsonb ->> 'departmentId' IS NOT NULL AND e.data::jsonb ->> 'templateId' IS NOT NULL;

  CREATE FUNCTION madar_sync_work_log_fields() RETURNS TRIGGER LANGUAGE plpgsql AS $$
  DECLARE payload JSONB;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      DELETE FROM work_log_field_index WHERE entry_id = OLD.id;
      RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      DELETE FROM work_log_field_index WHERE entry_id = NEW.id;
    END IF;
    IF NEW.deleted <> 0 THEN RETURN NULL; END IF;
    payload := NEW.data::jsonb;
    IF jsonb_typeof(payload -> 'values') = 'object'
       AND payload ->> 'departmentId' IS NOT NULL AND payload ->> 'templateId' IS NOT NULL THEN
      INSERT INTO work_log_field_index
        SELECT payload ->> 'departmentId', payload ->> 'templateId', f.key, NEW.id
        FROM jsonb_object_keys(payload -> 'values') f(key);
    END IF;
    RETURN NULL;
  END;
  $$;
  CREATE TRIGGER work_log_field_insert AFTER INSERT ON entities
    FOR EACH ROW WHEN (NEW.collection = 'workLogEntries') EXECUTE FUNCTION madar_sync_work_log_fields();
  CREATE TRIGGER work_log_field_update AFTER UPDATE OF data, deleted ON entities
    FOR EACH ROW WHEN (NEW.collection = 'workLogEntries') EXECUTE FUNCTION madar_sync_work_log_fields();
  CREATE TRIGGER work_log_field_delete AFTER DELETE ON entities
    FOR EACH ROW WHEN (OLD.collection = 'workLogEntries') EXECUTE FUNCTION madar_sync_work_log_fields();
`;
