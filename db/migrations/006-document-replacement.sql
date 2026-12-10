CREATE UNIQUE INDEX one_pending_document_version
  ON virallens.document_versions (user_id, document_id)
  WHERE status IN ('queued', 'processing');

CREATE FUNCTION virallens.lock_owned_document(target_id uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM virallens.documents AS d
    WHERE d.id = target_id
      AND d.user_id = nullif(current_setting('app.user_id', true), '')::uuid
    FOR UPDATE
  );
$$;

CREATE OR REPLACE FUNCTION virallens.lock_ingestion_claim(job_id uuid, owner_id uuid, token uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_document uuid;
BEGIN
  SELECT v.document_id INTO target_document
  FROM virallens.ingestion_jobs AS j
  JOIN virallens.document_versions AS v ON v.user_id = j.user_id AND v.id = j.version_id
  WHERE j.id = job_id AND j.user_id = owner_id AND j.claim_token = token;

  IF NOT FOUND OR NOT virallens.lock_owned_document(target_document) THEN RETURN false; END IF;

  RETURN EXISTS (
    SELECT 1 FROM virallens.ingestion_jobs AS j
    JOIN virallens.document_versions AS v ON v.user_id = j.user_id AND v.id = j.version_id
    WHERE j.id = job_id AND j.user_id = owner_id AND j.claim_token = token
      AND j.status = 'processing' AND j.lease_expires_at > clock_timestamp()
      AND NOT EXISTS (
        SELECT 1 FROM virallens.document_versions AS newer
        WHERE newer.user_id = v.user_id AND newer.document_id = v.document_id
          AND newer.version_number > v.version_number
      )
    FOR UPDATE OF j
  );
END
$$;

CREATE OR REPLACE FUNCTION virallens.finish_ingestion_claim(job_id uuid, owner_id uuid, token uuid, next_status text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  published_version uuid;
BEGIN
  IF NOT virallens.lock_ingestion_claim(job_id, owner_id, token) THEN RETURN false; END IF;

  UPDATE virallens.ingestion_jobs AS j
  SET status = next_status, claim_token = NULL, lease_expires_at = NULL,
      available_at = now() + j.attempts * interval '5 seconds'
  FROM virallens.document_versions AS v
  WHERE j.id = job_id AND j.user_id = owner_id AND j.claim_token = token
    AND j.lease_expires_at > clock_timestamp()
    AND v.user_id = j.user_id AND v.id = j.version_id AND v.status = next_status
    AND (next_status IN ('ready', 'failed') OR (next_status = 'queued' AND j.attempts < 3))
  RETURNING j.version_id INTO published_version;

  IF NOT FOUND THEN RETURN false; END IF;
  IF next_status <> 'ready' THEN RETURN true; END IF;

  -- Removing an older version also removes its original, chunks and job.
  DELETE FROM virallens.document_versions AS older
  USING virallens.document_versions AS current
  WHERE current.id = published_version AND current.user_id = owner_id
    AND older.user_id = current.user_id AND older.document_id = current.document_id
    AND older.version_number < current.version_number;

  UPDATE virallens.document_versions AS v
  SET is_active = true
  WHERE v.id = published_version AND v.user_id = owner_id;

  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION virallens.lock_owned_document(uuid) FROM PUBLIC;

DO $$
DECLARE
  api_role text := current_setting('app.api_role');
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION virallens.lock_owned_document(uuid) TO %I', api_role);
END
$$;
