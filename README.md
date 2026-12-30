# Shikhbo AI

A homework tutor for Bangladeshi children, in Bangla and English medium, planned for Classes 1 to 5. Today it covers Class 1: it explains answers step by step from the child's own NCTB textbook, and the class picker offers Class 1 only.

[![CI](https://github.com/tahmidbintaslim/Shikhbo-AI/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tahmidbintaslim/Shikhbo-AI/actions/workflows/ci.yml)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey.svg)](LICENSE)

**Status: prototype.** Live at https://shikhbo-ai.vercel.app. Parents often cannot help with every homework question in the evening, and exam-prep apps are built for older students. Shikhbo answers from the book the child actually uses, and says so when the book does not cover the question.

The same app hosts the **Bongo AI** coaching-centre pilot at `/c/<slug>`: a centre's own tutor that answers only from the centre's notes, with an owner dashboard at `/c/<slug>/dashboard`.

![Shikhbo AI home page with the chat box and class picker](docs/images/home.png)

## Architecture

- **App** (`src/`): Next.js 16, React 19, Tailwind CSS 4. The page posts to `POST /api/teach` (`src/app/api/teach/route.ts`); `GET /api/health` reports what is configured. Chat providers are tried in order: the free engine, Groq, OpenRouter, Hugging Face, then Vercel AI Gateway (paid, under a daily cap). Which ones are on is decided by env vars in `src/lib/config.ts`.
- **Engine** (`engine/worker.js`): the `bangla-ai-engine` Cloudflare Worker on the Workers AI free tier. `/embed` (bge-m3), `/chat` (Mistral Small 3.1 24B), `/ocr` (Llama 4 Scout). See [engine/README.md](engine/README.md).
- **Supabase** (`supabase/`): Postgres with pgvector, schema in `supabase/migrations/`, and three Edge Functions:
  - `shikhbo-api`: the app's only way into storage. Textbook search, answer cache, rate limit, coaching centres, pilot requests.
  - `peace-api`: Peace AI's public Quran and hadith search.
    Its texts are on Neon (`neon/peace.sql`), with a fallback copy in Supabase.
  - `textbook-ingest`: loads OCR'd textbook pages and embeds them.

  Search ranks pages by meaning (bge-m3) and by shared words together. When the engine's free embedding quota runs out, it keeps going on shared words alone.
- **Data** (`books/`): `sources.json` lists the four Class 1 PDFs that `scripts/ingest.ts` reads. `primary-2026.json` lists all 66 NCTB 2026 books for Classes 1 to 5. The PDFs themselves are not committed.

The request flow, error codes, privacy and known limits are in [docs/how-it-works.md](docs/how-it-works.md). The visual design is in [DESIGN.md](DESIGN.md), and the product brief is in [PRODUCT.md](PRODUCT.md).

## Run locally

You need Node.js 22 and [Bun](https://bun.sh/) 1.4 or later (Bun runs the unit tests and scripts).

```bash
git clone https://github.com/tahmidbintaslim/Shikhbo-AI.git
cd Shikhbo-AI
npm ci
cp .env.example .env.local   # fill in what you have
npm run dev                  # http://localhost:3000
curl http://localhost:3000/api/health
```

With no chat provider set, the page loads and `/api/teach` answers `503 not_configured`. With a provider but no store, the tutor answers without textbook context.

Env vars (see `.env.example` for a one-line description of each):

- Chat, at least one: `ENGINE_URL` + `ENGINE_SECRET`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `HF_API_KEY`, `AI_GATEWAY_API_KEY` (not needed on Vercel).
- Store: `SHIKHBO_STORE_URL`, `SHIKHBO_STORE_SECRET`.
- Optional: `GROQ_MODEL`, `OPENROUTER_MODEL`, `HF_CHAT_MODEL`, `GATEWAY_MODEL`, `GATEWAY_DAILY_LIMIT`, `CF_AIG_BASE` + `CF_AIG_TOKEN` (route Groq and OpenRouter through Cloudflare AI Gateway), `NEXT_PUBLIC_APP_URL`, `GOOGLE_SITE_VERIFICATION`, `PEACE_API_URL` (eval only).

Checks, as CI runs them (`.github/workflows/ci.yml`):

```bash
npm run lint
npm run typecheck                # next typegen, then tsc --noEmit
npm test                         # bun test, files in __tests__/
npm run build
npx playwright install chromium  # once per machine
npm run test:e2e                 # smoke tests in e2e/ against the build
```

To create a coaching centre, run `bun scripts/centre.ts <slug> "<Centre name>"`. It needs the store and prints the join code and owner code once.

## How textbooks get in

1. **Sources.** `books/sources.json` (Class 1, with SHA-256 checksums) and `books/primary-2026.json` (Classes 1 to 5) link each book to NCTB's download and a mirror. `npm run books:fetch` downloads and checks the files in `sources.json`.
2. **OCR.** The NCTB PDFs have no text layer. Pages are now read with a vision model through the engine's `/ocr`, and the text is posted to the `textbook-ingest` function (up to 20 pages per call, authenticated with the engine secret). That function embeds each page with bge-m3 and adds the page, or replaces the stored text if the page is already there. The script that drives this run is not in this repository. The older path still works: `bun scripts/ingest.ts` OCRs the `sources.json` PDFs with Ghostscript and Tesseract and loads them through `shikhbo-api`'s `upsert_page`. It is slower, and Tesseract reads Bangla less accurately.
3. **Picker.** Class 1 is complete. Class 2 is partly loaded. The class picker offers only `INDEXED_GRADES` in `src/lib/teach-limits.ts`, currently `[1]`.

## Search eval

`bun scripts/eval-search.ts` scores textbook and Peace search against `scripts/eval/questions.json`. The textbook part checks whether the expected book is in the top 3, and needs `SHIKHBO_STORE_URL` and `SHIKHBO_STORE_SECRET`. The Peace part checks whether the expected reference is in the top 5, and needs no settings.

## Deployment

- **App:** the Vercel project `shikhbo-ai` builds from `main` (`vercel.json`: `npm ci`, region `sin1`). On Vercel, the AI Gateway signs in with the deployment's own token.
- **Supabase:** deployed separately from the app. Apply `supabase/migrations/` in filename order, then deploy each function with `supabase functions deploy <name>`. `supabase/config.toml` keeps JWT verification off for all three functions, because each one checks its own secret.
- **Engine:** deployed to Cloudflare by hand. See [engine/README.md](engine/README.md).

## Licence

The code is licensed under CC BY-NC-SA 4.0. See [LICENSE](LICENSE).

The textbooks are published by the National Curriculum and Textbook Board (NCTB), Government of Bangladesh. This repository's licence does not cover them, and they are not committed here.
