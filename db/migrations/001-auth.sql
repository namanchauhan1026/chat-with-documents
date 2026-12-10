CREATE TABLE virallens.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE virallens.sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES virallens.accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE INDEX ON virallens.sessions (user_id, expires_at);

ALTER TABLE virallens.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE virallens.accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE virallens.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE virallens.sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY account_registry ON virallens.accounts
  TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE POLICY session_registry ON virallens.sessions
  TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE FUNCTION virallens.register_account(new_email text, new_password_hash text)
RETURNS TABLE (id uuid, email text)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO virallens.accounts AS account (email, password_hash)
  VALUES (new_email, new_password_hash)
  ON CONFLICT (email) DO NOTHING
  RETURNING account.id, account.email;
$$;

CREATE FUNCTION virallens.find_login(account_email text)
RETURNS TABLE (id uuid, email text, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT account.id, account.email, account.password_hash
  FROM virallens.accounts AS account
  WHERE account.email = account_email;
$$;

CREATE FUNCTION virallens.find_session(session_hash text)
RETURNS TABLE (id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT account.id, account.email
  FROM virallens.sessions AS session
  JOIN virallens.accounts AS account ON account.id = session.user_id
  WHERE session.token_hash = session_hash AND session.expires_at > now();
$$;

REVOKE ALL ON FUNCTION virallens.register_account(text, text),
  virallens.find_login(text), virallens.find_session(text) FROM PUBLIC;

DO $$
DECLARE
  api_role text := current_setting('app.api_role');
  worker_role text := current_setting('app.worker_role');
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I, %I', current_database(), api_role, worker_role);
  EXECUTE format('GRANT USAGE ON SCHEMA virallens TO %I', api_role);
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON virallens.sessions TO %I', api_role);
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION virallens.register_account(text, text),
      virallens.find_login(text), virallens.find_session(text) TO %I', api_role
  );
  EXECUTE format(
    'CREATE POLICY own_sessions ON virallens.sessions TO %I
      USING (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)
      WITH CHECK (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)', api_role
  );
END
$$;
