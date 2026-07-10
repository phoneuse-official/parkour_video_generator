export const OPERATOR_SESSION_COOKIE = "parkourforge_operator";
export const OPERATOR_EMAIL_HEADER = "X-ParkourForge-Operator-Email";
export const OPERATOR_NAME_HEADER = "X-ParkourForge-Operator-Name";
export const OPEN_ACCESS_OPERATOR_EMAIL = "open-access@parkourforge.local";
export const OPEN_ACCESS_OPERATOR_NAME = "Open Access";

const SESSION_TTL_SECONDS = 12 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_LIMIT_MAX_FAILURES = 5;
const LOGIN_RATE_LIMIT_MAX_KEYS = 4096;

type LoginRateLimitBucket = {
  failures: number[];
};

const loginRateLimitBuckets = new Map<string, LoginRateLimitBucket>();

export type OperatorSession = {
  email: string;
  name: string;
  issuedAt: number;
  expiresAt: number;
};

export type OperatorAuthConfig = {
  configured: boolean;
  email: string;
  name: string;
  reason?: string;
};

export type OperatorLoginRateLimitDecision = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

type RequestBoundaryInput = {
  method: string;
  url: string;
  headers: Pick<Headers, "get">;
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

/** Explicit, reversible operator choice. Only the exact value `1` disables
 * interactive sign-in; other authorization boundaries remain enforced. */
export function isOperatorAuthDisabled(): boolean {
  return env("OPERATOR_AUTH_DISABLED") === "1";
}

export function openAccessOperatorIdentity(): Pick<OperatorSession, "email" | "name"> {
  return {
    email: OPEN_ACCESS_OPERATOR_EMAIL,
    name: OPEN_ACCESS_OPERATOR_NAME,
  };
}

function normalizedClientAddress(headers: Pick<Headers, "get">): string {
  const raw =
    headers.get("x-vercel-forwarded-for") ||
    headers.get("x-real-ip") ||
    headers.get("x-forwarded-for")?.split(",").at(-1) ||
    "unknown";
  const normalized = raw.trim().toLowerCase();
  return /^[a-f0-9:.]{2,64}$/.test(normalized) ? normalized : "unknown";
}

export function operatorLoginRateLimitKeys(
  headers: Pick<Headers, "get">,
  email: string,
): string[] {
  const keys = [`ip:${normalizedClientAddress(headers)}`];
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail && normalizedEmail === env("OPERATOR_EMAIL").toLowerCase()) {
    keys.push(`operator:${normalizedEmail}`);
  }
  return keys;
}

function pruneLoginRateLimitBuckets(now: number) {
  for (const [key, bucket] of loginRateLimitBuckets) {
    bucket.failures = bucket.failures.filter((at) => now - at < LOGIN_RATE_LIMIT_WINDOW_MS);
    if (bucket.failures.length === 0) loginRateLimitBuckets.delete(key);
  }
  while (loginRateLimitBuckets.size >= LOGIN_RATE_LIMIT_MAX_KEYS) {
    const oldest = loginRateLimitBuckets.keys().next().value as string | undefined;
    if (!oldest) break;
    loginRateLimitBuckets.delete(oldest);
  }
}

export function operatorLoginRateLimitDecision(
  keys: string[],
  now = Date.now(),
): OperatorLoginRateLimitDecision {
  pruneLoginRateLimitBuckets(now);
  let highestCount = 0;
  let retryAfterSeconds = 0;
  for (const key of keys) {
    const failures = loginRateLimitBuckets.get(key)?.failures ?? [];
    highestCount = Math.max(highestCount, failures.length);
    if (failures.length >= LOGIN_RATE_LIMIT_MAX_FAILURES) {
      retryAfterSeconds = Math.max(
        retryAfterSeconds,
        Math.max(1, Math.ceil((failures[0]! + LOGIN_RATE_LIMIT_WINDOW_MS - now) / 1000)),
      );
    }
  }
  return {
    allowed: retryAfterSeconds === 0,
    limit: LOGIN_RATE_LIMIT_MAX_FAILURES,
    remaining: Math.max(0, LOGIN_RATE_LIMIT_MAX_FAILURES - highestCount),
    retryAfterSeconds,
  };
}

export function recordOperatorLoginFailure(
  keys: string[],
  now = Date.now(),
): OperatorLoginRateLimitDecision {
  pruneLoginRateLimitBuckets(now);
  for (const key of keys) {
    const bucket = loginRateLimitBuckets.get(key) ?? { failures: [] };
    bucket.failures.push(now);
    loginRateLimitBuckets.delete(key);
    loginRateLimitBuckets.set(key, bucket);
  }
  return operatorLoginRateLimitDecision(keys, now);
}

export function clearOperatorLoginFailures(keys: string[]) {
  for (const key of keys) loginRateLimitBuckets.delete(key);
}

export function resetOperatorLoginRateLimitForTests() {
  loginRateLimitBuckets.clear();
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

async function hmac(value: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8(secret) as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(value) as unknown as BufferSource));
}

export function operatorAuthConfig(): OperatorAuthConfig {
  const secret = env("OPERATOR_AUTH_SECRET");
  const email = env("OPERATOR_EMAIL").toLowerCase();
  const password = env("OPERATOR_PASSWORD");
  const passwordHash = env("OPERATOR_PASSWORD_HASH");
  const name = env("OPERATOR_NAME") || "Operator";
  if (secret.length < MIN_SECRET_LENGTH) {
    return { configured: false, email, name, reason: `OPERATOR_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters.` };
  }
  if (!email || !email.includes("@")) {
    return { configured: false, email, name, reason: "OPERATOR_EMAIL is missing or invalid." };
  }
  if (!password && !passwordHash) {
    return { configured: false, email, name, reason: "OPERATOR_PASSWORD_HASH is missing." };
  }
  return { configured: true, email, name };
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
}

