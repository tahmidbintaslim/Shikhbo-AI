// Loads the English and Bengali Quran translations from Tanzil into
// public.quran_ayahs (Ramadan Planner's table) and refreshes Peace AI's
// old search rows (peace.passages). Run it after changing QURAN_SOURCES. Peace AI
// shows the new text at once but searches peace.texts, which must be rebuilt separately.
//
//   POST {} with header x-engine-secret -> { english: n, bengali: n, passages: n }
//
// Tanzil's translations are for non-commercial use with credit
// (https://tanzil.net/trans/); Peace AI and Ramadan Planner are free.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "https://deno.land/x/postgresjs@v3.4.5/mod.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const QURAN_SOURCES = {
  english: "en.sahih", // Saheeh International
  bengali: "bn.bengali", // Muhiuddin Khan
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** "sura|aya|text" lines of a Tanzil txt-2 download; refuses anything but a full Quran. */
async function tanzil(id: string): Promise<{ s: number; a: number; t: string }[]> {
  const res = await fetch(`https://tanzil.net/trans/?transID=${id}&type=txt-2`);
  if (!res.ok) throw new Error(`tanzil ${id} ${res.status}`);
  const rows = (await res.text()).split("\n").flatMap((line) => {
    const m = /^(\d+)\|(\d+)\|(.+)$/.exec(line.trim());
    return m ? [{ s: Number(m[1]), a: Number(m[2]), t: m[3].trim() }] : [];
  });
  if (rows.length !== 6236) throw new Error(`tanzil ${id}: ${rows.length} ayat, expected 6236`);
  return rows;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const [engine] = await sql`select secret from shikhbo.engine_config`;
    if (!same(req.headers.get("x-engine-secret") ?? "", engine.secret)) return json({ error: "not allowed" }, 401);

    const en = await tanzil(QURAN_SOURCES.english);
    const bn = await tanzil(QURAN_SOURCES.bengali);
    const out: Record<string, number> = {};
    for (const [column, rows] of [["text_english", en], ["text_bengali", bn]] as const) {
      let n = 0;
      for (let i = 0; i < rows.length; i += 1000) {
        const part = rows.slice(i, i + 1000);
        const r = await sql`
          update public.quran_ayahs q set ${sql(column)} = v.t
          from (select unnest(${part.map((x) => x.s)}::int[]) s, unnest(${part.map((x) => x.a)}::int[]) a,
                       unnest(${part.map((x) => x.t)}::text[]) t) v
          where q.surah_no = v.s and q.ayah_no = v.a`;
        n += r.count;
      }
      out[column === "text_english" ? "english" : "bengali"] = n;
    }
    // The old search rows: new text, and no embedding.
    const p = await sql`
      update peace.passages p set
        search_text = coalesce(a.text_english, '') || ' (Quran, ' || coalesce(s.name_english, '') || ')',
        search_bn = a.text_bengali, embedding = null
      from public.quran_ayahs a join public.quran_surahs s on s.surah_no = a.surah_no
      where p.kind = 'quran' and p.id = 'q:' || a.surah_no || ':' || a.ayah_no`;
    out.passages = p.count;
    return json(out);
  } catch (error) {
    console.error("[quran-import]", error instanceof Error ? error.message : error);
    return json({ error: error instanceof Error ? error.message : "import failed" }, 503);
  }
});
