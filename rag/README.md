# DocRAG

Ask your documents. Get cited answers.

Upload `.docx` files, ask questions in natural language, and get answers with citations that navigate to the exact paragraph, comment, or tracked change in the source document. Powered by [SuperDoc](https://superdoc.dev).

## How it Works

1. **Upload** `.docx` files through the UI. Each browser sees the sample documents and its own uploads, which are deleted after 24 hours
2. **Extract** text, comments, and tracked changes using the [SuperDoc SDK](https://docs.superdoc.dev)
3. **Chunk** each paragraph with its stable node ID, embed with OpenAI
4. **Store** chunks with embeddings in PostgreSQL + pgvector, files in R2
5. **Query** — ask a question, relevant chunks are retrieved via vector similarity search
6. **Answer** — Claude generates a response with `[cite:ID]` references
7. **Navigate** — click a citation to scroll to the source in the SuperDoc viewer

## Page discovery and recovery

The public demo is https://demos.superdoc.dev/docrag/. Its HTML keeps the DocRAG heading, existing introduction, canonical URL, publisher identity and source/docs links available before JavaScript runs. The header remains outside the React mount so these links and the same heading stay usable after the app opens. Keep this server content consistent with the app and the existing `docrag` resource in `demos.json`; preserve the shared analytics and consent adapter.

Run `node --test scripts/docrag-discovery.test.mjs` from the repository root for the static contract. The existing DocRAG browser job also checks built HTML without JavaScript, the React mount and narrow-screen header links. Build, release and live/readback checks remain required before calling a change published.

## Architecture

```
apps/
  api/              Cloudflare Worker — query, documents, file serving
  web/              React frontend — document viewer + chat sidebar
  ingest/   Docker service — automated extraction for VM deployment
packages/
  shared/           SuperDoc extraction, chunking, embedding client
docs/               Sample .docx files
```

**Stack**: Cloudflare Workers, PostgreSQL + pgvector, Cloudflare R2, React, SuperDoc, Claude, OpenAI embeddings

## Quick Start

### Prerequisites

- [Bun](https://bun.sh) v1.1+
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (installed automatically)
- Cloudflare account (free tier works)
- PostgreSQL database with [pgvector](https://github.com/pgvector/pgvector)
- OpenAI API key (for embeddings)
- Anthropic API key (for Claude)

### Setup

```bash
bun install

# Create the database schema (run against your Neon database)
psql $DATABASE_URL -f apps/api/schema.sql

# Create Cloudflare R2 bucket
cd apps/api
npx wrangler r2 bucket create rag-demo-docs

# Add secrets for local dev
cat > .dev.vars << EOF
DATABASE_URL=postgresql://...your-connection-string...
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
INGEST_SERVICE_URL=http://localhost:4000
AUTH_TOKEN=local-development-token
EOF
cd ../..

# The ingest service reads .env. Use the same AUTH_TOKEN as above.
cp .env.example .env
```

`AUTH_TOKEN` is the secret the Worker and the ingest service share. The Worker accepts chunks only from a caller that sends it, and turns uploads off when it is not set.

### Run

```bash
# Terminal 1: API (Cloudflare Worker via wrangler dev)
bun run dev:api

# Terminal 2: Frontend (Vite)
bun run dev:web

# Terminal 3: Ingest service
bun run dev:ingest
```

Open [http://localhost:3000](http://localhost:3000)

### Sample Documents

Documents marked as samples are visible to everyone and cannot be removed from the UI. Add the files in `docs/` through the UI, wait until they are ready, then mark them by ID:

```sql
SELECT id, filename, status, created_at FROM documents ORDER BY created_at DESC;
UPDATE documents SET is_sample = true, visitor_id = NULL WHERE id IN (...);
```

A document sent to `/api/ingest` with `AUTH_TOKEN` is always a sample.

### Upgrade an Existing Database

Before you deploy the Worker:

1. Update the ingest service. Earlier versions download files without `AUTH_TOKEN`, which the Worker now refuses.
2. Run `schema.sql` again. It adds the columns the Worker needs and keeps existing rows.
3. Mark the sample documents as shown above. Documents added before this change have no owner, so the others stay hidden. Nothing deletes them automatically.

### Sample Questions

Try these across the sample documents:

- "What services does Nexus provide under the agreement?" (paragraph citation)
- "What's the monthly fee for the Professional tier?" (table-row citation)
- "What does the reviewer suggest about capping liability?" (comment citation)
- "What changes have been proposed to the termination notice period?" (tracked-change citation)
- "Which customers have confirmed participation in the beta launch?" (paragraph citation)

## Deploy

### Worker + Frontend

```bash
# Deploy API Worker
cd apps/api
wrangler secret put DATABASE_URL
wrangler secret put OPENAI_API_KEY
wrangler secret put ANTHROPIC_API_KEY
wrangler secret put INGEST_SERVICE_URL
wrangler secret put AUTH_TOKEN
wrangler deploy

# Deploy frontend to Cloudflare Pages
cd ../..
bun run deploy:web
```

`apps/api/wrangler.toml` limits each visitor to 10 questions and 10 uploads a minute, and all visitors together to 60 of each. Cloudflare counts these per location, so also set a monthly spending limit on the OpenAI and Anthropic keys.

### Ingest Service (VM)

For automated ingestion, deploy the Docker service to a VM:

```bash
docker build -f apps/ingest/Dockerfile -t docrag-ingest .
docker run -d \
  -e API_URL=https://docrag-api.<account>.workers.dev \
  -e OPENAI_API_KEY=sk-... \
  -e AUTH_TOKEN=your-shared-secret \
  -p 4000:4000 \
  docrag-ingest
```

## License

MIT

---

Built by [SuperDoc](https://superdoc.dev)
