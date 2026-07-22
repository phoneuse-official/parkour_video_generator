import { setTimeout as sleep } from "node:timers/promises";

import { loadEnvFiles } from "./loadEnv";
import { downloadPublicBytes } from "./safeRemoteDownload";

/**
 * Text-to-video generation for AI b-roll. Provider-agnostic:
 *
 * - "pixverse-relay" (DEFAULT, validated end-to-end): PixVerse through the
 *   relay's official-shape path — POST {host}/openapi/v2/video/text/generate,
 *   poll {host}/openapi/v2/video/result/{id}. V6 720p no-audio 5s ≈ 45
 *   credits (~¥1.85/clip, ~25s generation). Per-SECOND billing.
 * - "kling-relay": Kling v2 via {host}/kling/v1/videos/text2video. Works but
 *   REJECTED for production on cost (operator decision 2026-07) — never
 *   default to it; explicit playbook opt-in only.
 * - "gemini-veo": official Gemini API Veo shape (predictLongRunning + poll).
 *   Needs GEMINI_API_KEY or a veo channel on the relay (current key group
 *   has none).
 *
 * Select with AI_BROLL_VIDEO_PROVIDER (default pixverse-relay).
 * Pixverse quality via AI_BROLL_VIDEO_QUALITY (default 720p).
 */

export type VideoGenProvider = "pixverse-relay" | "kling-relay" | "gemini-veo";

const POLL_INTERVAL_MS = 12_000;
/** PixVerse clips land in ~25s — poll faster than the 2-min providers. */
const PIXVERSE_POLL_INTERVAL_MS = 6_000;
const POLL_TIMEOUT_MS = 8 * 60_000;
const MAX_GENERATED_VIDEO_BYTES = 250_000_000;

async function downloadGeneratedVideo(url: string, allowedHostnames?: readonly string[]): Promise<Buffer> {
  return downloadPublicBytes(url, {
    maxBytes: MAX_GENERATED_VIDEO_BYTES,
    timeoutMs: 180_000,
    allowedHostnames,
    allowedContentTypePrefixes: ["video/", "application/octet-stream", "binary/octet-stream"],
  });
}

export function authorizedGeminiDownloadUrl(uri: string, base: string, key: string): { url: string; hostname: string } {
  const expectedHost = new URL(base).hostname.toLowerCase();
  const downloadUrl = new URL(uri);
  if (downloadUrl.protocol !== "https:" || downloadUrl.hostname.toLowerCase() !== expectedHost) {
    throw new Error("gemini-veo: download URI must use HTTPS on the configured Gemini API host");
  }
  downloadUrl.searchParams.set("key", key);
  return { url: downloadUrl.toString(), hostname: expectedHost };
}

function relayHostAndKey(): { host: string; key: string } | null {
  const base = process.env.OPENAI_BASE_URL?.trim();
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!base || !key) return null;
  return { host: base.replace(/\/v1\/?$/, ""), key };
}

