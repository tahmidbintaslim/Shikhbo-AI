// Peace AI search: Quran ayat and hadith by meaning, Bangla or English.
// Public and read-only. It returns stored texts with their references and
// never writes an answer or a ruling.
//
//   POST { "query": string, "kinds"?: ("quran"|"hadith")[], "limit"?: 1-10 }
//     -> { matches: Match[], notice: string, sources: {quran, hadith} }
//
// Everything is searched in peace.texts (migration 20261230060000): one row per
// ayah or hadith, with Bangla and English in one vector. The Quran wording shown
// comes from Ramadan Planner's public.quran_ayahs.
// Embeddings come from the bangla-ai-engine Cloudflare Worker (bge-m3).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "https://deno.land/x/postgresjs@v3.4.5/mod.js";
import { allFound, expand, terms } from "./terms.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const PER_MINUTE = 20; // per address
const PER_DAY = 5000; // whole site, keeps the free model quota for everyone
const MAX_QUERY = 500;
// Best scores: unrelated questions ("pizza recipe") mostly 0.38-0.49, real ones nearly all 0.53+.
// shortcut: one fixed cut-off for both languages, revisit with more eval questions.
const MIN_SCORE = 0.5;

const COLLECTIONS: Record<string, string> = {
  bukhari: "Sahih al-Bukhari",
  muslim: "Sahih Muslim",
  abudawud: "Sunan Abi Dawud",
  tirmidhi: "Jami at-Tirmidhi",
  nasai: "Sunan an-Nasa'i",
  ibnmajah: "Sunan Ibn Majah",
  malik: "Muwatta Malik",
  nawawi: "An-Nawawi's Forty Hadith",
  qudsi: "Forty Hadith Qudsi",
  dehlawi: "Forty Hadith of Shah Waliullah Dehlawi",
};

const NOTICE =
  "These are stored texts found by meaning, not a ruling. Hadith grades are shown only when the source gives one. For a ruling, ask a scholar.";
// Credit every response carries, so each app showing these texts can name them.
const SOURCES = {
  quran: {
    english: "Saheeh International",
    bengali: "Muhiuddin Khan",
    from: "Tanzil (https://tanzil.net/trans/), for non-commercial use",
  },
  hadith: { from: "hadith-api by Fawaz Ahmed (https://github.com/fawazahmed0/hadith-api), public domain" },
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });

let engine: { url: string; secret: string } | null = null;
async function embed(texts: string[]): Promise<number[][]> {
  if (!engine) [engine] = await sql`select url, secret from shikhbo.engine_config`;
  const res = await fetch(`${engine!.url}/embed`, {
    method: "POST",
    headers: { authorization: `Bearer ${engine!.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ texts }),
  });
  if (!res.ok) throw new Error(`engine ${res.status}`);
  return (await res.json()).vectors;
}
const vec = (v: number[]) => `[${v.join(",")}]`;

// Fixed-window counter in the shared shikhbo.rate_limit table.
async function allowed(key: string, limit: number, seconds: number): Promise<boolean> {
  const [row] = await sql`
    insert into shikhbo.rate_limit (key, window_start, hits)
    values (${key}, to_timestamp(floor(extract(epoch from now()) / ${seconds}) * ${seconds}), 1)
    on conflict (key, window_start) do update set hits = shikhbo.rate_limit.hits + 1
    returning hits`;
  return row.hits <= limit;
}

async function hashed(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

async function details(ids: { id: string; kind: string; similarity: number }[]) {
  const out = [];
  for (const m of ids) {
    const score = Math.round(m.similarity * 1000) / 1000;
    if (m.kind === "quran") {
      const [, s, a] = m.id.split(":").map(Number);
      const [r] = await sql`
        select a.text_arabic, a.text_english, a.text_bengali, s.name_english, s.name_bengali
        from public.quran_ayahs a join public.quran_surahs s on s.surah_no = a.surah_no
        where a.surah_no = ${s} and a.ayah_no = ${a}`;
      if (!r) continue;
      out.push({
        id: m.id, kind: "quran", score,
        reference: `${r.name_english} ${s}:${a}`,
        referenceBengali: `${r.name_bengali ?? r.name_english} ${s}:${a}`,
        url: `https://quran.com/${s}/${a}`,
        arabic: r.text_arabic, english: r.text_english, bengali: r.text_bengali,
        grade: null,
      });
    } else {
      const [r] = await sql`
        select collection, number, book, in_book, english, bengali, arabic, grade from peace.texts where id = ${m.id}`;
      if (!r) continue;
      const name = COLLECTIONS[r.collection] ?? r.collection;
      out.push({
        id: m.id, kind: "hadith", score,
        reference: `${name} ${r.number}` + (r.book && r.in_book ? ` (book ${r.book}, hadith ${r.in_book})` : ""),
        collection: name,
        url: null, // numbering differs between sites, so no deep link is guessed
        arabic: r.arabic, english: r.english, bengali: r.bengali,
        grade: r.grade,
      });
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }

  try {
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (!query || query.length > MAX_QUERY) return json({ error: `query must be 1-${MAX_QUERY} characters` }, 400);
    const kinds = Array.isArray(body.kinds) && body.kinds.length
      ? body.kinds.filter((k) => k === "quran" || k === "hadith") as string[]
      : ["quran", "hadith"];
    if (!kinds.length) return json({ error: "kinds must be quran and/or hadith" }, 400);
    const limit = Number.isInteger(body.limit) ? Math.min(Math.max(body.limit as number, 1), 10) : 5;

    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
    if (!(await allowed(`peace:ip:${await hashed(ip)}`, PER_MINUTE, 60))) return json({ error: "rate_limited" }, 429);
    if (!(await allowed("peace:daily", PER_DAY, 86_400))) return json({ error: "daily_limit" }, 429);

    const asked = expand(query);
    const words = terms(asked);
    let ids;
    try {
      const [q] = await embed([asked]);
      ids = await sql`select id, kind, similarity from peace.search_texts(${vec(q)}::extensions.halfvec, ${words}::text[], ${kinds}::text[], ${limit})`;
      // Judged on the closest text: a right one found by its words can score a little lower.
      // One word alone ("তালাক") also scores lower, so texts holding every word asked for count too.
      if (!ids.some((m: { similarity: number }) => m.similarity >= MIN_SCORE)) {
        const found = await details(ids);
        const texts = found.map((m) => `${m.bengali ?? ""} ${m.english ?? ""}`);
        return json({ matches: allFound(query, texts) ? found : [], notice: NOTICE, sources: SOURCES });
      }
    } catch (err) {
      // The free model quota can run out for the day: fall back to shared-word
      // search so the API keeps answering.
      console.warn("[peace-api] embedding unavailable, word search only:", err instanceof Error ? err.message : err);
      ids = await sql`select id, kind, 0::float as similarity from peace.search_words(${words}::text[], ${kinds}::text[], ${limit})`;
    }
    return json({ matches: await details(ids), notice: NOTICE, sources: SOURCES });
  } catch (error) {
    console.error("[peace-api]", error instanceof Error ? error.message : error);
    return json({ error: "search unavailable" }, 503);
  }
});
