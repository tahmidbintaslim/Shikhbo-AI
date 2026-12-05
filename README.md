# Shikhbo AI

A homework tutor for students in Bangladesh that explains answers step by step, using pages from their NCTB textbooks when it can.

[![CI](https://github.com/tahmidbintaslim/Shikhbo-AI/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tahmidbintaslim/Shikhbo-AI/actions/workflows/ci.yml)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey.svg)](LICENSE)
![Status: prototype](https://img.shields.io/badge/status-prototype-orange.svg)

**Status: prototype.** Live at https://shikhbo-ai.vercel.app. Textbook lookup covers four NCTB Class 1 books. Answers come through Vercel AI Gateway, which bills per token; see [Status](#status).

**Direction.** Shikhbo AI is narrowing to homework help for Classes 1 to 5, paid for by parents: a photo of tonight's homework, a hint before the answer, and a weekly view of what the child found hard. None of that is built yet. This repository also holds the engine and the first pilot of Bongo AI, a tutor for coaching centres; see [Coaching-centre pilot](#coaching-centre-pilot-bongo-ai).

![Shikhbo AI home page: a floating navigation bar with the language switch, a Bangla headline, and the working chat box with the class picker inside a laptop frame](docs/images/home.png)

Screenshot from a local production build (`npm run build && npm start`), 1280 x 800. The home page (Shikhbo AI) is a mint-and-white landing page with the working chat in the hero; the coaching-centre pages (Bongo AI) use their own off-white, blue-button look. One light theme; [DESIGN.md](DESIGN.md) describes both.

## Features

- Ask a question in a chat box. Pick the class (1 to 12) and the medium (Bangla or English). The page, chat box included, switches between Bangla (the default) and English.
- Textbook lookup (RAG): the question is matched against OCR'd pages of NCTB textbooks stored in Supabase Postgres with pgvector, filtered by class and medium, and the best pages go to the model as context.
- Five chat providers tried in order: the free `bangla-ai-engine` Worker (Cloudflare Workers AI, Mistral Small 3.1 24B, see `engine/`), Groq, OpenRouter, Hugging Face Inference Providers, then the paid Vercel AI Gateway under a daily cap. One provider being down or out of free quota does not stop answers.
- Answers render as Markdown (headings, numbered and bulleted lists, code) with KaTeX math. The conversation stays in the browser and can be exported as a text file.
- Per-IP rate limit and a 5-minute answer cache, both in Supabase (in memory for local work without it).
- Clear failures: with no provider key the API answers `503` with `code: "not_configured"` and the chat says the tutor is not set up; a store URL that is not a plain `https://` URL turns the store off (and `/api/health` reports it) and logs which variable to fix.
- `GET /api/health` reports whether the deployment has a chat provider and textbook lookup (counts and booleans only).

## Coaching-centre pilot (Bongo AI)

A coaching centre gets its own tutor on the same engine. It answers only from that centre's notes, and the owner sees what students asked.

- **Students** open `/c/<centre>`, enter the centre's join code once, and ask in Bangla or English. If the notes do not answer a question, the tutor says so and tells the student to ask their teacher; it does not answer from general knowledge.
- **The owner** opens `/c/<centre>/dashboard` with the owner code. It shows the last 7 days: students who asked, questions, the notes asked about most, and the questions the notes did not answer. The owner adds notes there by pasting text or choosing a `.txt` file, under a title; saving the same title again replaces it. One title holds up to 48,000 characters.
- **You** create a centre with `bun scripts/centre.ts <slug> "<Centre name>"`, which prints the join code and the owner code once. Only their hashes are stored.

It needs the store (`SHIKHBO_STORE_URL` and `SHIKHBO_STORE_SECRET`) with the `20261111000000_centres.sql` migration applied and the current `shikhbo-api` function deployed, plus a chat provider key. Without the store, centre pages answer 404.

What it does not do yet: PDF or photo upload (notes are text only), accounts (the two codes are the only access control), billing, or a per-centre usage cap. Each student is counted by a random id kept in their browser, so one student on two devices counts twice. The embedding model is English-only, so Bangla notes are matched poorly until it is replaced (see [Limitations](#limitations)).

## How it works

```mermaid
flowchart LR
  B[Browser<br/>Next.js page] -->|POST /api/teach| R[Route handler]
  R --> L{Rate limit<br/>Supabase or memory}
  L --> V[zod validation]
  V --> C{Answer cache<br/>5 min}
  C -->|miss| E[shikhbo-api Edge Function<br/>embeds with bge-m3]
  E --> Q[(Supabase pgvector<br/>NCTB pages)]
  Q --> P[Prompt with<br/>textbook context]
  P --> G[Groq]
  G -.fails.-> O[OpenRouter]
  O -.fails.-> H[Hugging Face]
  H -.fails.-> W[AI Gateway<br/>daily cap]
```

The app is a single Next.js 16 page plus `POST /api/teach` and `GET /api/health`.

1. **Rate limit.** 10 requests per minute per client IP, keyed on the first `X-Forwarded-For` hop. Vercel sets that header itself; behind a proxy that passes a client's own `X-Forwarded-For` through, a client can pick its key and get around the limit. It uses a shared counter in Supabase when the store is configured; otherwise, and whenever the store call fails, an in-memory counter, which only works on a single long-running server.
2. **Configuration check.** If no chat provider key is set, the route stops here with `503 not_configured`.
3. **Validation.** A zod schema accepts `user` and `assistant` turns only, keeps the last 10, requires an integer class from 1 to 12 and a medium of `english` or `bengali`, and caps lengths. HTML tags are stripped from questions.
4. **Answer cache.** Standalone questions can share an exact-match cache for 5 minutes, keyed on class, medium and a SHA-256 hash of the question. Requests with chat history bypass the cache. It uses Supabase when the store is configured, otherwise server memory.
5. **Retrieval.** The question goes to the `shikhbo-api` Supabase Edge Function, which embeds it with `bge-m3` (1024 dimensions, multilingual, from the `bangla-ai-engine` Worker) and returns the 5 best pages for the class and medium, ranking by meaning and by shared words together. If the call fails or takes more than 5 seconds, the tutor answers without textbook context instead of failing.
6. **Generation.** Providers are tried in order: the free engine (`ENGINE_URL` + `ENGINE_SECRET`), Groq, OpenRouter, Hugging Face Inference Providers, Vercel AI Gateway. The gateway is billed per token, so it answers at most `GATEWAY_DAILY_LIMIT` questions a day (default 2000, about US$4 at typical answer lengths), counted in the store; with no store, or when the counter cannot be reached, it is skipped. The first non-empty answer wins. `<think>...</think>` reasoning blocks are removed before the answer is returned. If every provider fails, the route answers `503 providers_unavailable`.

Every error body has the shape `{ "error": "...", "code": "..." }`. The codes are `rate_limited` (429), `not_configured` (503), `too_large` (413), `invalid_input` (400), `providers_unavailable` (503) and `internal_error` (500). The chat shows its own Bangla or English message for `rate_limited`, `not_configured` and `providers_unavailable`, and a generic error message for the rest.

## Tech stack

Next.js 16 (App Router, Turbopack), React 19, TypeScript, HeroUI, Tailwind CSS 4, Framer Motion, Vercel AI SDK with the OpenRouter and Groq providers, `@huggingface/inference`, Supabase (Postgres with pgvector and an Edge Function), zod, react-markdown with KaTeX, tesseract.js and Ghostscript for ingestion, Bun for unit tests and Playwright for smoke tests.

## Getting started

Prerequisites:

- Node.js 22 (`engines` in `package.json`; CI and Vercel use 22) and npm 10
- [Bun](https://bun.sh/) 1.4 or later, for the unit tests
- Optional: [Ghostscript](https://www.ghostscript.com/) to ingest textbooks

```bash
git clone https://github.com/tahmidbintaslim/Shikhbo-AI.git
cd Shikhbo-AI
npm ci
cp .env.example .env.local   # then fill in the keys you have
npm run dev                  # http://localhost:3000
```

With no chat provider key set, the page loads and every question gets the "not set up" message (`503 not_configured`). With a provider key but no store, the tutor answers without textbook context. `curl http://localhost:3000/api/health` shows which of the two you have.

Checks, in the order CI runs them:

```bash
npm run lint
npm run typecheck
npm test                         # unit tests (bun test, files in __tests__/)
npm run build
npx playwright install chromium  # once per machine
npm run test:e2e                 # smoke tests against the production build
```

`npm run test:e2e` starts `next start` on port 3100 itself. It passes with or without provider keys: the tests read `/api/health` and check the behaviour that matches.

`next-env.d.ts` is generated by `next dev`, `next build` and `npm run typecheck` (through `next typegen`), so it is gitignored, as the Next.js docs advise. `AGENTS.md` is the instruction block `next dev` writes for AI coding agents; it is committed so running the dev server leaves the working tree clean.

## Environment variables

Set these in `.env.local` for local work, or in your host's settings. `.env.example` lists them all. Values are trimmed, so a key pasted with a trailing newline still works.

| Name | Needed for | Notes |
| --- | --- | --- |
| `ENGINE_URL`, `ENGINE_SECRET` | Chat, first provider, free | The `bangla-ai-engine` Cloudflare Worker (`engine/README.md`). Set at least one chat provider: the engine, a key below, or the gateway |
| `GROQ_API_KEY` | Chat, second provider | |
| `OPENROUTER_API_KEY` | Chat, third provider | |
| `HF_API_KEY` | Chat, fourth provider | |
| `OPENROUTER_MODEL` | Optional | Default `google/gemma-4-31b-it:free` |
| `HF_CHAT_MODEL` | Optional | Default `google/gemma-4-26B-A4B-it` |
| `GROQ_MODEL` | Optional | Default `openai/gpt-oss-120b` |
| `AI_GATEWAY_API_KEY` | Chat, last resort | Vercel AI Gateway, billed per token. Not needed on Vercel: a deployment there signs in with its own token, so the tutor answers with no chat key set |
| `GATEWAY_MODEL` | Optional | Default `google/gemini-2.5-flash` |
| `GATEWAY_DAILY_LIMIT` | Optional | Paid gateway answers per day, default `2000`. Needs the store |
| `SHIKHBO_STORE_URL` | Textbook retrieval, answer cache, shared rate limit | The `shikhbo-api` Edge Function URL, `https://<project>.supabase.co/functions/v1/shikhbo-api`. Anything but a plain `https://` URL turns the store off |
| `SHIKHBO_STORE_SECRET` | Same | A random secret whose SHA-256 is stored in `shikhbo.app_secret` |
| `NEXT_PUBLIC_APP_URL` | Optional | Base URL for `sitemap.xml` and `robots.txt` |
| `GOOGLE_SITE_VERIFICATION` | Optional | Search Console verification tag |

The default model IDs were checked against each provider's model list on 2026-10-19.

## Textbook ingestion

The textbooks are not stored in this repository. `books/sources.json` lists each file with its NCTB download link, a mirror, and a SHA-256 checksum.

1. Set up the store in a Supabase project: in the SQL editor run `supabase/migrations/20261026000000_shikhbo_schema.sql` and `20261027000000_shikhbo_private_functions.sql`, then deploy `supabase/functions/shikhbo-api` (`supabase/config.toml` keeps JWT verification off; the function checks the secret itself), then run `20261027000001_drop_public_store_functions.sql`. On an existing install keep that order: the drop must come after the new function is live, and store the SHA-256 of a random secret in `shikhbo.app_secret` (the migration's header has the statement).
2. Install Ghostscript so the `gs` command is on your `PATH`. The script uses it to turn PDF pages into images.
3. Put `SHIKHBO_STORE_URL` and `SHIKHBO_STORE_SECRET` in `.env.local`.
4. Download the books and check their hashes:

   ```bash
   npm run books:fetch
   ```

5. Run the ingest script from the repository root:

   ```bash
   bun scripts/ingest.ts
   ```

The script OCRs every page with Tesseract (`ben` for `books/bengali/`, `eng` for `books/english/`), skips near-empty pages, and sends each page with its class, medium and source to the Edge Function, which embeds it with `bge-m3` (and `gte-small` for the old column) and upserts it. The class comes from the file name ("Class 1") and the medium from the folder. tesseract.js downloads its language data on the first run. OCR runs one page at a time, so a full run is slow.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | `next typegen`, then `tsc --noEmit` |
| `npm test` | Unit tests (`bun test`, files in `__tests__/`) |
| `npm run test:e2e` | Playwright smoke tests in `e2e/` (run `npm run build` first) |
| `npm run books:fetch` | Download the NCTB textbooks listed in `books/sources.json` (add `-- --ocr` to also fetch the Tesseract data) |

CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, unit tests, build and the Playwright smoke tests on pushes and pull requests to `main`. Dependabot (`.github/dependabot.yml`) opens grouped npm and GitHub Actions updates weekly.

## Deployment

The project is set up for Vercel. `vercel.json` sets the framework, `npm ci` as the install command and the `sin1` (Singapore) region, the closest one to Bangladesh. `package.json` pins Node.js 22. To deploy your own copy: import the repository in Vercel, add the environment variables above, deploy, then check `https://<your-deployment>/api/health`. It returns `200` with `"ok": true` once a chat provider key is set.

Other hosts that run a Next.js Node server should work too, but only Vercel has been used. A static export does not work, because the tutor is an API route.

## Project layout

```
src/
  app/page.tsx                 Landing page and chat layout
  app/api/teach/route.ts       The tutor API
  app/api/health/route.ts      Configuration status
  app/api/centre/route.ts      Owner dashboard API: stats and notes
  app/c/[slug]/                A coaching centre's tutor and its owner dashboard
  components/ChatProvider.tsx  One chat state shared by the header pickers, subject cards and chat box
  components/ChatInterface.tsx Chat box
  components/CentreChat.tsx    Join-code form and chat for a centre
  components/CentreDashboard.tsx  Owner's view: questions, gaps, notes
  hooks/useChat.ts             Chat state and the request to /api/teach
  lib/config.ts                Which services the env vars enable; safe client setup
  lib/chat-errors.ts           Error code to chat message
  lib/teach.ts                 Request schema, sanitizing, cache key, helpers
  lib/teach-limits.ts          Length and history limits shared by client and server
  lib/centre.ts                Centre request schemas, prompt, note chunking
  lib/store.ts                 Client for the shikhbo-api Edge Function
  lib/retrieval.ts             Textbook search with timeout and fallback
  lib/rate-limit.ts            Shared rate limit with in-memory fallback
  lib/models.ts                Model IDs and their env overrides
  data/landing-content.ts      Landing page copy (Bangla and English)
scripts/
  ingest.ts                    OCR the textbooks and load them into the store
  centre.ts                    Create a coaching centre and print its codes
supabase/
  migrations/                  The shikhbo schema: pages, cache, rate limit, centres
  functions/shikhbo-api/       Edge Function: embeddings, search, cache, rate limit
  fetch-books.mjs              Download the textbooks listed in books/sources.json
books/sources.json             Textbook sources and checksums
__tests__/                     Unit tests (bun)
e2e/                           Smoke tests (Playwright)
docs/images/                   README screenshots
```

## Status

This is a prototype, not a product in use.

**Live demo.** https://shikhbo-ai.vercel.app builds from `main`. No chat provider key is stored there: the tutor answers through Vercel AI Gateway with the deployment's own token, and the store secret is set, so `/api/health` should report `"ok": true` and `"textbookRetrieval": true`. If it does not, check the project's environment variables and AI Gateway credit.

**Roadmap**, in order:

1. Run the coaching-centre pilot with real centres, and add PDF and photo upload for their notes.
2. Use a multilingual embedding model and chunk pages, so Bangla questions find the right page or note.
3. Index the Class 1 to 5 textbooks, once NCTB's terms for reusing them are confirmed.
4. Photo questions, hints before answers and the parent's weekly view.
5. Stream answers, and add content moderation before students use it.

## Limitations

- Only four Class 1 textbooks are indexed (see `books/sources.json`). Classes 2-12 and the Physics, Chemistry and ICT cards show "coming soon" and cannot be picked until their books are ingested (`INDEXED_GRADES` in `src/lib/teach-limits.ts`).
- Bangla retrieval is weak. The embedding model is English-only, and each OCR'd page is embedded as one chunk, so long pages are truncated.
- The cache key covers only the latest question. A short follow-up such as "explain more" can get an answer cached from another conversation within 5 minutes.
- Answers arrive in one piece (no streaming), and nothing checks them. The model can be wrong, and there is no content moderation.
- There is no sign-in. The rate limit is the only protection against someone using up your provider credits. A centre student with the join code is limited per browser, not per address, so clearing the browser's storage resets their limit.
- Free-tier models change and get retired. Model IDs are read from environment variables so you can switch without a code change.
- The "Start learning" and "Syllabus" buttons do nothing yet.

## Privacy

This app is aimed at children, so be clear about where a question goes:

- **Model providers.** The question and the earlier turns of the conversation (up to 10 messages in all) go to the chat providers you configure: OpenRouter (and the model host it routes to), Hugging Face Inference Providers, Groq, and Vercel AI Gateway (and the model host it routes to). The question also goes to the `shikhbo-api` Supabase Edge Function, which embeds it inside Supabase; it is not stored. Each provider's own terms apply, and free tiers may log prompts. Read them before you deploy this for students.
- **Answer cache.** The answer text is stored for 5 minutes in Supabase; expired answers are deleted on the next cache write. Without the store it is kept in server memory, where an expired answer is only removed when the same question comes in again or the server restarts. The key holds the class, the medium and a hash of the question, not the question itself.
- **Rate limit.** A hash of the client IP is the rate-limit key. Supabase keeps each counter for about two minutes. The in-memory fallback keeps it until the server restarts, or until more than 10,000 keys are stored and expired ones are cleared.
- **Logs.** The server does not log questions or answers. Failures log one short line with the provider, the error type and the error message, with URLs and long token-like strings replaced by `<url>` and `<redacted>`. Configuration problems log the variable name, never its value. Your host may keep its own request logs.
- **Browser.** The conversation stays in `localStorage` until the student clears it.
- **Coaching centres.** Unlike the open tutor, a centre's tutor stores each question: its text, the time, the note it was answered from, and a hash of a random id kept in the student's browser. There is no name, address or account. The centre's owner can read the questions the notes did not answer. Questions are deleted after 180 days. A centre's notes are stored until its owner removes them.
- There are no analytics or tracking scripts in the app.

Tell students not to type personal details into the chat.

## Contributing

Issues and pull requests are welcome at https://github.com/tahmidbintaslim/Shikhbo-AI. Before opening a pull request, run the checks under [Getting started](#getting-started); CI runs the same ones. Keep secrets out of commits: `.env.local` is ignored, and `.env.example` holds names only.

## License

The code is licensed under CC BY-NC-SA 4.0; see [LICENSE](LICENSE). The textbooks are published by the National Curriculum and Textbook Board (NCTB), Government of Bangladesh, are not part of this repository, and are not covered by its license.
