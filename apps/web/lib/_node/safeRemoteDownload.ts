import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 120_000;

export class UnsafeRemoteDownloadError extends Error {}

export type LookupAddress = { address: string; family: number };
type ValidatedRemoteUrl = { url: URL; addresses: readonly LookupAddress[] };

export type SafeRemoteDownloadOptions = {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  allowedHostnames?: readonly string[];
  allowedContentTypePrefixes?: readonly string[];
  fetchImpl?: typeof fetch;
  resolveHost?: (hostname: string) => Promise<readonly LookupAddress[]>;
};

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function ipv6Groups(address: string): number[] | null {
  const lower = address.toLowerCase().split("%")[0];
  const mapped = lower.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let normalized = lower;
  if (mapped) {
    const octets = mapped[2].split(".").map(Number);
    if (octets.length !== 4 || octets.some((part) => part < 0 || part > 255)) return null;
    normalized = `${mapped[1]}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => parseInt(group, 16));
}

function isPublicIpv6(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const [top16] = groups;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] <= 1) return false;
  if ((top16 & 0xfe00) === 0xfc00) return false; // unique-local fc00::/7
  if ((top16 & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((top16 & 0xff00) === 0xff00) return false; // multicast
  if (groups[0] === 0x2001 && groups[1] === 0) return false; // Teredo can tunnel private IPv4
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (groups[0] === 0x2002) return false; // 6to4 can tunnel private IPv4
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const ipv4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
    return isPublicIpv4(ipv4);
  }
  return (top16 & 0xe000) === 0x2000; // global unicast 2000::/3
}

export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? isPublicIpv4(address) : family === 6 ? isPublicIpv6(address) : false;
}

async function defaultResolveHost(hostname: string): Promise<readonly LookupAddress[]> {
  return lookup(hostname, { all: true, verbatim: true });
}

function normalizedHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

async function validateUrl(
  value: string,
  options: SafeRemoteDownloadOptions,
  enforceAllowedHostname: boolean,
): Promise<ValidatedRemoteUrl> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UnsafeRemoteDownloadError("Remote download URL is invalid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeRemoteDownloadError("Remote download URL must use http or https.");
  }
  if (url.username || url.password) {
    throw new UnsafeRemoteDownloadError("Remote download URL must not contain credentials.");
  }
  const hostname = normalizedHostname(url.hostname);
  const allowed = options.allowedHostnames?.map(normalizedHostname);
  if (enforceAllowedHostname && allowed?.length && !allowed.includes(hostname)) {
    throw new UnsafeRemoteDownloadError("Remote download host is not allowed.");
  }
  let addresses: readonly LookupAddress[];
  const literalFamily = isIP(hostname);
  try {
    addresses = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await (options.resolveHost ?? defaultResolveHost)(hostname);
  } catch (error) {
    throw new UnsafeRemoteDownloadError("Remote download host could not be resolved.", { cause: error });
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpAddress(address))) {
    throw new UnsafeRemoteDownloadError("Remote download host must resolve only to public addresses.");
  }
  return { url, addresses };
}

export async function fetchWithPinnedAddresses(
  url: URL,
  addresses: readonly LookupAddress[],
  timeoutMs: number,
): Promise<{ response: Response; close: () => Promise<void> }> {
  let lastError: unknown;
  const deadline = Date.now() + timeoutMs;
  for (const selected of addresses) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    const dispatcher = new Agent({
      connect: {
        autoSelectFamily: false,
        timeout: Math.min(10_000, remainingMs),
        lookup(_hostname, _lookupOptions, callback) {
          callback(null, selected.address, selected.family === 6 ? 6 : 4);
        },
      },
    });
    try {
      const response = await undiciFetch(url, {
        dispatcher,
        redirect: "manual",
        signal: AbortSignal.timeout(remainingMs),
      });
      return {
        response: response as unknown as Response,
        close: async () => { await dispatcher.close(); },
      };
    } catch (error) {
      lastError = error;
      await dispatcher.close();
    }
  }
  throw lastError ?? new UnsafeRemoteDownloadError("Remote download host has no usable addresses.");
}

async function fetchValidated(
  target: ValidatedRemoteUrl,
  options: SafeRemoteDownloadOptions,
  timeoutMs: number,
): Promise<{ response: Response; close: () => Promise<void> }> {
  if (options.fetchImpl) {
    const response = await options.fetchImpl(target.url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    return { response, close: async () => undefined };
  }
  return fetchWithPinnedAddresses(target.url, target.addresses, timeoutMs);
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new UnsafeRemoteDownloadError("Remote download is larger than the configured limit.");
  }
  if (!response.body) throw new UnsafeRemoteDownloadError("Remote download returned an empty body.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new UnsafeRemoteDownloadError("Remote download exceeded the configured limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new UnsafeRemoteDownloadError("Remote download returned an empty body.");
  return Buffer.concat(chunks, total);
}

export async function downloadPublicBytes(value: string, options: SafeRemoteDownloadOptions): Promise<Buffer> {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) {
    throw new Error("maxBytes must be a positive safe integer");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let target = await validateUrl(value, options, true);
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const { response, close } = await fetchValidated(target, options, timeoutMs);
    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) throw new UnsafeRemoteDownloadError("Remote download redirected without a location.");
        if (redirect === maxRedirects) throw new UnsafeRemoteDownloadError("Remote download redirected too many times.");
        target = await validateUrl(new URL(location, target.url).toString(), options, false);
        continue;
      }
      if (!response.ok) throw new UnsafeRemoteDownloadError(`Remote download failed (HTTP ${response.status}).`);
      const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const prefixes = options.allowedContentTypePrefixes ?? [];
      if (prefixes.length && contentType && !prefixes.some((prefix) => contentType.startsWith(prefix))) {
        throw new UnsafeRemoteDownloadError(`Remote download returned an unexpected content type: ${contentType || "unknown"}.`);
      }
      return await readBodyWithLimit(response, options.maxBytes);
    } finally {
      if (response.body && !response.bodyUsed) await response.body.cancel();
      await close();
    }
  }
  throw new UnsafeRemoteDownloadError("Remote download failed.");
}
