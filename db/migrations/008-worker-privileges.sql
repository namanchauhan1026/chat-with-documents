DO $$
DECLARE
  worker_role text := current_setting('app.worker_role');
BEGIN
  EXECUTE format('REVOKE UPDATE (is_active) ON virallens.document_versions FROM %I', worker_role);
END
$$;
