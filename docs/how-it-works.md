# How it works

## A tutor request (`POST /api/teach`)

1. **Rate limit.** 10 requests per minute per client IP, keyed on a hash of the first `X-Forwarded-For` hop. Vercel sets that header. The counter is shared in Supabase when the store is configured. Without the store, or when the store call fails, the counter is kept in memory.
2. **Configuration check.** With no chat provider configured, the route answers `503 not_configured`.
3. **Validation** (zod, `src/lib/teach.ts`). Only `user` and `assistant` turns are accepted, and the last 10 are kept. `grade` must be 1 to 12 and `language` must be `english` or `bengali`. HTML tags are stripped from questions.
4. **Answer cache.** Standalone questions share an exact-match cache for 5 minutes, keyed on class, medium and a SHA-256 of the question. Requests with chat history skip the cache. It lives in the store, or in server memory without one.
5. **Retrieval** (`src/lib/retrieval.ts`). `shikhbo-api` embeds the question with bge-m3 and returns the 5 best pages for that class and medium, ranked by meaning and by shared words together. If the free embedding quota is used up, it ranks by shared words alone. If retrieval fails or takes more than 5 seconds, the tutor answers without textbook context.
6. **Generation.** Providers are tried in this order: engine, Groq, OpenRouter, Hugging Face, AI Gateway. The first non-empty answer wins, and `<think>` blocks are removed from it. The gateway is billed per token, so it answers at most `GATEWAY_DAILY_LIMIT` questions a day (default 2000). That count is kept in the store, and the gateway is skipped when the store is missing. Default model IDs are in `src/lib/models.ts`.

Error bodies look like `{ "error": "...", "code": "..." }`. The codes are `rate_limited` (429), `not_configured` (503), `too_large` (413), `invalid_input` (400), `providers_unavailable` (503) and `internal_error` (500).

## Coaching centres (Bongo AI)

- **Students** open `/c/<slug>` and enter the join code once. The tutor answers only from the centre's notes. If the notes do not cover a question, it tells the student to ask their teacher.
- **Owners** open `/c/<slug>/dashboard` with the owner code. The dashboard shows the last 7 days of questions, the notes asked about most, and the questions the notes did not answer. Owners add notes as pasted text or a `.txt` file, up to 48,000 characters per title. Saving the same title again replaces the note.
- **Not built yet:** PDF or photo notes, accounts, billing, per-centre caps. The two codes are the only access control.

## Privacy

- The question and up to 10 earlier turns go to whichever chat providers are configured. Each provider's terms apply, and free tiers may log prompts. The question is also embedded by the engine. The open tutor does not store questions.
- Answers are cached for 5 minutes under a key made of class, medium and a hash of the question. Rate-limit keys are hashed IPs, kept for about two minutes.
- The server logs no questions or answers. Error lines replace URLs and token-like strings with placeholders.
- The conversation stays in the browser's `localStorage`.
- Centre tutors do store each question, with its time, the note it was answered from, and a hash of a random id kept in the browser. Questions are deleted after 180 days.
- The app has no analytics or tracking scripts.

## Known limits

- Only Class 1 can be picked today (`INDEXED_GRADES`). Classes 2 to 5 are being loaded.
- The cache key covers only the latest question, so a short follow-up such as "explain more" can get an answer cached from another conversation.
- Answers arrive in one piece, with no streaming and no content moderation.
- There is no sign-in. The rate limit is the only protection for provider credits.