async function fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, init);
  const text = await response.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`video-gen: non-JSON response (HTTP ${response.status}): ${text.slice(0, 160)}`);
  }
  if (!response.ok) {
    throw new Error(`video-gen: HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  return parsed;
}

const PIXVERSE_TERMINAL_FAILURES: Record<number, string> = {
  2: "failed",
  3: "timeout",
  4: "rejected",
  7: "content moderation failed",
  8: "failed",
};

function pixverseRelayContext(): { relay: { host: string; key: string }; headers: Record<string, string> } {
  const relay = relayHostAndKey();
  if (!relay) {
    throw new Error("pixverse-relay: OPENAI_BASE_URL/OPENAI_API_KEY not configured");
  }
  return {
    relay,
    headers: {
      Authorization: `Bearer ${relay.key}`,
      "API-KEY": relay.key,
      "Content-Type": "application/json",
    },
  };
}

function pixverseVideoIdFromSubmit(submit: Record<string, unknown>): number {
  if ((submit.ErrCode as number | undefined) !== 0) {
    throw new Error(`pixverse-relay: submit rejected: ${JSON.stringify(submit).slice(0, 200)}`);
  }
  const videoId = (submit.Resp as { video_id?: number } | undefined)?.video_id;
  if (!videoId) {
    throw new Error(`pixverse-relay: no video_id in response: ${JSON.stringify(submit).slice(0, 200)}`);
  }
  return videoId;
}

/** Upload an image to PixVerse (via the relay) for image-to-video; returns img_id. */
async function uploadPixverseImage(
  relay: { host: string; key: string },
  imageBytes: Buffer,
  filename = "broll-source.png",
): Promise<number> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(imageBytes)], { type: "image/png" }), filename);
  const response = await fetch(`${relay.host}/openapi/v2/image/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${relay.key}`, "API-KEY": relay.key },
    body: form,
  });
  const text = await response.text();
  let parsed: { ErrCode?: number; Resp?: { img_id?: number } };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new Error(`pixverse-relay: image upload non-JSON (HTTP ${response.status}): ${text.slice(0, 160)}`);
  }
  if (!response.ok || parsed.ErrCode !== 0 || !parsed.Resp?.img_id) {
    throw new Error(`pixverse-relay: image upload failed: ${text.slice(0, 200)}`);
  }
  return parsed.Resp.img_id;
}

async function generateWithPixverseRelay(params: {
  prompt: string;
  durationSec: 5 | 10;
  model?: string;
}): Promise<Buffer> {
  const { relay, headers } = pixverseRelayContext();
  const quality = process.env.AI_BROLL_VIDEO_QUALITY?.trim() || "720p";
  const submit = await fetchJson(`${relay.host}/openapi/v2/video/text/generate`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: params.model ?? "v6",
      prompt: params.prompt,
      // PixVerse durations are 5/8s (not 10) — clamp the long option to 8.
      duration: params.durationSec === 10 ? 8 : 5,
      quality,
      aspect_ratio: "16:9",
      water_mark: false,
    }),
  });
  const videoId = pixverseVideoIdFromSubmit(submit);
  return pollAndDownloadPixverseVideo(relay, headers, videoId);
}

/** Image-to-video through the relay: upload → video/img/generate → same poll.
 * Validated E2E 2026-07-05 (upload 200 → 45 credits → clip in ~25s). */
async function generateWithPixverseRelayFromImage(params: {
  imageBytes: Buffer;
  prompt: string;
  durationSec: 5 | 10;
  model?: string;
}): Promise<Buffer> {
  const { relay, headers } = pixverseRelayContext();
  const quality = process.env.AI_BROLL_VIDEO_QUALITY?.trim() || "720p";
  const imgId = await uploadPixverseImage(relay, params.imageBytes);
  const submit = await fetchJson(`${relay.host}/openapi/v2/video/img/generate`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: params.model ?? "v6",
      img_id: imgId,
      prompt: params.prompt,
      duration: params.durationSec === 10 ? 8 : 5,
      quality,
      water_mark: false,
    }),
  });
  const videoId = pixverseVideoIdFromSubmit(submit);
  return pollAndDownloadPixverseVideo(relay, headers, videoId);
}

async function pollAndDownloadPixverseVideo(
  relay: { host: string; key: string },
  headers: Record<string, string>,
  videoId: number,
): Promise<Buffer> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let consecutivePollFailures = 0;
  let downloadFailures = 0;
  while (Date.now() < deadline) {
    await sleep(PIXVERSE_POLL_INTERVAL_MS);
    let poll: Record<string, unknown>;
    try {
      poll = await fetchJson(`${relay.host}/openapi/v2/video/result/${videoId}`, { headers });
    } catch (error) {
      // The relay wraps transient limits as HTTP 429 — a flaky poll must not
      // abort a generation that is already billed and in flight.
      consecutivePollFailures += 1;
      if (consecutivePollFailures >= 5) throw error;
      continue;
    }
    if ((poll.ErrCode as number | undefined) !== 0) {
      // HTTP 200 with an error body counts as a failed poll too — otherwise a
      // relay that errors this way spins "generating" until the full timeout.
      consecutivePollFailures += 1;
      if (consecutivePollFailures >= 5) {
        throw new Error(`pixverse-relay: poll kept erroring: ${JSON.stringify(poll).slice(0, 200)}`);
      }
      continue;
    }
    consecutivePollFailures = 0;
    const resp = poll.Resp as { status?: number; url?: string } | undefined;
    const status = resp?.status;
    if (status === 1) {
      if (!resp?.url) {
        throw new Error("pixverse-relay: succeeded without a video url");
      }
      // The clip is already billed — retry a flaky CDN download on the next
      // poll (status stays 1) instead of abandoning the paid generation.
      try {
        return await downloadGeneratedVideo(resp.url);
      } catch (error) {
        downloadFailures += 1;
        if (downloadFailures >= 3) throw error;
        continue;
      }
    }
    if (status !== undefined && status !== 5) {
      const reason = PIXVERSE_TERMINAL_FAILURES[status] ?? `unknown status ${status}`;
      throw new Error(`pixverse-relay: generation ${reason}: ${JSON.stringify(poll).slice(0, 200)}`);
    }
  }
  throw new Error(`pixverse-relay: video ${videoId} timed out after ${POLL_TIMEOUT_MS / 60000} minutes`);
}

async function generateWithKlingRelay(params: {
  prompt: string;
  durationSec: 5 | 10;
  model?: string;
}): Promise<Buffer> {
  const relay = relayHostAndKey();
  if (!relay) {
    throw new Error("kling-relay: OPENAI_BASE_URL/OPENAI_API_KEY not configured");
  }
  const headers = { Authorization: `Bearer ${relay.key}`, "Content-Type": "application/json" };
  const submit = await fetchJson(`${relay.host}/kling/v1/videos/text2video`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model_name: params.model ?? "kling-v2-master",
      prompt: params.prompt,
      duration: String(params.durationSec),
      aspect_ratio: "16:9",
    }),
  });
  const taskId = (submit.data as { task_id?: string } | undefined)?.task_id;
  if (!taskId) {
    throw new Error(`kling-relay: no task_id in response: ${JSON.stringify(submit).slice(0, 200)}`);
  }
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const poll = await fetchJson(`${relay.host}/kling/v1/videos/text2video/${taskId}`, { headers });
    const data = poll.data as {
      task_status?: string;
      task_status_msg?: string;
      task_result?: { videos?: Array<{ url?: string }> };
    } | undefined;
    const status = data?.task_status;
    if (status === "succeed") {
      const url = data?.task_result?.videos?.[0]?.url;
      if (!url) {
        throw new Error("kling-relay: succeeded without a video url");
      }
      return downloadGeneratedVideo(url);
    }
    if (status === "failed") {
      throw new Error(`kling-relay: generation failed: ${data?.task_status_msg ?? "unknown"}`);
    }
  }
  throw new Error(`kling-relay: task ${taskId} timed out after ${POLL_TIMEOUT_MS / 60000} minutes`);
}

async function generateWithGeminiVeo(params: {
  prompt: string;
  durationSec: 5 | 10;
  model?: string;
}): Promise<Buffer> {
  const key = process.env.GEMINI_API_KEY?.trim();
  const base = process.env.GEMINI_API_BASE?.trim() || "https://generativelanguage.googleapis.com";
  if (!key) {
    throw new Error("gemini-veo: GEMINI_API_KEY not set (or open a veo channel on the relay and use kling-relay provider with a veo model)");
  }
  const model = params.model ?? process.env.GEMINI_VIDEO_MODEL?.trim() ?? "veo-3.1-fast-generate-001";
  const start = await fetchJson(`${base}/v1beta/models/${model}:predictLongRunning?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      instances: [{ prompt: params.prompt }],
      parameters: { aspectRatio: "16:9", durationSeconds: params.durationSec },
    }),
  });
  const operation = start.name as string | undefined;
  if (!operation) {
    throw new Error(`gemini-veo: no operation name: ${JSON.stringify(start).slice(0, 200)}`);
  }
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const poll = await fetchJson(`${base}/v1beta/${operation}?key=${key}`, { method: "GET" });
    if (poll.done) {
      const response = poll.response as {
        generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> };
      } | undefined;
      const uri = response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
      if (!uri) {
        throw new Error(`gemini-veo: done without video uri: ${JSON.stringify(poll).slice(0, 200)}`);
      }
      const authorized = authorizedGeminiDownloadUrl(uri, base, key);
      return downloadGeneratedVideo(authorized.url, [authorized.hostname]);
    }
  }
  throw new Error("gemini-veo: operation timed out");
}

