# ViralLens · Chat with your documents

ViralLens is a take-home project for asking questions about private PDFs and showing the evidence behind each answer. You can upload PDFs, watch them index, and download the originals from your private document list.

## Run locally

Run the commands below from the directory containing this README. Choose the setup that matches where your PostgreSQL server runs.

### App and PostgreSQL in Docker

Install Docker with Compose and OpenSSL, then run:

```bash
./scripts/start.sh
```

The script creates missing database passwords in an ignored `.env` and starts the stack. With an empty model cache, the first searchable PDF upload needs internet access to download the embedding model. Indexing runs on the CPU. The default local answer mode works without a Gemini key.

Once the web service is ready, open [http://localhost:3000](http://localhost:3000) to create an account. The same web origin serves [`/api/health`](http://localhost:3000/api/health). A one-shot migration service applies the schema before the API and worker start. Both connect with their own restricted roles.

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

## Reviewer walkthrough

1. Create an account and upload [the synthetic equipment PDF](examples/equipment.pdf).
2. Wait for **Ready**. Open **Extraction gaps** to see that page 1 has no readable text.
3. Select the PDF and ask “What is the throughput for Powder Mixer?” The answer is **42 kg/h**. Open the citation on page 2.
4. Ask “Which technician approved Dryer A?” The app should decline because the PDF does not contain that information.
5. Choose **Replace PDF** and upload [the revised fixture](examples/equipment-revised.pdf). Once version 2 is ready, ask the throughput question again. The answer is **64 kg/h**.
6. Sign into another account to see its own empty workspace, then return to the original account. Delete the example PDF and confirm its citation and download are gone.

## AI development setup

I included the development context, prompt guidance, and an example of an AI mistake I caught in [AI_SETUP.md](AI_SETUP.md). The [Codex agent profiles](.codex/agents/) cover project setup, PDF ingestion, answer quality, the chat workspace, and release review.

The reusable Codex skills for step-by-step development, document lifecycle, grounded answers, and release checks live in `.agents/skills/` in my local workspace alongside this repository.

## How it works

1. **Upload.** The Next.js workspace sends the PDF to Express over the same origin. Express checks the session and file, then stores the original, a pending version, and its indexing job in PostgreSQL.
2. **Index.** A background worker extracts the PDF text and supported table rows, keeps their page numbers, and creates local BGE embeddings. The app publishes the version after indexing succeeds.
3. **Ask.** Select a ready PDF in the sidebar. The API searches its active version using pgvector, keyword matches, and table evidence. Local mode returns an evidence-backed excerpt or cell. Optional Gemini uses recent saved turns to interpret follow-ups and draft an answer from retrieved excerpts.
4. **Verify and save.** The API checks the citations against the retrieved evidence and confirms the source version is still active. The app saves the turn to the selected PDF's chat and links citations to the original page.

## Design and trade-offs

| User concern | Product choice |
| --- | --- |
| Evidence for a decision | Verify quotes and link to the cited page. The app may decline an answer when extraction or retrieval misses evidence that a person can see in the PDF. |
| Private documents | Use session-scoped queries and PostgreSQL row-level security. Hosted generation is optional and questions can be answered locally. |
| Up-to-date versions | Keep the old version available during indexing. Activating a replacement removes the old version and starts a fresh chat. Each chat stays tied to the PDF version it cites. |
| Long PDFs and tables | Keep table row labels, values, units, and page numbers together. Report extraction gaps. |
| Unfamiliar documents | Gemini supports selected-document overviews, counts, and follow-ups. Larger documents may produce partial results. |
| Permanent removal | Cascade deletion through versions, originals, chunks, saved chat turns, and jobs. Reject late results from deleted jobs. |

I chose PostgreSQL for originals, versions, jobs, and searchable chunks so upload, activation, and deletion can each have a single transaction boundary. This keeps the local stack small. Originals and embeddings grow the database and its backups together.

## What I left out and why

| Deferred | Reason and user impact |
| --- | --- |
| Built-in OCR | OCR adds processing time and can misread figures. I prioritized searchable PDFs whose citations can be checked. Image-only scans need OCR before upload. |
| Other file formats and general table reconstruction | I focused on PDF page citations and verifiable rows. DOCX and spreadsheets are outside this upload flow, and irregular or continued tables can have extraction gaps. |
| Separate object storage and a managed queue | PostgreSQL fits the take-home workload and keeps document state and jobs together. Larger deployments would need a plan for file storage, job throughput, and backup size. |

## Biggest risks

- **Wrong answers that look plausible.** A parser can miss a value, and a model can misread a column or overstate what a quote supports. Extraction warnings, exact quote checks, and page previews help users verify important claims.
- **Private data exposure.** Session-scoped queries and PostgreSQL row-level security protect documents within the app. Hosted Gemini receives question context and PDF excerpts when enabled. Downloaded copies, database backups, and provider retention have their own lifecycles.
- **Slow or unavailable answers.** Large PDFs can take longer to index, and provider quotas or timeouts can interrupt chat. Worker limits bound indexing cost, and local mode can answer supported questions without an external model. A public deployment needs HTTPS and rate limits appropriate to its traffic.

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

## Answer quality evaluation

With the web app, API, and worker running, set `APP_URL` to the web origin and `TEST_DATABASE_ADMIN_URL` to the administrator connection for the same database. The runner uses the public API for signup, upload, replacement, downloads, and chat. It uses the administrator connection to remove its temporary accounts afterward. Every PDF is generated from [synthetic fixtures](eval/cases.mjs).

```bash
npm run --silent eval:chat > /tmp/virallens-local-eval.json
EVAL_MODES=local,gemini EVAL_GEMINI_MODEL=gemini-3.1-flash-lite EVAL_GEMINI_INTERVAL_MS=15000 \
  npm run --silent eval:chat > /tmp/virallens-eval.json
```

The second command requires Gemini to be configured. The interval spaces the start of each Gemini question to reduce pressure on the provider quota. A question can make up to three provider calls. Use `EVAL_GROUP=policies`, `equipment`, or `quotation` for a 10-question run. The full set contains 30 questions per mode, including a 36-page table fixture, a replacement with a changed fact, and evidence from a second account. Each report records its per-question verdict, matched claims, citation checks, HTTP status, and elapsed time.

A correct answer must contain every expected claim, cite the expected page or table row, and match the expected answer status. Citation validity separately checks the quote or table row against the fixture, verifies the document and active version metadata, and checks that the download matches the generated PDF. A false refusal is a `not_found` response to an answerable question. Latency percentiles use successful HTTP responses and exclude document indexing, pacing delays, and failed requests. A failed question request is recorded on the first attempt.

The initial unpaced Gemini run returned HTTP `502` for 24 of 30 questions. The API logs recorded Gemini `429` responses. This is a quota observation for the configured project and model, so use the paced command when comparing answer quality.

### Measured baseline

December 12, 2026, before the chat and retrieval refinements described above. The local Docker stack used BGE embeddings for similarity retrieval. The Gemini run used live `gemini-3.1-flash-lite` with 15 seconds between the start of each question. Reviewing the results identified two equivalent phrasings for “required” and “before.” The recorded responses were rescored with the expanded rubric.

| Measure | Local | Gemini Flash-Lite |
| --- | ---: | ---: |
| Correct cases | 23/30 | 25/30 |
| Correct answerable cases, including the conflict case | 17/23 | 18/23 |
| Expected claims with matching evidence | 19/30 | 24/30 |
| Valid returned citations | 20/20 | 24/24 |
| Correct abstentions | 6/7 | 7/7 |
| False refusals | 5 | 4 |
| Failed HTTP requests | 0 | 1 |
| p50 response time | 11 ms | 4.50 s |
| p95 response time | 19 ms | 8.55 s |

Local mode passed all six exact table lookups. It returned an unrelated quotation passage for the missing cancellation-policy question. Gemini answered the overview, plan count, and cheapest-plan follow-up, but declined both wrapped-row lookups. Neither mode completed the cross-page table comparison. These synthetic fixtures provide a baseline for this setup. PDF layout, wording, model output, and provider availability can change the results.

## Document conversations

Select a ready PDF in the document list to open its conversation. Turns are saved to your account and can be reopened after a refresh or sign-in. Use **Load earlier messages** to page back through long conversations. Deleting a PDF removes its conversation. Activating a replacement starts a fresh conversation and removes the old one with the retired version.

## Accounts and sessions

The API hashes passwords with Argon2id and stores digests of random session tokens. A session expires after seven days. The cookie is HttpOnly and SameSite=Lax, and HTTPS origins also receive the Secure flag. For a deployment, set `APP_ORIGIN` to the public HTTPS origin. For native development on a different port, set `WEB_PORT` in `.env.local-db` to match the frontend port.

Authentication writes require the configured browser origin. Signup and login are rate-limited by the direct connection, so requests through the same local Next.js proxy share a limit. PostgreSQL enforces row-level security for sessions, with the tenant set only for the lifetime of one transaction. The worker has its own database role.

## PDF uploads

The upload endpoint accepts one PDF up to 25 MiB. It checks the file signature, limits upload attempts per account, and stores the document, pending version, original bytes, and ingestion job in one PostgreSQL transaction. Each API process admits up to three uploads or replacements at a time. When those slots are full it returns `503` with a retry delay.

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

The worker uses embedded table tags when available. This preserves text cells, wrapped headings, column groups with explicit spans, and rows whose values are visually offset. For untagged PDFs, it uses text positions to recognize regular numeric tables. It keeps complete rows with their headers and original page number.

Ask for a row and a column, such as “What was SOx in FY 2025–26?” A numeric answer can include the unit recorded in the row or heading and preserves bounds like `<4.2`. Citations show the row and headers and open the original PDF page.

Check **Extraction gaps** for missing text or a detected table layout the worker could not verify. A flagged page can still contain searchable text and verified rows. Tables with ambiguous merged cells, missing continuation headers, or image-only text can still have gaps. Scans need OCR before upload. Upload an existing PDF again to create an index with the updated parser. Run `npm run test:layout` for the synthetic layout checks.

The worker downloads the quantized [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5) weights on the first text-bearing upload. It runs inference locally. Docker persists weights in the `embedding-cache` volume, and native development uses `.cache/embeddings` by default. Set `EMBEDDINGS_CACHE_DIR` to choose a native cache path. Set `EMBEDDINGS_OFFLINE=1` after warming the cache to disable remote model access. Document text stays in the app during indexing.

Each ingestion job has a lease and up to three attempts. The parser runs in a separate process with a 256 MiB V8 old-space limit, a 30-second extraction deadline, and a 180-second embedding deadline. Docker caps the entire worker at 1 GiB. The document list refreshes while jobs are pending.

## Replacing a PDF

Choose **Replace PDF** on an existing document and upload the revised file. The document keeps its name and chat scope. The current PDF stays downloadable and searchable while the new version indexes, including when the replacement fails. Identical copies of the current or pending PDF are rejected, and one replacement can be pending per document.

On success, the worker publishes the new version and removes superseded PDF bytes, chunks, jobs, and chat history in one transaction. The workspace opens a new conversation for the new version.

## Deleting a PDF

Choose **Delete PDF** beside a document and confirm. The API deletes the document, every version, original PDFs, search chunks and embeddings, chat history, and indexing jobs in one transaction. An indexing worker that already read the PDF cannot publish after deletion.

Deletion removes data from the live app database. Files already downloaded, database backups, and excerpts previously sent to a configured external provider follow their own retention policies.

## Verified answers

Once a PDF is **Ready**, select it in the sidebar. Open **Sources** to see the verified excerpts, version, and page. **Open page** previews the page in the workspace. Press Enter to send or Shift+Enter for a new line. Your account's conversation can be reopened for that PDF after a reload or sign-in.

The workspace reads and writes saved turns through `/api/chat/documents/:documentId/:versionId`. The API loads recent verified turns from the same version for follow-up context. The evaluation runner uses `POST /api/chat` to submit its test cases and score the returned answers.

The default mode returns complete sentences directly from verified source chunks. When keyword matching finds no sentence, the API compares the question to individual source sentences using the local embedding model. This can find paraphrases such as “getting my money back” for “request a refund.” If the matches are weak or two different sentences score nearly the same, the API abstains.

An answer includes the document title, version, page, exact quote, and URL for the authorized original. The API returns `not_found` when it cannot verify a passage, and `partial` when it retains only some evidence or finds potentially conflicting values. The API rechecks that the cited versions are still active. A configured provider outage returns `502`.

### Gemini conversation mode

Create a key in [Google AI Studio](https://aistudio.google.com/api-keys) and set `GEMINI_API_KEY` in the project's private `.env` for Docker, `.env.host-db` when using Docker with host PostgreSQL, or `.env.local-db` for native development. The API defaults to `gemini-3.1-flash-lite`. Set `GEMINI_MODEL` to use another Gemini model that supports structured JSON output. Recreate the Docker API with `docker compose up -d --no-deps api` using the same Compose file and environment options as startup, or restart the native API.

Gemini uses recent answers to resolve follow-up references and retrieves fresh evidence for the new question. Retrieval combines local BGE similarity with keyword and table-row matches. Gemini uses short sentences for simple lookups and labeled bullets for checklists. The server handles greetings and thanks locally. A direct lookup for a named table row and unit can return the verified cell without an additional generation request. For overviews, inventory counts, and submission checklists, the API can read the selected PDF's index in page order. Small indexes fit in full. Larger indexes supply a sample of excerpts, so an overview may be partial and a count requires evidence of a complete list. The server checks exact quotes and numeric details, calculates counts from distinct cited names, and uses a separate model request to review each claim.

When enabled, Gemini takes precedence over Ollama. Questions, eligible recent chat context, and selected excerpts are sent to Google. For a small PDF, a summary or count can send all of its indexed text. Originals, account identifiers, and database IDs stay in the app. Select **Answer locally** to use extractive answers for that question without sending its text or evidence to Gemini or Ollama. Leave the provider settings unset for a local-only installation. Google's terms describe different handling for paid and unpaid requests. Use local answers for confidential documents if you are using unpaid Gemini quota. [Gemini API data terms](https://aistudio.google.com/docs/terms#data-use-unpaid)

### Local Ollama evidence selection

To use a local Ollama model to select evidence, set `OLLAMA_MODEL` to an installed model that supports structured output. Native development uses `http://127.0.0.1:11434` by default. In Docker, the default is `http://host.docker.internal:11434`. Set `OLLAMA_URL` if your Ollama server listens on a different reachable address.

Ollama receives the question and selected quotes as data. Its draft has to cite complete, unchanged source sentences.
