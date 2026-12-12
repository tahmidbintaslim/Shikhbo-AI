// Which external services this deployment can use, read from env vars.
// Values are trimmed: a key pasted into a host's settings with a trailing
// newline or space otherwise fails every call with a 401.

type Env = Record<string, string | undefined>;

/** The chat provider keys. Any one is enough; on Vercel none is needed (see `gateway`). */
export const CHAT_KEY_NAMES = ["ENGINE_SECRET", "OPENROUTER_API_KEY", "HF_API_KEY", "GROQ_API_KEY", "AI_GATEWAY_API_KEY"] as const;

export interface ServiceConfig {
  /** bangla-ai-engine Worker (Cloudflare Workers AI, free tier): the first chat provider. */
  engine: { url: string; secret: string } | null;
  openrouterKey: string | null;
  /** Hugging Face: the second chat provider. */
  hfKey: string | null;
  groqKey: string | null;
  /**
   * Vercel AI Gateway is usable: a deployment on Vercel signs in with its
   * own short-lived token, so no key is stored; elsewhere AI_GATEWAY_API_KEY
   * is needed. The AI SDK reads either one itself.
   */
  gateway: boolean;
  /** The shikhbo-api Edge Function: textbook search, answer cache, shared rate limit. */
  store: { url: string; secret: string } | null;
  /**
   * Settings that are set but cannot work, as log lines that name the
   * variable. Never the value: a token pasted into a URL variable is common.
   */
  problems: string[];
}

function value(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

/**
 * True for an `https://` URL with no user name or password, the only shape
 * the store endpoint has. Node's fetch error quotes the URL, so a secret
 * pasted into the URL variable would otherwise reach the logs.
 */
export function isRestUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.hostname !== "";
}

/**
 * Options that send one provider's calls through Cloudflare AI Gateway, or
 * nothing. Opt-in: both CF_AIG_BASE (an https URL ending in the gateway id)
 * and CF_AIG_TOKEN must be set. The provider key stays the app's own.
 */
export function cloudflareGateway(
  provider: string,
  env: Env = process.env,
): { baseURL: string; headers: Record<string, string> } | Record<string, never> {
  const base = value(env.CF_AIG_BASE);
  const token = value(env.CF_AIG_TOKEN);
  if (!base || !token || !isRestUrl(base)) return {};
  return {
    baseURL: `${base.replace(/\/+$/, "")}/${provider}`,
    headers: { "cf-aig-authorization": `Bearer ${token}` },
  };
}

export function readServiceConfig(env: Env = process.env): ServiceConfig {
  const storeUrl = value(env.SHIKHBO_STORE_URL);
  const storeSecret = value(env.SHIKHBO_STORE_SECRET);
  const problems: string[] = [];
  let store: ServiceConfig["store"] = null;
  if (storeUrl && storeSecret) {
    if (isRestUrl(storeUrl)) {
      store = { url: storeUrl, secret: storeSecret };
    } else {
      problems.push(
        "textbook retrieval, answer cache and shared rate limit disabled (not an https URL without credentials), check SHIKHBO_STORE_URL",
      );
    }
  } else if (storeUrl || storeSecret) {
    problems.push(
      `textbook retrieval, answer cache and shared rate limit disabled: ${storeUrl ? "SHIKHBO_STORE_SECRET" : "SHIKHBO_STORE_URL"} is not set (both are needed)`,
    );
  }
  const engineUrl = value(env.ENGINE_URL);
  const engineSecret = value(env.ENGINE_SECRET);
  let engine: ServiceConfig["engine"] = null;
  if (engineUrl && engineSecret) {
    if (isRestUrl(engineUrl)) engine = { url: engineUrl.replace(/\/+$/, ""), secret: engineSecret };
    else problems.push("free engine disabled (not an https URL without credentials), check ENGINE_URL");
  } else if (engineUrl || engineSecret) {
    problems.push(`free engine disabled: ${engineUrl ? "ENGINE_SECRET" : "ENGINE_URL"} is not set (both are needed)`);
  }
  return {
    engine,
    openrouterKey: value(env.OPENROUTER_API_KEY),
    hfKey: value(env.HF_API_KEY),
    groqKey: value(env.GROQ_API_KEY),
    gateway: env.VERCEL === "1" || value(env.AI_GATEWAY_API_KEY) !== null,
    store,
    problems,
  };
}

export interface ConfigStatus {
  /** True when at least one chat provider key is set. */
  ok: boolean;
  chatProviders: number;
  /** Textbook lookup, the answer cache and the shared rate limit need the store. */
  textbookRetrieval: boolean;
}

/** What /api/health reports. Never includes a key or URL. */
export function configStatus(config: ServiceConfig): ConfigStatus {
  const chatProviders = [config.engine, config.openrouterKey, config.hfKey, config.groqKey, config.gateway].filter(Boolean).length;
  return {
    ok: chatProviders > 0,
    chatProviders,
    textbookRetrieval: Boolean(config.store),
  };
}

/**
 * Builds a client from config, or returns null and logs which setting to
 * check. A malformed value must not throw while the route module loads:
 * that turns every request into a bare HTTP 500.
 */
export function createOptional<T>(label: string, settings: string, build: () => T): T | null {
  try {
    return build();
  } catch (err) {
    // The error name only: client constructors quote the value they were
    // given, and a token pasted into the wrong variable must not reach logs.
    const reason = err instanceof Error ? err.name : "unknown error";
    console.error(`[config] ${label} disabled (${reason}), check ${settings}`);
    return null;
  }
}