/** The clip length a provider actually delivers for a requested duration —
 * PixVerse supports 5/8s, so a requested 10 comes back as 8. Callers must
 * label clips with this, not the requested value. */
export function deliveredDurationSec(
  provider: VideoGenProvider | undefined,
  requestedSec: 5 | 10,
): number {
  const resolved = provider ??
    (process.env.AI_BROLL_VIDEO_PROVIDER?.trim() as VideoGenProvider | undefined) ??
    "pixverse-relay";
  if (resolved === "pixverse-relay" && requestedSec === 10) return 8;
  return requestedSec;
}

export async function generateBrollVideo(params: {
  prompt: string;
  durationSec?: 5 | 10;
  provider?: VideoGenProvider;
  model?: string;
}): Promise<Buffer> {
  await loadEnvFiles();
  const provider = params.provider ??
    (process.env.AI_BROLL_VIDEO_PROVIDER?.trim() as VideoGenProvider | undefined) ??
    "pixverse-relay";
  const durationSec = params.durationSec ?? 5;
  if (provider === "gemini-veo") {
    return generateWithGeminiVeo({ prompt: params.prompt, durationSec, model: params.model });
  }
  if (provider === "kling-relay") {
    return generateWithKlingRelay({ prompt: params.prompt, durationSec, model: params.model });
  }
  return generateWithPixverseRelay({ prompt: params.prompt, durationSec, model: params.model });
}

/** Animate a generated still into a short b-roll clip (image-to-video).
 * PixVerse-only; other providers have no img2video path on the relay, so the
 * caller should fall back to keeping the still image. */
export async function generateBrollVideoFromImage(params: {
  imageBytes: Buffer;
  prompt: string;
  durationSec?: 5 | 10;
  model?: string;
}): Promise<Buffer> {
  await loadEnvFiles();
  const provider = (process.env.AI_BROLL_VIDEO_PROVIDER?.trim() as VideoGenProvider | undefined) ?? "pixverse-relay";
  if (provider !== "pixverse-relay") {
    throw new Error(`image-to-video is only wired for pixverse-relay (provider=${provider})`);
  }
  return generateWithPixverseRelayFromImage({
    imageBytes: params.imageBytes,
    prompt: params.prompt,
    durationSec: params.durationSec ?? 5,
    model: params.model,
  });
}
