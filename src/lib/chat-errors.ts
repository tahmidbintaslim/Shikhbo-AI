export interface ErrorStrings {
  apiError: string;
  rateLimited: string;
  notConfigured: string;
  providersUnavailable: string;
}

/**
 * The chat message for a failed /api/teach call. The server sends a stable
 * `code` with every error; the wording shown to students stays in the UI's
 * own language.
 */
/**
 * The turns worth sending back as history: an error shown in place of an
 * answer, and the question it failed on, are left out, so the model never
 * reads its own error text and a re-sent question is not asked twice.
 */
export function withoutFailedTurns<T extends { role: string; failed?: boolean }>(turns: T[]): T[] {
  return turns.filter((turn, i) => !turn.failed && !(turn.role === "user" && turns[i + 1]?.failed));
}

export function errorText(strings: ErrorStrings, status: number, code: unknown): string {
  if (status === 429 || code === "rate_limited") return strings.rateLimited;
  if (code === "not_configured") return strings.notConfigured;
  if (code === "providers_unavailable") return strings.providersUnavailable;
  return strings.apiError;
}
