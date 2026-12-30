// The words of a question, for matching against the stored translations.
// Used only to find texts: the stored wording itself is never changed.

// Everyday word -> the words the published translations use for it.
const ALSO: Record<string, string> = {
  "গীবত": "পশ্চাতে নিন্দা পরনিন্দা", "পরনিন্দা": "পশ্চাতে নিন্দা",
  "অজু": "ওযু নামাযের জন্যে মুখমন্ডল ও হাত ধৌত কর", "ওজু": "ওযু নামাযের জন্যে মুখমন্ডল ও হাত ধৌত কর",
  "রোজা": "রোযা সিয়াম fasting", "নামাজ": "নামায সালাত", "রমজান": "রমযান", "হজ": "হজ্ব হজ্জ্ব",
  "জান্নাত": "বেহেশত উদ্যান নহর", "জাহান্নাম": "দোযখ আগুন", "কিয়ামত": "কেয়ামত",
  "অপচয়": "অপব্যয়", "গরিব": "মিসকীন অভাবগ্রস্ত দরিদ্র", "রিজিক": "রিযিক জীবিকা",
  "পর্দা": "চাদর ওড়না দৃষ্টি নত রাখা", "আত্মহত্যা": "নিজেদের কাউকে হত্যা করো না",
  "জবরদস্তি": "বাধ্য-বাধকতা", "মা-বাবা": "পিতা-মাতা", "বাবা-মা": "পিতা-মাতা",
  "কোরবানি": "কোরবানী", "কুরবানি": "কোরবানী", "ধৈর্য": "সবর", "ভালোবাসা": "সম্প্রীতি দয়া",
  "চুরি": "চোর হাত কেটে দাও", "দুশ্চিন্তা": "চিন্তিত দুঃখ অন্তর শান্তি", "টেনশন": "চিন্তিত দুঃখ অন্তর শান্তি",
  "মিথ্যা": "মিথ্যাবাদী মিথ্যা কথা", "ন্যায়বিচার": "ন্যায়পরায়ণতা সুবিচার", "ইনসাফ": "সুবিচার",
  "জিহাদ": "জেহাদ", "ফরজ": "ফরয", "জাকাত": "যাকাত", "আখিরাত": "আখেরাত", "কাফির": "কাফের", "মুনাফিক": "মুনাফেক মোনাফেক",
  "এতিম": "এতীম", "শিরক": "শরীক শেরেক", "ইমান": "ঈমান", "রাসুল": "রসূল", "তাওবা": "তওবা", "তাকওয়া": "পরহেযগার ভয়",
  "জিনা": "ব্যভিচার যিনা", "ঘুষ": "উৎকোচ অন্যায়ভাবে সম্পদ ভোগ", "অহংকার": "গর্বভরে দাম্ভিক",
  "দান": "সদকা ব্যয়", "দোয়া": "প্রার্থনা দুআ", "রাগ": "ক্রোধ", "সালাম": "অভিবাদন", "আজাব": "আযাব শাস্তি",
  "wudu": "ablution wash your faces and hands for prayer", "ablution": "wash your faces and hands for prayer",
  "backbiting": "backbite slander", "interest": "usury riba", "riba": "usury", "zakat": "zakah",
  "ramadan": "Ramadhan", "theft": "thief", "hijab": "outer garments headcovers",
};

const FILLER = new Set((
  "কি কী কে কার কাদের কেন কেমন কীভাবে কিভাবে কখন কোথায় কোন কোনগুলো কত কয়টি হবে হয় করা করে করেন করার কর করো করব করবো করতে " +
  "এর ও আর এবং যে যা না নেই থেকে সম্পর্কে বলে বলা বলব জন্য জন্যে প্রতি উপর উপায় নিয়ম আছে দিতে দিলে দাও যাবে হলে দেন দেওয়া দেওয়ার " +
  "খাওয়া পড়ব পর আগে দিন আমি আমার আমাদের তার তাদের রাখা " +
  "the a an and or of to in on for is are was be do does did how what when where who why which with that this it its " +
  "my me i you your we our from by as at not no can should about say says said one someone"
).normalize("NFC").split(" "));

const ENDINGS = "গুলোর গুলো দেরকে দের কে ের েরা রা টি টা য় তে ে র ী".normalize("NFC").split(" ");

function stem(word: string): string {
  if (/^[a-z]/.test(word)) return word.replace(/(?:ies|ing|ed|es|s|y)$/, (end) => word.length - end.length >= 3 ? "" : end);
  const end = ENDINGS.find((e) => word.endsWith(e) && word.length - e.length >= 3);
  return end ? word.slice(0, -end.length) : word;
}

/** The question plus the translations' words for its everyday ones. */
export function expand(query: string): string {
  const q = query.normalize("NFC").toLowerCase();
  const words = q.match(/[\p{L}\p{M}-]+/gu) ?? [];
  // A Bangla word may carry an ending (রোজার); an English one must match whole ("interesting" is not "interest").
  const also = Object.entries(ALSO)
    .filter(([key]) => words.some((w) => /^[a-z]/.test(key) ? w === key : w.startsWith(key.normalize("NFC"))))
    .map(([, words]) => words);
  return also.length ? `${query} (${also.join(", ")})` : query;
}

// The sources write ড় ঢ় য় and ো ৌ sometimes as one character, sometimes as two: look for both.
const spellings = (w: string) => {
  const joined = w.replace(/\u09a1\u09bc/g, "\u09dc").replace(/\u09a2\u09bc/g, "\u09dd").replace(/\u09af\u09bc/g, "\u09df");
  return [w, joined].flatMap((v) => [v, v.replace(/\u09cb/g, "\u09c7\u09be").replace(/\u09cc/g, "\u09c7\u09d7")]);
};

/** Word beginnings to look for in the texts, lower case. */
export function terms(expanded: string): string[] {
  const words = expanded.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length > 1 && !FILLER.has(w)).map(stem).flatMap(spellings))].slice(0, 60);
}

/** Whether every word asked for, or its everyday equivalent, is in one of the texts. */
export function allFound(query: string, texts: string[]): boolean {
  const found = texts.map((t) => t.toLowerCase());
  const words = (query.normalize("NFC").match(/[\p{L}\p{M}]+/gu) ?? []).filter((w) => terms(w).length);
  return words.length > 0 && words.every((word) =>
    terms(expand(word)).some((w) => found.some((t) => new RegExp(`(?<![\\p{L}\\p{M}])${w}`, "u").test(t))));
}
