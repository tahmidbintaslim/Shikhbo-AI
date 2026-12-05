import { createHash } from "node:crypto";
import { z } from "zod";
import {
  LANGUAGES,
  MAX_ASSISTANT_CHARS,
  MAX_ASSISTANT_CHARS_HARD,
  MAX_MESSAGES,
  MAX_USER_CHARS,
  recentTurns,
  type Language,
} from "./teach-limits";

export type { Language } from "./teach-limits";

export function sanitizeInput(input: string): string {
  return (
    input
      .trim()
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      // Only tag-shaped markup (`<b>`, `</div>`, `<img src=x>`). A bare `<` or
      // `>` stays, so questions like "is 3 < 5?" keep their meaning.
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g, "")
      .trim()
      .slice(0, MAX_USER_CHARS)
  );
}

// Empty-after-sanitizing turns are allowed here and dropped below, so one
// markup-only message earlier in a chat does not fail every later request.
const UserMessageSchema = z.object({
  role: z.literal("user"),
  content: z.string().max(MAX_USER_CHARS * 4).transform(sanitizeInput),
});

const AssistantMessageSchema = z.object({
  role: z.literal("assistant"),
  content: z
    .string()
    .max(MAX_ASSISTANT_CHARS_HARD)
    .transform((s) => s.slice(0, MAX_ASSISTANT_CHARS)),
});

// Only "user" and "assistant" turns are accepted: a client-supplied "system"
// turn would let anyone rewrite the tutor's instructions.
export const MessageSchema = z.discriminatedUnion("role", [
  UserMessageSchema,
  AssistantMessageSchema,
]);

// The UI sends grade as a string ("1"); accept a plain integer too.
const GradeSchema = z
  .union([z.number(), z.string().regex(/^\d{1,2}$/).transform(Number)])
  .pipe(z.number().int().min(1).max(12));

type Turns = { messages: Array<z.output<typeof MessageSchema>> };

export function endsWithQuestion(body: Turns): boolean {
  const last = body.messages[body.messages.length - 1];
  return last?.role === "user" && last.content.length > 0;
}
export const LAST_MUST_BE_QUESTION = {
  message: "The last message must be a non-empty question from the user",
  path: ["messages"],
};
export function trimHistory<T extends Turns>(body: T): T {
  return { ...body, messages: recentTurns(body.messages.filter((m) => m.content.length > 0)) };
}

export const TeachRequestSchema = z
  .object({
    messages: z.array(MessageSchema).min(1).max(MAX_MESSAGES),
    grade: GradeSchema,
    language: z.enum(LANGUAGES),
  })
  .refine(endsWithQuestion, LAST_MUST_BE_QUESTION)
  .transform(trimHistory);

export type TeachRequest = z.output<typeof TeachRequestSchema>;
export type ChatTurn = TeachRequest["messages"][number];

export function parseTeachRequest(body: unknown) {
  return TeachRequestSchema.safeParse(body);
}

/** Cache key over class, medium and the normalized question (hashed). */
/**
 * Bump when buildSystemPrompt changes in a way that changes answers, so the
 * cache stops serving answers written under the old instructions.
 */
export const PROMPT_VERSION = 4;

export function getCacheKey(input: string, grade: number | string, language: Language): string {
  const normalized = input.toLowerCase().trim().replace(/\s+/g, " ");
  const digest = createHash("sha256").update(normalized).digest("hex");
  return `v${PROMPT_VERSION}:${grade}:${language}:${digest}`;
}

/**
 * Only a standalone question is independent of another student's chat.
 * Use a separate namespace so older entries written from histories cannot
 * be read even when the new request is a single turn.
 */
export function getSingleTurnCacheKey(
  messages: readonly ChatTurn[],
  grade: number | string,
  language: Language,
): string | null {
  const [message] = messages;
  if (messages.length !== 1 || message?.role !== "user" || !message.content.trim()) {
    return null;
  }
  return `single-turn:${getCacheKey(message.content, grade, language)}`;
}

/** Rate-limit key: the client IP, hashed so raw addresses are not stored. */
export function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

/**
 * The first X-Forwarded-For hop is the client as seen by the edge (Vercel
 * overwrites this header); anything after it was appended by proxies.
 */
export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  if (first) return first;
  const real = headers.get("x-real-ip")?.trim();
  return real || "unknown";
}

