DO $$
DECLARE
  api_role text := current_setting('app.api_role');
BEGIN
  EXECUTE format('GRANT SELECT ON virallens.chunks TO %I', api_role);
  EXECUTE format(
    'CREATE POLICY api_owned_chunks ON virallens.chunks FOR SELECT TO %I
       USING (user_id = nullif(current_setting(''app.user_id'', true), '''')::uuid)',
    api_role
  );
END
$$;
