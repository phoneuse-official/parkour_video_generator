const DEFAULT_TTL_SECONDS = 15 * 60;

function secret(): string {
  return (process.env.ARTIFACT_DOWNLOAD_SECRET || process.env.WORKER_PROXY_TOKEN || "").trim();
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decode(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

async function signature(pathname: string, expires: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret()) as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${pathname}\n${expires}`) as unknown as BufferSource,
  ));
}

export async function signedDownloadQuery(pathname: string, ttlSeconds = DEFAULT_TTL_SECONDS) {
  if (secret().length < 24) throw new Error("ARTIFACT_DOWNLOAD_SECRET or WORKER_PROXY_TOKEN is required.");
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(21600, ttlSeconds));
  return { expires, sig: encode(await signature(pathname, expires)) };
}

export async function verifySignedDownload(pathname: string, expiresRaw: string | null, signatureRaw: string | null): Promise<boolean> {
  const expires = Number(expiresRaw);
  if (!signatureRaw || !Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || expires > Math.floor(Date.now() / 1000) + 21700) {
    return false;
  }
  if (secret().length < 24) return false;
  try {
    return equal(await signature(pathname, expires), decode(signatureRaw));
  } catch {
    return false;
  }
}

export async function signedDownloadUrl(pathname: string, origin?: string | null, ttlSeconds?: number): Promise<string> {
  const query = await signedDownloadQuery(pathname, ttlSeconds);
  const base = origin?.replace(/\/+$/, "") ?? "";
  return `${base}${pathname}?expires=${query.expires}&sig=${encodeURIComponent(query.sig)}`;
}
