# ViralLens · Chat with your documents

ViralLens is a take-home project for asking questions about private PDFs and showing the evidence behind each answer. You can upload PDFs, watch them index, and download the originals from your private document list.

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

To inspect the Docker database in DBeaver or another PostgreSQL viewer, connect to host `127.0.0.1`, port `5433`, database `virallens`, and user `virallens`. Use the `POSTGRES_PASSWORD` from your ignored `.env` file. Application tables are in the `virallens` schema. Set `POSTGRES_PORT` in `.env` if you need a different host port.

```bash
docker compose down
```

### App and PostgreSQL on your machine

Use Node.js 24 and a local PostgreSQL server with pgvector installed. Create a project database and run [`db/init.sql`](db/init.sql) in it once using a database role that can enable extensions. Substitute your database name and administrator below.

```bash
psql -h 127.0.0.1 -U YOUR_ADMIN_USER -d YOUR_DATABASE -v ON_ERROR_STOP=1 -f db/init.sql
cp .env.local-db.example .env.local-db
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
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

Open [localhost:3001/api/health](http://localhost:3001/api/health) to verify the connection. Run `npm run dev:worker` in a third terminal to process uploads.

### App in Docker with PostgreSQL on your machine

Set up the database as above. Copy the connection example to `.env.host-db`, add `DATABASE_ADMIN_URL`, change the hostname in all three URLs to `host.docker.internal`, and set `WEB_PORT=3002`. On Linux, configure PostgreSQL to listen on an address reachable from Docker and allow password-authenticated connections from the Docker network for the project database and its three roles. The Compose file supplies the host gateway mapping and runs the migrations.

```bash
docker compose --env-file .env.host-db -f compose.host-db.yaml -p virallens-host-db up --build
```

Open [localhost:3002/api/health](http://localhost:3002/api/health). Stop this stack with `docker compose --env-file .env.host-db -f compose.host-db.yaml -p virallens-host-db down`. The separate project name lets this mode run alongside the all-Docker mode.

## Development checks

Use Node.js 24 and npm. Start the app before running the smoke tests. They default to port `3000`. Set `APP_URL` to the matching URL when using another port, for example `APP_URL=http://127.0.0.1:3001 npm test`.

```bash
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
npm run lint
npm run typecheck
npm run build
npm test
```

Run `npm run test:auth` against a test database with the app started. Supply `TEST_DATABASE_ADMIN_URL`, `TEST_DATABASE_URL`, and `TEST_WORKER_DATABASE_URL` for that database, plus `APP_URL` if using a different port. The test uses the actual roles to check account isolation, PostgreSQL connection reuse, session expiry, and logout.

Run `npm run test:documents` with the same test app, admin, and API connection settings. It verifies the upload limit, PDF signatures, private downloads, and ownership constraints under the API role.

Run `npm run test:ingestion` with the worker running and the same connection variables as the auth tests. It checks real embeddings, page provenance, unusable PDFs, and recovery after a worker lease expires.

Run `npm run test:chat` with the worker running and the test admin and API connections configured. It checks retrieval through the public web origin, forged and stale citations, weak evidence, and a second account's private document.

## Accounts and sessions

The API hashes passwords with Argon2id and stores digests of random session tokens. A session expires after seven days. The cookie is HttpOnly and SameSite=Lax, and HTTPS origins also receive the Secure flag. For a deployment, set `APP_ORIGIN` to the public HTTPS origin. For native development on a different port, set `WEB_PORT` in `.env.local-db` to match the frontend port.

Authentication writes require the configured browser origin. Signup and login are rate-limited by the direct connection, so requests through the same local Next.js proxy share a limit. PostgreSQL enforces row-level security for sessions, with the tenant set only for the lifetime of one transaction. The worker has its own database role.

## PDF uploads

The upload endpoint accepts one PDF up to 25 MiB. It checks the file signature, limits upload attempts per account, and stores the document, pending version, original bytes, and ingestion job in one PostgreSQL transaction.

