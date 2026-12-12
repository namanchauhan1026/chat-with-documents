CREATE TABLE virallens.chat_turns (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  version_id uuid NOT NULL,
  question text NOT NULL CHECK (char_length(question) BETWEEN 2 AND 500),
  answer jsonb NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
  UNIQUE (user_id, version_id, id),
  FOREIGN KEY (user_id, version_id) REFERENCES virallens.document_versions(user_id, id) ON DELETE CASCADE
);

CREATE INDEX ON virallens.chat_turns (user_id, version_id, sequence DESC);
ALTER TABLE virallens.chat_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE virallens.chat_turns FORCE ROW LEVEL SECURITY;
CREATE POLICY migration_owner ON virallens.chat_turns TO CURRENT_USER USING (true) WITH CHECK (true);

DO $$
DECLARE
  api_role text := current_setting('app.api_role');
BEGIN
  EXECUTE format(
    'CREATE POLICY own_records ON virallens.chat_turns TO %I
      USING (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
      WITH CHECK (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', api_role
  );
  EXECUTE format('GRANT SELECT, INSERT ON virallens.chat_turns TO %I', api_role);
END
$$;
