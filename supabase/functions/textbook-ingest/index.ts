// Adds or replaces textbook pages (read with a vision model) and embeds them
// with bge-m3. Used by the textbook OCR run for Classes 1-5.
//
//   POST { "pages": [{ "id", "grade": 1-5, "medium": "bengali"|"english", "source", "text" }] }  (1-20 pages)
//     header x-engine-secret: the bangla-ai-engine secret
//     -> { saved: n }
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "https://deno.land/x/postgresjs@v3.4.5/mod.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Constant-time compare, so the secret cannot be guessed byte by byte.
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const [engine] = await sql`select url, secret from shikhbo.engine_config`;
    if (!same(req.headers.get("x-engine-secret") ?? "", engine.secret)) return json({ error: "not allowed" }, 401);

    let body: { pages?: unknown };
    try {
      body = await req.json();
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
    const pages = body.pages;
    const ok = (p: Record<string, unknown>) =>
      typeof p?.id === "string" && p.id.length <= 300 &&
      Number.isInteger(p.grade) && (p.grade as number) >= 1 && (p.grade as number) <= 5 &&
      (p.medium === "bengali" || p.medium === "english") &&
      typeof p.source === "string" && p.source.length <= 300 &&
      typeof p.text === "string" && p.text.length > 0 && p.text.length <= 20_000;
    if (!Array.isArray(pages) || pages.length < 1 || pages.length > 20 || !pages.every(ok)) {
      return json({ error: "pages must be 1-20 { id, grade 1-5, medium, source, text up to 20,000 characters }" }, 400);
    }
    type Page = { id: string; grade: number; medium: string; source: string; text: string };

    const res = await fetch(`${engine.url}/embed`, {
      method: "POST",
      headers: { authorization: `Bearer ${engine.secret}`, "content-type": "application/json" },
      body: JSON.stringify({ texts: pages.map((p: Page) => p.text.slice(0, 8000)) }),
    });
    if (!res.ok) return json({ error: `engine ${res.status}` }, 503);
    const vectors: number[][] = (await res.json()).vectors;
    await sql`
      insert into shikhbo.textbook_pages (id, grade, medium, source, text, embedding_m3)
      select id, grade, medium, source, text, e::extensions.vector
      from unnest(${pages.map((p: Page) => p.id)}::text[], ${pages.map((p: Page) => p.grade)}::int[],
                  ${pages.map((p: Page) => p.medium)}::text[], ${pages.map((p: Page) => p.source)}::text[],
                  ${pages.map((p: Page) => p.text)}::text[], ${vectors.map((v) => `[${v.join(",")}]`)}::text[])
        as v(id, grade, medium, source, text, e)
      on conflict (id) do update set grade = excluded.grade, medium = excluded.medium,
        source = excluded.source, text = excluded.text, embedding_m3 = excluded.embedding_m3`;
    return json({ saved: pages.length });
  } catch (error) {
    console.error("[textbook-ingest]", error instanceof Error ? error.message : error);
    return json({ error: "ingest failed" }, 503);
  }
});