export function isLocalAuthBypassAllowed(hostname: string): boolean {
  if (isProductionRuntime() || process.env.OPERATOR_AUTH_BYPASS_LOCAL !== "1") return false;
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.");
}

function normalizedOrigin(value: string): string | null {
  const candidate = value.trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function allowedOperatorOrigins(): Set<string> {
  const configured = [
    ...env("OPERATOR_ALLOWED_ORIGINS").split(","),
    env("NEXT_PUBLIC_APP_ORIGIN"),
    env("PUBLIC_GENERATED_ORIGIN"),
    env("NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE"),
    env("VERCEL_PROJECT_PRODUCTION_URL"),
    env("VERCEL_URL"),
  ];
  return new Set(configured.map(normalizedOrigin).filter((origin): origin is string => Boolean(origin)));
}

/**
 * CSRF boundary for browser writes. Production authorization never derives
 * trust from Host/request.nextUrl: modern browsers supply the unforgeable
 * Sec-Fetch-Site signal, while older clients must match an explicitly
 * configured canonical origin. Non-browser internal clients omit both.
 */
export function isSameOriginWriteAllowed(input: RequestBoundaryInput): boolean {
  if (!MUTATING_METHODS.has(input.method.toUpperCase())) return true;

  const fetchSite = (input.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (fetchSite === "cross-site") return false;
  if (fetchSite === "same-origin") return true;

  const origin = normalizedOrigin(input.headers.get("origin") ?? "");
  if (!origin) {
    // curl/systemd/CLI requests do not carry browser Origin or Fetch Metadata;
    // authentication for those requests is the shared internal token.
    return fetchSite !== "same-site";
  }
  if (allowedOperatorOrigins().has(origin)) return true;

  if (!isProductionRuntime()) {
    try {
      const requestUrl = new URL(input.url);
      if (origin === requestUrl.origin && isLocalAuthBypassAllowed(requestUrl.hostname)) return true;
      const host = input.headers.get("host") ?? "";
      if (host && origin === `${requestUrl.protocol}//${host}` && isLocalAuthBypassAllowed(host)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function createOperatorSession(config = operatorAuthConfig()): Promise<string> {
  if (!config.configured) throw new Error(config.reason || "Operator authentication is not configured.");
  const now = Math.floor(Date.now() / 1000);
  const payload: OperatorSession = {
    email: config.email,
    name: config.name,
    issuedAt: now,
    expiresAt: now + SESSION_TTL_SECONDS,
  };
  const encoded = bytesToBase64Url(utf8(JSON.stringify(payload)));
  const signature = bytesToBase64Url(await hmac(encoded, env("OPERATOR_AUTH_SECRET")));
  return `${encoded}.${signature}`;
}

export async function verifyOperatorSession(value: string | null | undefined): Promise<OperatorSession | null> {
  if (!value) return null;
  const [encoded, signature, extra] = value.split(".");
  if (!encoded || !signature || extra) return null;
  const secret = env("OPERATOR_AUTH_SECRET");
  if (secret.length < MIN_SECRET_LENGTH) return null;
  try {
    const expected = await hmac(encoded, secret);
    if (!timingSafeEqual(expected, base64UrlToBytes(signature))) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded))) as Partial<OperatorSession>;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof payload.email !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.issuedAt !== "number" ||
      typeof payload.expiresAt !== "number" ||
      payload.expiresAt <= now ||
      payload.issuedAt > now + 60 ||
      payload.email.toLowerCase() !== env("OPERATOR_EMAIL").toLowerCase()
    ) {
      return null;
    }
    return payload as OperatorSession;
  } catch {
    return null;
  }
}

export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      return decodeURIComponent(part.slice(separator + 1).trim());
    }
  }
  return null;
}

export async function sessionFromCookieHeader(cookieHeader: string | null | undefined): Promise<OperatorSession | null> {
  return verifyOperatorSession(readCookie(cookieHeader, OPERATOR_SESSION_COOKIE));
}

async function derivePasswordHash(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey("raw", utf8(password) as unknown as BufferSource, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    material,
    256,
  );
  return new Uint8Array(bits);
}

export async function verifyOperatorCredentials(email: string, password: string): Promise<boolean> {
  const config = operatorAuthConfig();
  if (!config.configured || email.trim().toLowerCase() !== config.email) return false;
  const plain = env("OPERATOR_PASSWORD");
  if (plain) {
    return timingSafeEqual(utf8(password), utf8(plain));
  }
  const [scheme, iterationsRaw, saltRaw, digestRaw, extra] = env("OPERATOR_PASSWORD_HASH").split("$");
  const iterations = Number(iterationsRaw);
  if (scheme !== "pbkdf2-sha256" || extra || !Number.isInteger(iterations) || iterations < 100_000) return false;
  try {
    const actual = await derivePasswordHash(password, base64UrlToBytes(saltRaw!), iterations);
    return timingSafeEqual(actual, base64UrlToBytes(digestRaw!));
  } catch {
    return false;
  }
}

export function operatorSessionCookieOptions(secure: boolean) {
  return {
    name: OPERATOR_SESSION_COOKIE,
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}
