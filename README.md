# ViralLens · Chat with your documents

ViralLens is a take-home project for asking questions about private PDFs and showing the evidence behind each answer. The current milestone provides the Next.js frontend, Express API, PostgreSQL with pgvector, and a TypeScript worker startup check.

## Run locally

Run the commands below from the directory containing this README. Choose the setup that matches where your PostgreSQL server runs.

### App and PostgreSQL in Docker

Install Docker with Compose. On the first run, create an ignored `.env` with a fresh local database password. Use a URL-safe password because Compose uses it to construct the database connection string.

```bash
(umask 077; set -C; printf 'POSTGRES_PASSWORD=%s\nWEB_PORT=3000\n' "$(openssl rand -hex 24)" > .env)
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The same web origin serves [`/api/health`](http://localhost:3000/api/health), proxied by Next.js to Express. Express checks the database by running a pgvector query. The worker does its own startup check and exits successfully. The database volume retains its initialized password. Keep the same `.env` when restarting against that volume.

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

Fill in `.env.local-db` with the app's database credentials. Percent-encode URL-reserved characters in the username or password. Start the API and frontend in separate terminals.

```bash
npm run dev:api
```

```bash
npm run dev:web -- --port 3001
```

Open [localhost:3001/api/health](http://localhost:3001/api/health) to verify the connection. Run `npm run dev:worker` to check the worker's connection. The worker currently exits after the check.

### App in Docker with PostgreSQL on your machine

Set up the database as above. Copy the connection example to `.env.host-db`, fill in your credentials, change the database hostname to `host.docker.internal`, and add `WEB_PORT=3002`. On Linux, configure PostgreSQL to listen on an address reachable from Docker and allow password-authenticated connections from the Docker network for the app database and role. The Compose file supplies the host gateway mapping.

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

## Git

Run Git commands from the directory containing this README. The `.env.example` and `.env.local-db.example` files are configuration templates. Keep your filled-in environment files private.

To enable the staged secret scan, run `git config --local core.hooksPath .githooks`. The hook uses a local Gitleaks binary when available and can run the pinned scanner container through Docker.

## Planned ingestion limits and models

- Target limits for ingestion are 25 MiB and 300 pages per PDF. The upload API and worker will enforce these in Steps 03 and 04.
- The planned local embedding model is [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5). The ingestion setup will download and cache the weights once. An offline runtime needs those weights already cached.
- This milestone starts without model downloads or API keys. Choose the generation backend after measuring cold start with a candidate local model.

The scaffold uses the bootstrap database role. Step 02 introduces the separate runtime role and tenant policies before accounts or document data are introduced.
