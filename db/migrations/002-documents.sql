CREATE TABLE virallens.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES virallens.accounts(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, id)
);

CREATE INDEX ON virallens.documents (user_id, created_at DESC, id);

CREATE TABLE virallens.document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  is_active boolean NOT NULL DEFAULT false CHECK (NOT is_active OR status = 'ready'),
  parse_report jsonb,
  UNIQUE (user_id, id),
  UNIQUE (user_id, document_id, version_number),
  FOREIGN KEY (user_id, document_id) REFERENCES virallens.documents(user_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX ON virallens.document_versions (user_id, document_id) WHERE is_active;

CREATE TABLE virallens.document_files (
  version_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 5 AND 26214400),
  FOREIGN KEY (user_id, version_id) REFERENCES virallens.document_versions(user_id, id) ON DELETE CASCADE
);

CREATE TABLE virallens.ingestion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  version_id uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, version_id) REFERENCES virallens.document_versions(user_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  api_role text := current_setting('app.api_role');
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['documents', 'document_versions', 'document_files', 'ingestion_jobs']
  LOOP
    EXECUTE format('ALTER TABLE virallens.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE virallens.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY migration_owner ON virallens.%I
        TO CURRENT_USER USING (true) WITH CHECK (true)', table_name
    );
    EXECUTE format(
      'CREATE POLICY own_records ON virallens.%I TO %I
        USING (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
        WITH CHECK (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', table_name, api_role
    );
  END LOOP;

  EXECUTE format(
    'GRANT SELECT, INSERT ON virallens.documents, virallens.document_versions,
      virallens.document_files TO %I', api_role
  );
  EXECUTE format('GRANT INSERT ON virallens.ingestion_jobs TO %I', api_role);
END
$$;
