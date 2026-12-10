# ViralLens · Chat with your documents

ViralLens is a take-home project for asking questions about private PDFs and showing the evidence behind each answer. The current milestone supports signing up and signing in with private, expiring sessions. The TypeScript worker currently checks its database connection.

## Run locally

Run the commands below from the directory containing this README. Choose the setup that matches where your PostgreSQL server runs.

### App and PostgreSQL in Docker

Install Docker with Compose. Generate the missing passwords in the ignored `.env` file. Keep the existing passwords when reusing a database volume.

```bash
(
  umask 077
  touch .env
  for key in POSTGRES_PASSWORD API_DB_PASSWORD WORKER_DB_PASSWORD; do
    if ! grep -Eq "^${key}=.+$" .env; then
      printf '\n%s=%s\n' "$key" "$(openssl rand -hex 24)" >> .env
    fi
  done
)
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000) to create an account. The same web origin serves [`/api/health`](http://localhost:3000/api/health). A one-shot migration service applies the schema before the API and worker start. Both connect with their own restricted roles.

```bash
docker compose down
```

### App and PostgreSQL on your machine

Use Node.js 24 and a local PostgreSQL server with pgvector installed. Create a project database and run [`db/init.sql`](db/init.sql) in it once using a database role that can enable extensions. Substitute your database name and administrator below.

```bash
psql -h 127.0.0.1 -U YOUR_ADMIN_USER -d YOUR_DATABASE -v ON_ERROR_STOP=1 -f db/init.sql
cp .env.local-db.example .env.local-db
npm ci
```

Fill in `.env.local-db` with two distinct PostgreSQL role names and passwords. Add the migration connection to a separate ignored `.env.local-admin` file.

```env
DATABASE_ADMIN_URL=postgresql://YOUR_ADMIN_USER:YOUR_ADMIN_PASSWORD@127.0.0.1:5432/YOUR_DATABASE
```

Use the same database in all three URLs. The migration role needs to own that database and be able to create roles. The runner creates the restricted roles if absent. Percent-encode URL-reserved characters in credentials. Run migrations, then start the API and frontend in separate terminals.

```bash
npm run db:migrate
```

```bash
npm run dev:api
```

```bash
npm run dev:web -- --port 3001
```

Open [localhost:3001/api/health](http://localhost:3001/api/health) to verify the connection. Run `npm run dev:worker` to check the worker's connection. The worker currently exits after the check.

### App in Docker with PostgreSQL on your machine

Set up the database as above. Copy the connection example to `.env.host-db`, add `DATABASE_ADMIN_URL`, change the hostname in all three URLs to `host.docker.internal`, and set `WEB_PORT=3002`. On Linux, configure PostgreSQL to listen on an address reachable from Docker and allow password-authenticated connections from the Docker network for the project database and its three roles. The Compose file supplies the host gateway mapping and runs the migrations.

```bash
docker compose --env-file .env.host-db -f compose.host-db.yaml -p virallens-host-db up --build
```

Open [localhost:3002/api/health](http://localhost:3002/api/health). Stop this stack with `docker compose --env-file .env.host-db -f compose.host-db.yaml -p virallens-host-db down`. The separate project name lets this mode run alongside the all-Docker mode.

## Development checks

Use Node.js 24 and npm. Start the app before running the smoke tests. They default to port `3000`. Set `APP_URL` to the matching URL when using another port, for example `APP_URL=http://127.0.0.1:3001 npm test`.

```bash
npm ci
npm run lint
npm run typecheck
npm run build
npm test
```

Run `npm run test:auth` against a test database with the app started. Supply `TEST_DATABASE_ADMIN_URL`, `TEST_DATABASE_URL`, and `TEST_WORKER_DATABASE_URL` for that database, plus `APP_URL` if using a different port. The test uses the actual roles to check account isolation, PostgreSQL connection reuse, session expiry, and logout.

## Accounts and sessions

The API hashes passwords with Argon2id and stores digests of random session tokens. A session expires after seven days. The cookie is HttpOnly and SameSite=Lax, and HTTPS origins also receive the Secure flag. For a deployment, set `APP_ORIGIN` to the public HTTPS origin. For native development on a different port, set `WEB_PORT` in `.env.local-db` to match the frontend port.

Authentication writes require the configured browser origin. Signup and login are rate-limited by the direct connection, so requests through the same local Next.js proxy share a limit. PostgreSQL enforces row-level security for sessions, with the tenant set only for the lifetime of one transaction. The worker has its own database role.

## Backend structure

The Express backend is organized by feature. [`apps/api/src/auth/`](apps/api/src/auth/) contains the auth feature and is the pattern for new features.

| File suffix | Responsibility |
| --- | --- |
| `.routes.ts` | Register URLs and middleware |
| `.controller.ts` | Read requests and send HTTP responses |
| `.validators.ts` | Define request schemas and validate input |
| `.service.ts` | Implement application rules and coordinate transactions |
| `.model.ts` | Run parameterized PostgreSQL queries |

[`app.ts`](apps/api/src/app.ts) mounts the routers and shared error handler. [`server.ts`](apps/api/src/server.ts) owns startup and shutdown. [`database.ts`](apps/api/src/database.ts) provides the shared pool and transaction helpers.

## Git

Run Git commands from the directory containing this README. The `.env.example` and `.env.local-db.example` files are configuration templates. Keep your filled-in environment files private.

To enable the staged secret scan, run `git config --local core.hooksPath .githooks`. The hook uses a local Gitleaks binary when available and can run the pinned scanner container through Docker.

## Planned ingestion limits and models

- Target limits for ingestion are 25 MiB and 300 pages per PDF. The upload API and worker will enforce these in Steps 03 and 04.
- The planned local embedding model is [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5). The ingestion setup will download and cache the weights once. An offline runtime needs those weights already cached.
- This milestone starts without model downloads or API keys. Choose the generation backend after measuring cold start with a candidate local model.
