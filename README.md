# ViralLens · Chat with your documents

ViralLens is a take-home project for asking questions about private PDFs and showing the evidence behind each answer. The current milestone provides the Next.js frontend, Express API, PostgreSQL with pgvector, and a TypeScript worker startup check.

## Run locally

Install Docker with Compose and run the commands below from the directory containing this README. On the first run, create an ignored `.env` with a fresh local database password. Use a URL-safe password because Compose uses it to construct the database connection string.

```bash
(umask 077; set -C; printf 'POSTGRES_PASSWORD=%s\nWEB_PORT=3000\n' "$(openssl rand -hex 24)" > .env)
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). The same web origin serves [`/api/health`](http://localhost:3000/api/health), proxied by Next.js to Express. Express checks the database by running a pgvector query. The worker does its own startup check and exits successfully. The database volume retains its initialized password. Keep the same `.env` when restarting against that volume.

```bash
docker compose down
```

## Development checks

Use Node.js 24 and npm. Start Compose before running the smoke tests. If you set a different `WEB_PORT`, set `APP_URL` to the matching URL when calling `npm test`.

```bash
npm ci
npm run lint
npm run typecheck
npm run build
npm test
```

## Git

Run Git commands from the directory containing this README. Commit `.env.example` as the configuration template and keep your local `.env` private.

To enable the staged secret scan, run `git config --local core.hooksPath .githooks`. The hook uses a local Gitleaks binary when available and can run the pinned scanner container through Docker.

## Planned ingestion limits and models

- Target limits for ingestion are 25 MiB and 300 pages per PDF. The upload API and worker will enforce these in Steps 03 and 04.
- The planned local embedding model is [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5). The ingestion setup will download and cache the weights once. An offline runtime needs those weights already cached.
- This milestone starts without model downloads or API keys. Choose the generation backend after measuring cold start with a candidate local model.

The scaffold uses the bootstrap database role. Step 02 introduces the separate runtime role and tenant policies before accounts or document data are introduced.