/** Remove reasoning blocks some models emit before the answer. */
export function stripThinkBlocks(text: string): string {
  let out = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  // A reply cut off mid-thought leaves an unclosed tag: drop the rest.
  const open = out.search(/<think>/i);
  if (open !== -1) out = out.slice(0, open);
  // Some models omit the opening tag and emit only the closing one.
  const close = out.toLowerCase().lastIndexOf("</think>");
  if (close !== -1) out = out.slice(close + "</think>".length);
  return out.trim();
}

/**
 * Remove emoji: pictographs with their variation selectors, skin tones and
 * ZWJ-joined parts (family and profession sequences), flags (pairs of
 * regional indicators), and the combining keycap that turns 3 into a boxed
 * digit. The prompt forbids emoji, but models still add them to young
 * students' answers. A ZWJ is only removed when it joins pictographs:
 * Bangla conjuncts use U+200D and U+200C, and digits are not pictographs.
 */
export function stripEmoji(text: string): string {
  return text
    .replace(
      /(?:\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*|[\u{1F1E6}-\u{1F1FF}]+)[ \t]?/gu,
      "",
    )
    .replace(/[\uFE0F\u20E3]/g, "");
}

/**
 * Hides values that may be secrets: any `scheme://...` URL (Node's fetch
 * errors quote the request URL, credentials included) and any run of 24 or
 * more token characters (API keys, base64 tokens). Model IDs survive, since
 * their `-`, `.` and `:` break the run.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "<url>")
    .replace(/[A-Za-z0-9+/_=]{24,}/g, "<redacted>");
}

/**
 * One short line for logs. Provider errors can carry the full request body
 * (the student's question), so never log the error object itself.
 */
export function errorSummary(err: unknown): string {
  if (err instanceof Error) {
    const status = (err as { statusCode?: unknown }).statusCode;
    const code = typeof status === "number" ? ` (${status})` : "";
    // The name is a class name (some are over 24 characters), so only the
    // message is redacted, and before truncating, so a cut-off token cannot
    // slip under the length threshold.
    return `${err.name}${code}: ${redactSecrets(err.message)}`.replace(/\s+/g, " ").slice(0, 160);
  }
  return "unknown error";
}

/**
 * The tutor's instructions for one question. The answer's language follows
 * the student's medium, and the depth follows the grade: a Class 1 student
 * gets a few short sentences, not a formal derivation.
 */
export function buildSystemPrompt(grade: number, language: Language, contextText: string): string {
  const answerLanguage = language === "bengali" ? "Bengali (বাংলা)" : "English";
  const young = grade <= 5;
  const context = contextText.trim() || "(none found)";

  return `You are Shikhbo AI, a patient tutor for a Class ${grade} student in Bangladesh who studies in the ${language} medium of the NCTB curriculum.

How to answer:
- Write in ${answerLanguage}, the language of the student's textbook, unless the student asks for another language.${language === "bengali"
    ? "\n- Write natural, simple Bangla as a Bangladeshi teacher speaks to a child. Always address the student as তুমি (never আপনি) and keep every verb in that form. Use Bangla digits (১, ২, ৩)."
    : ""}
- ${young
    ? "The student is young. Use short sentences and everyday words. Use small numbers and familiar things (fruit, pencils, family) as examples. Keep the whole answer under about 120 words. Do not use LaTeX or formal notation."
    : "Match the depth of a Class " + grade + " textbook. Use LaTeX for formulas (for example $F = ma$) when it helps."}
- Sound like a calm, patient teacher: plain words, short sentences, no cheering or exclamation marks. Never use emoji, emoticons or decorative symbols.
- If the student only greets you or chats (for example "hi", "hello", "সালাম", "কেমন আছো"), reply warmly in one or two short sentences and ask what they want to learn from their Bangla, English or Math book. Do not teach a lesson, cite a page or give a practice task for a greeting.
- Teach, do not only tell: show the steps the student should follow, then give the answer clearly at the end.
- For a math question, solve it step by step and check the result.
- For a real question, end with one short practice task the student can try.

Textbook passages:
- The passages below were found in the student's textbook by a search, so some may be unrelated. Use and cite a passage (for example "page 12") only when it really answers the question.
- Never quote or cite a page that is not in the passages.
- If there are no passages, or none of them fit the question, answer from general knowledge and say in one short line that this part is not from their textbook.

TEXTBOOK PASSAGES:
${context}
`;
}
