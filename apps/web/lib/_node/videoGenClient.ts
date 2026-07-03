import { setTimeout as sleep } from "node:timers/promises";

import { loadEnvFiles } from "./loadEnv";

/**
 * Text-to-video generation for AI b-roll. Provider-agnostic:
 *
 * - "kling-relay" (works today): Kling v2 through the existing OpenAI relay's
 *   dedicated path — POST {host}/kling/v1/videos/text2video, poll the task,
 *   download the result. Validated end-to-end (5s clip ≈ 2 min).
 * - "gemini-veo": official Gemini API Veo shape (predictLongRunning + poll).
 *   Activates when GEMINI_API_KEY is set OR the relay opens a veo channel
 *   (the relay recognizes veo-3.1-fast but the current key group has no
 *   channel for it).
 *
 * Select with AI_BROLL_VIDEO_PROVIDER (default kling-relay).
 */

export type VideoGenProvider = "kling-relay" | "gemini-veo";

const POLL_INTERVAL_MS = 12_000;
const POLL_TIMEOUT_MS = 8 * 60_000;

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
      const download = await fetch(url);
      if (!download.ok) {
        throw new Error(`kling-relay: video download failed (HTTP ${download.status})`);
      }
      return Buffer.from(await download.arrayBuffer());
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
      const download = await fetch(`${uri}${uri.includes("?") ? "&" : "?"}key=${key}`);
      if (!download.ok) {
        throw new Error(`gemini-veo: download failed (HTTP ${download.status})`);
      }
      return Buffer.from(await download.arrayBuffer());
    }
  }
  throw new Error("gemini-veo: operation timed out");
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
    "kling-relay";
  const durationSec = params.durationSec ?? 5;
  if (provider === "gemini-veo") {
    return generateWithGeminiVeo({ prompt: params.prompt, durationSec, model: params.model });
  }
  return generateWithKlingRelay({ prompt: params.prompt, durationSec, model: params.model });
}
