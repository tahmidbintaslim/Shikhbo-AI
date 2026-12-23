# Handover

Status as of 17 December 2026, covering Shikhbo AI, Bongo AI, Peace AI and Ramadan Planner. Code is on `main` in each repository. The design system is described at the bottom.

## Products

| Product | Live | Repository | Stack |
| --- | --- | --- | --- |
| Shikhbo AI: Class 1–5 tutor | shikhbo-ai.vercel.app | tahmidbintaslim/Shikhbo-AI | Next.js, Supabase (`shikhbo` schema), Gemini/free models |
| Bongo AI: coaching-centre pilot | `/c/[slug]` on Shikhbo; bongo-ai.vercel.app | Shikhbo-AI (live code), tahmidbintaslim/Bongo-AI (scaffold) | Same app as Shikhbo |
| Peace AI: Quran and hadith search | peace-ai.vercel.app | tahmidbintaslim/Peace-AI | Flutter (web, Android, iOS), Tanzil texts |
| Ramadan Planner | ramadan-planner.vercel.app | tahmidbintaslim/ramadan-planner | Vite + React, Supabase, Capacitor, Tauri |

Each repository's README, `PRODUCT.md` and `DESIGN.md` (where present) describe that product in full.

## Shikhbo textbook index

- **Indexed:** all Class 1–3 books, Class 4 Bangla, English and Math in both versions, and Class 4 Science (Bangla version) pages 1–83. That is 38 books, listed in `scripts/books-ocr/done.json`.
- **Left:** 30 books.
  - Class 4 Science (Bangla version) from page 84.
  - Class 4 Science (English version).
  - Class 4 Global Studies and the five religion books, in both versions.
  - All 18 Class 5 books.
- **How to finish:**

  ```bash
  cd Shikhbo-AI
  GEMINI_API_KEY=... ENGINE_SECRET=... python3 -I scripts/books-ocr/books-ocr.py books/primary-2026.json scripts/books-ocr
  ```

  - `ENGINE_SECRET` is `shikhbo.engine_config.secret`.
  - The script resumes from `state.json` and stops at "DAILY LIMIT reached" when the free Gemini quota runs out. Run it again the next day.
  - Expect 2–3 days at the free quota. It prints "ALL BOOKS DONE" at the end.
- **Then:**
  - Set `INDEXED_GRADES` in `src/lib/teach-limits.ts` to the grades that are fully indexed. It is `[1]` today, although Classes 1–3 are complete.
  - Run `bun test` and open a PR.
- **Ingest API:** the `textbook-ingest` Edge Function takes `POST {pages:[{id, grade, medium, source, text}]}`, with 1–20 pages per call and the `x-engine-secret` header.

## Open pull requests that need a decision

- **Dependency bumps:**
  - Shikhbo #36, #37, #42 and #47.
  - Bongo #53, #58 and #60.
  - Peace #24 and #25.
  - Ramadan #75, #76 and #108.
  - Major-version bumps need their CI checked before merging: TypeScript 7, framer-motion 14, mongodb 7 and i18next 26.
- **Docs and repo health:** Shikhbo #22 and Bongo #40 are older duplicates of work already on `main`. Close them.
- **Drafts:**
  - Shikhbo #6 (Vercel Analytics).
  - Peace #5 (GitHub Pages).
  - Ramadan #95, #104, #109, #110, #111 and #112.
  - Ramadan #97 reverts the release-readiness rollout.
- **Bongo #55** separates the dependency upgrades from the React Native migration.

## Other loose ends

- Shikhbo has 7 Dependabot alerts.
- A junk row `id='x'` sits in `shikhbo.textbook_pages`. Delete it.
- The Bongo-AI repository holds microservice scaffolds that are not deployed. The live Bongo pages are in Shikhbo. Archive the scaffolds or keep them as a roadmap.
- No custom domains are set except the planned `ramadan.tahmid.space`, which is Ramadan #111.

## Design system

The Figma file holds the tokens and core components of the two design systems:

1. **Shikhbo and Bongo:** one stylesheet with two looks. The source of truth is `Shikhbo-AI/src/app/globals.css`.
2. **Ramadan Planner and Peace AI:** shared v4 tokens with Light and Night modes. The source of truth is `ramadan-planner/src/styles/globals.css` and `Peace-AI/lib/theme.dart`.

Figma file: https://www.figma.com/design/caUMWSzUhFC7ichVC71qab

- **Variables:**
  - `Shikhbo · Bongo`: modes Shikhbo and Bongo, 17 colors.
  - `Ramadan · Peace`: modes Light and Night, 13 colors.
  - `Radius`: 9 values.
  - Each variable has its CSS name as code syntax.
- **Text styles:** 11 styles in DM Sans, Instrument Sans, Hind Siliguri, Anek Bangla and Amiri.
- **Foundations page:** swatches for every mode, bound to the variables, plus a type specimen.
- **Components page:**
  - Button: Primary, Secondary and Soft, each with Default and Disabled states, and a Label property.
  - Chip: five tones.
  - Card.
  - A preview in Bongo mode.
- **Not built yet:**
  - Ramadan/Peace components.
  - Full screens.
  - Code Connect mappings.
- The CSS and Dart files above stay the source of truth. Update Figma when they change.
