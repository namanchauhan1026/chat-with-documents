ALTER TABLE virallens.ingestion_jobs
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN claim_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD CHECK ((status = 'processing') = (claim_token IS NOT NULL AND lease_expires_at IS NOT NULL));

CREATE INDEX ON virallens.ingestion_jobs (available_at, created_at, id)
  WHERE status IN ('queued', 'processing');

CREATE TABLE virallens.chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  version_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  page_number integer NOT NULL CHECK (page_number > 0),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 1200),
  embedding_model text NOT NULL,
  embedding public.vector(384) NOT NULL,
  UNIQUE (user_id, version_id, ordinal),
  FOREIGN KEY (user_id, version_id) REFERENCES virallens.document_versions(user_id, id) ON DELETE CASCADE
);

ALTER TABLE virallens.chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE virallens.chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY migration_owner ON virallens.chunks TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE FUNCTION virallens.claim_ingestion_job()
RETURNS TABLE (job_id uuid, owner_id uuid, version_id uuid, token uuid, attempt integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  candidate virallens.ingestion_jobs%ROWTYPE;
BEGIN
  SELECT j.* INTO candidate
  FROM virallens.ingestion_jobs AS j
  JOIN virallens.document_versions AS v ON v.user_id = j.user_id AND v.id = j.version_id
  WHERE v.status IN ('queued', 'processing')
    AND ((j.status = 'queued' AND j.available_at <= now())
      OR (j.status = 'processing' AND j.lease_expires_at <= now()))
  ORDER BY j.available_at, j.created_at, j.id
  FOR UPDATE OF j SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN RETURN; END IF;

  IF candidate.attempts >= 3 THEN
    UPDATE virallens.document_versions AS v
    SET status = 'failed', parse_report = '{"errorCode":"worker_interrupted"}'::jsonb
    WHERE v.user_id = candidate.user_id AND v.id = candidate.version_id;
    UPDATE virallens.ingestion_jobs AS j
    SET status = 'failed', claim_token = NULL, lease_expires_at = NULL
    WHERE j.id = candidate.id;
    RETURN;
  END IF;

  UPDATE virallens.ingestion_jobs AS j
  SET status = 'processing', attempts = j.attempts + 1,
      claim_token = gen_random_uuid(), lease_expires_at = now() + interval '4 minutes'
  WHERE j.id = candidate.id
  RETURNING j.* INTO candidate;

  UPDATE virallens.document_versions AS v SET status = 'processing'
  WHERE v.user_id = candidate.user_id AND v.id = candidate.version_id;
  RETURN QUERY SELECT candidate.id, candidate.user_id, candidate.version_id, candidate.claim_token, candidate.attempts;
END
$$;

CREATE FUNCTION virallens.lock_ingestion_claim(job_id uuid, owner_id uuid, token uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM virallens.ingestion_jobs AS j
    WHERE j.id = job_id AND j.user_id = owner_id AND j.claim_token = token
      AND j.status = 'processing' AND j.lease_expires_at > clock_timestamp()
    FOR UPDATE
  );
$$;

CREATE FUNCTION virallens.finish_ingestion_claim(job_id uuid, owner_id uuid, token uuid, next_status text)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH finished AS (
    UPDATE virallens.ingestion_jobs AS j
    SET status = next_status, claim_token = NULL, lease_expires_at = NULL,
        available_at = now() + j.attempts * interval '5 seconds'
    WHERE j.id = job_id AND j.user_id = owner_id AND j.claim_token = token
      AND j.status = 'processing' AND j.lease_expires_at > clock_timestamp()
      AND (next_status IN ('ready', 'failed') OR (next_status = 'queued' AND j.attempts < 3))
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM finished);
$$;

REVOKE ALL ON FUNCTION virallens.claim_ingestion_job(),
  virallens.lock_ingestion_claim(uuid, uuid, uuid),
  virallens.finish_ingestion_claim(uuid, uuid, uuid, text) FROM PUBLIC;

DO $$
DECLARE
  worker_role text := current_setting('app.worker_role');
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['document_versions', 'document_files', 'chunks']
  LOOP
    EXECUTE format(
      'CREATE POLICY worker_owned_rows ON virallens.%I TO %I
        USING (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
        WITH CHECK (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', table_name, worker_role
    );
  END LOOP;
  EXECUTE format('GRANT USAGE ON SCHEMA virallens TO %I', worker_role);
  EXECUTE format('GRANT SELECT ON virallens.document_files, virallens.document_versions TO %I', worker_role);
  EXECUTE format('GRANT UPDATE (status, parse_report, is_active) ON virallens.document_versions TO %I', worker_role);
  EXECUTE format('GRANT INSERT ON virallens.chunks TO %I', worker_role);
  EXECUTE format('GRANT EXECUTE ON FUNCTION virallens.claim_ingestion_job(),
    virallens.lock_ingestion_claim(uuid, uuid, uuid),
    virallens.finish_ingestion_claim(uuid, uuid, uuid, text) TO %I', worker_role);
END
$$;
