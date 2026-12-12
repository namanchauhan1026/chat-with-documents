CREATE OR REPLACE FUNCTION virallens.claim_ingestion_job()
RETURNS TABLE (job_id uuid, owner_id uuid, version_id uuid, token uuid, attempt integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  selected_job uuid;
  candidate virallens.ingestion_jobs%ROWTYPE;
BEGIN
  -- Claims, publication, and deletion all acquire the document lock first.
  SELECT j.id INTO selected_job
  FROM virallens.ingestion_jobs AS j
  JOIN virallens.document_versions AS v ON v.user_id = j.user_id AND v.id = j.version_id
  JOIN virallens.documents AS d ON d.user_id = v.user_id AND d.id = v.document_id
  WHERE v.status IN ('queued', 'processing')
    AND ((j.status = 'queued' AND j.available_at <= now())
      OR (j.status = 'processing' AND j.lease_expires_at <= now()))
  ORDER BY j.available_at, j.created_at, j.id
  FOR UPDATE OF d SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN RETURN; END IF;

  SELECT j.* INTO candidate
  FROM virallens.ingestion_jobs AS j
  JOIN virallens.document_versions AS v ON v.user_id = j.user_id AND v.id = j.version_id
  WHERE j.id = selected_job AND v.status IN ('queued', 'processing')
    AND ((j.status = 'queued' AND j.available_at <= now())
      OR (j.status = 'processing' AND j.lease_expires_at <= now()))
  FOR UPDATE OF j;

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

DO $$
DECLARE
  api_role text := current_setting('app.api_role');
BEGIN
  EXECUTE format('GRANT DELETE ON virallens.documents TO %I', api_role);
END
$$;
