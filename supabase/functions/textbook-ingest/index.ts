// Replaces the text of existing textbook pages with a better reading (the
// engine's /ocr) and re-embeds it with bge-m3. Used by the OCR re-ingest run.
//
//   POST { "pages": [{ "id": string, "text": string }] }  (1-20 pages)
//     header x-engine-secret: the bangla-ai-engine secret
//     -> { updated: n, missing: string[] }
//
// Only rows that already exist are changed, so this can never add a book.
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
    if (!Array.isArray(pages) || pages.length < 1 || pages.length > 20 ||
        !pages.every((p) => typeof p?.id === "string" && p.id.length <= 200 &&
          typeof p?.text === "string" && p.text.length > 0 && p.text.length <= 20_000)) {
      return json({ error: "pages must be 1-20 { id, text } with text up to 20,000 characters" }, 400);
    }

    const ids = pages.map((p: { id: string }) => p.id);
    const found = new Set((await sql`select id from shikhbo.textbook_pages where id = any(${ids})`).map((r: { id: string }) => r.id));
    const keep = pages.filter((p: { id: string }) => found.has(p.id));
    if (keep.length) {
      const res = await fetch(`${engine.url}/embed`, {
        method: "POST",
        headers: { authorization: `Bearer ${engine.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ texts: keep.map((p: { text: string }) => p.text.slice(0, 8000)) }),
      });
      if (!res.ok) return json({ error: `engine ${res.status}` }, 503);
      const vectors: number[][] = (await res.json()).vectors;
      await sql`
        update shikhbo.textbook_pages t set text = v.text, embedding_m3 = v.e::extensions.vector
        from (select unnest(${keep.map((p: { id: string }) => p.id)}::text[]) as id,
                     unnest(${keep.map((p: { text: string }) => p.text)}::text[]) as text,
                     unnest(${vectors.map((v) => `[${v.join(",")}]`)}::text[]) as e) v
        where t.id = v.id`;
    }
    return json({ updated: keep.length, missing: ids.filter((id: string) => !found.has(id)) });
  } catch (error) {
    console.error("[textbook-ingest]", error instanceof Error ? error.message : error);
    return json({ error: "ingest failed" }, 503);
  }
});