Downloads require the owning account's session. The API serves the original as an attachment with private caching disabled, and returns the same 404 for missing files and files owned by another account.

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

## PDF indexing

The worker extracts the text layer from up to 300 pages, groups it into page-scoped chunks, and stores 384-dimensional embeddings in PostgreSQL. A successful first version becomes active in the same transaction. Encrypted PDFs and PDFs without readable text show an error. A ready PDF can still report individual pages without readable text. OCR is a later feature.

Table lookups support searchable PDFs with a header on each page, aligned numeric columns, and a row label in the first column. The worker keeps complete rows, repeats headers in each chunk, and can join labels that wrap onto a nearby line. Ask for a named row and column, such as “What is the throughput for Powder Mixer?” An explicit unit in the header, such as `Throughput (kg/h)`, is returned with a bare number. Citations show the row and its headers, and open the original page.

Check **Extraction gaps** for pages with missing text or a detected table layout the worker could not verify. Uncertain rows are excluded from search. Tables with merged or irregular cells, headers carried over from an earlier page, and scanned tables may be missed or skipped. Re-upload a PDF indexed before table support to make its table cells searchable. Run `npm run test:layout` for the synthetic layout checks.

The worker downloads the quantized [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5) weights on the first text-bearing upload. It runs inference locally. Docker persists weights in the `embedding-cache` volume, and native development uses `.cache/embeddings` by default. Set `EMBEDDINGS_CACHE_DIR` to choose a native cache path. Set `EMBEDDINGS_OFFLINE=1` after warming the cache to disable remote model access. Document text stays in the app during indexing.

Each ingestion job has a lease and up to three attempts. The parser runs in a separate process with a 256 MiB V8 old-space limit, a 30-second extraction deadline, and a 180-second embedding deadline. Docker caps the entire worker at 1 GiB. The document list refreshes while jobs are pending.

## Replacing a PDF

Choose **Replace PDF** on an existing document and upload the revised file. The document keeps its name and chat scope. The current PDF stays downloadable and searchable while the new version indexes, including when the replacement fails. Identical copies of the current or pending PDF are rejected, and one replacement can be pending per document.

On success, the worker publishes the new version and removes superseded PDF bytes, chunks, and jobs in one transaction. The workspace hides answers that cite a replaced version after it refreshes the list.

## Verified answers

Once a PDF is **Ready**, use **Ask your documents** to search all ready PDFs or select a single PDF. Each source shows the verified quote, document version, and page. **Open page** previews that page in the workspace. The question thread is kept in the current browser tab and clears on reload or sign-out.

The authenticated `POST /api/chat` endpoint accepts a JSON body with a `question` and an optional `documentId`. Send it from the same browser origin as the app. The API uses the worker's embedding model for the question and searches the signed-in user's active, ready PDF versions. It ranks candidates with pgvector cosine similarity, then uses topic overlap as an extra check before answering.

The default mode returns complete sentences directly from verified source chunks. When keyword matching finds no sentence, the API compares the question to individual source sentences using the local embedding model. This can find paraphrases such as “getting my money back” for “request a refund.” If the matches are weak or two different sentences score nearly the same, the API abstains.

An answer includes the document title, version, page, exact quote, and URL for the authorized original. The API returns `not_found` when it cannot verify a passage, and `partial` when it retains only some evidence or finds potentially conflicting values. The paraphrase fallback was checked against focused fixtures and can still miss questions in unfamiliar documents.

To use a local Ollama model to select evidence, set `OLLAMA_MODEL` to an installed model that supports structured output. Native development uses `http://127.0.0.1:11434` by default. In Docker, the default is `http://host.docker.internal:11434`. Set `OLLAMA_URL` if your Ollama server listens on a different reachable address.

When enabled, Ollama receives the question and selected quotes as data. Its draft has to cite complete, unchanged source sentences. The API checks that cited versions are still active before responding. If the configured provider is unreachable, the endpoint returns `502`.
