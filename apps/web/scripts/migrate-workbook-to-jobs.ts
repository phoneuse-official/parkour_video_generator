#!/usr/bin/env node
/**
 * One-shot rollout-step-6 migration: turn the remaining producible rows of a
 * company script workbook into exclusive per-video queue jobs.
 *
 * Reads a company workbook JSON, keeps only rows the CURRENT server inventory
 * can produce (valid generate-scripts.ts contract + provenance, golden
 * reference binding, dedup — the same authority the batch path used), and
 * POSTs one exclusive job create per row to the video worker's
 * `POST /api/exclusive/jobs`. `requestKey` derives from the row's variantId,
 * so re-running the migration is idempotent: the worker's unique request_key
 * index answers a replay with the original job set (`created: false`).
 *
 * Each create carries a `seed` block (variantId + script + rebuilt contract +
 * provenance) so the worker's script phase can mark itself pre-satisfied
 * instead of re-spending paid authoring on rows that already own a paid
 * script. Until the python side consumes `seed`, pydantic ignores the extra
 * field — jobs would be created seedless and their script phase would
 * re-author, double-spending the paid workbook scripts. Two guards enforce
 * this programmatically (not just by comment):
 *
 *   1. A real (non --dry-run) run refuses to POST anything unless
 *      `--confirm-seed-consumed` is passed — the operator's assertion that
 *      the deployed worker consumes `seed`.
 *   2. Every create response is probed for seed persistence: the returned
 *      job set must show non-empty `script_json` AND `contract_json`
 *      (snake_case or camelCase) — the columns a seed-consuming server
 *      persists the seed into. A server that ignored `seed` echoes jobs
 *      without them; the migration then records that row as failed, ABORTS
 *      all remaining creates, and exits nonzero. Blast radius of a wrong
 *      `--confirm-seed-consumed` is one seedless job, reported loudly so the
 *      operator can stop it before it authors.
 *
 * Refuses to run while CODEX_EXCLUSIVE_WORKERS is unset/0 — migrating rows
 * into a queue nothing claims would strand them invisibly.
 *
 * Usage:
 *   migrate-workbook-to-jobs.ts --company=<id> --workbook=<path>
 *     [--base=<worker-base-url>] [--limit=N] [--dry-run] [--confirm-seed-consumed]
 */

import path from "node:path";

import { isDirectExecution } from "@/lib/_node/directExecution";
import {
  readExclusiveScriptWorkbook,
  exclusiveVariantId,
  type ExclusiveScriptRow,
} from "@/lib/exclusiveBatchWorkbook";
import { assessCurrentExclusiveProductionInventory } from "@/lib/exclusiveProductionInventory";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export type ExclusiveMigrationCreateBody = {
  companyId: string;
  count: 1;
  requestKey: string;
  title: string;
  /** Plain UTC day (YYYY-MM-DD) — the worker validates this exact shape. */
  batchDayKey: string;
  /** Pre-paid authoring carried from the workbook row (pending worker-side
   * consumption; extra fields are ignored by the endpoint until then). */
  seed: {
    variantId: string;
    script: { number: number; angle: string; text: string };
    qualityContract: NonNullable<ExclusiveScriptRow["qualityContract"]>;
    scriptProvenance?: ExclusiveScriptRow["scriptProvenance"];
  };
};

export type ExclusiveMigrationPostResult = {
  created: string[];
  alreadyExisted: string[];
  failed: { variantId: string; detail: string }[];
};

/** The migration must not outrun the flag: with the exclusive lane off the
 * jobs would sit invisible to both the legacy batch path and the deploy
 * guard's queue summary until someone flips the flag much later. */
export function requireExclusiveWorkersEnabled(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.CODEX_EXCLUSIVE_WORKERS?.trim() ?? "";
  const parsed = Number(raw);
  if (!raw || !Number.isInteger(parsed) || parsed < 1) {
    throw new Error(
      "CODEX_EXCLUSIVE_WORKERS is unset/0: refusing to migrate workbook rows into a queue nothing claims. "
      + "Enable the exclusive worker lane first (rollout step 6 runs after the flag flip).",
    );
  }
  return parsed;
}

/** The worker truncates request_key to this many chars server-side
 * (main.py `[:128]`); two distinct keys that agree on the first 128 chars
 * would silently collapse into one job set, skipping the second row. */
export const EXCLUSIVE_REQUEST_KEY_MAX_LENGTH = 128;

/** Stable per-variant idempotency key: the same workbook row always maps to
 * the same request_key, so a crashed or repeated migration cannot double the
 * jobs for a variant. Fails closed on keys the server would truncate. */
export function exclusiveMigrationRequestKey(companyId: string, variantId: string): string {
  const key = `exclusive:${companyId}:${variantId}`;
  if (key.length > EXCLUSIVE_REQUEST_KEY_MAX_LENGTH) {
    throw new Error(
      `request_key "${key}" is ${key.length} chars; the worker truncates at `
      + `${EXCLUSIVE_REQUEST_KEY_MAX_LENGTH} and truncated keys can collide, silently skipping rows. `
      + "Shorten the variantId in the workbook row before migrating it.",
    );
  }
  return key;
}

export function utcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function buildExclusiveMigrationCreates(
  companyId: string,
  producibleRows: readonly ExclusiveScriptRow[],
  dayKey: string = utcDayKey(),
): ExclusiveMigrationCreateBody[] {
  const creates: ExclusiveMigrationCreateBody[] = [];
  for (const row of producibleRows) {
    if (!row.qualityContract) {
      // assessCurrentExclusiveProductionInventory already rejects these for
      // dapital/cluely; fail closed rather than create a contract-less job.
      throw new Error(`Producible row #${row.number} has no rebuilt quality contract.`);
    }
    const variantId = row.variantId ?? exclusiveVariantId(row.number, row.angle);
    creates.push({
      companyId,
      count: 1,
      requestKey: exclusiveMigrationRequestKey(companyId, variantId),
      title: `${companyId} exclusive · ${variantId}`,
      batchDayKey: dayKey,
      seed: {
        variantId,
        script: { number: row.number, angle: row.angle, text: row.script },
        qualityContract: row.qualityContract,
        ...(row.scriptProvenance ? { scriptProvenance: row.scriptProvenance } : {}),
      },
    });
  }
  return creates;
}

export type ExclusiveMigrationPostOptions = {
  baseUrl: string;
  createPath?: string;
  proxyToken?: string;
  fetchImpl?: typeof fetch;
};

/** True only when the worker's create response proves the seed was persisted:
 * at least one returned job carries non-empty `script_json` AND
 * `contract_json` (the jobs-table columns a seed-consuming server writes the
 * seed into; camelCase accepted for a serializer change). A worker whose
 * `ExclusiveJobsCreateRequest` still ignores extra fields echoes jobs without
 * them — those jobs would re-author paid scripts when claimed. */
export function responseShowsSeedPersistence(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const jobs = (payload as { jobs?: unknown }).jobs;
  if (!Array.isArray(jobs)) return false;
  return jobs.some((job) => {
    if (typeof job !== "object" || job === null) return false;
    const record = job as Record<string, unknown>;
    const scriptJson = record.script_json ?? record.scriptJson;
    const contractJson = record.contract_json ?? record.contractJson;
    return typeof scriptJson === "string" && scriptJson.trim() !== ""
      && typeof contractJson === "string" && contractJson.trim() !== "";
  });
}

/** POST one create per row. 2xx with `created: true` = new job set; 2xx with
 * `created: false` = the request_key already has jobs (idempotent replay);
 * anything else — including the 409 cross-company key conflict — fails that
 * row without stopping the rest.
 *
 * Spend guard (§4.1.5 exactly-once): every 2xx response is probed with
 * `responseShowsSeedPersistence`. The first response that fails the probe
 * fails that row AND aborts every remaining create — the server is ignoring
 * `seed`, so each additional job would double paid authoring spend. */
export async function postExclusiveMigrationCreates(
  creates: readonly ExclusiveMigrationCreateBody[],
  options: ExclusiveMigrationPostOptions,
): Promise<ExclusiveMigrationPostResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const createPath = options.createPath ?? "/api/exclusive/jobs";
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}${createPath}`;
  const result: ExclusiveMigrationPostResult = { created: [], alreadyExisted: [], failed: [] };
  for (let index = 0; index < creates.length; index += 1) {
    const body = creates[index]!;
    const variantId = body.seed.variantId;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (options.proxyToken) headers[WORKER_PROXY_TOKEN_HEADER] = options.proxyToken;
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      if (response.ok) {
        const payload = await response.json().catch(() => null) as { created?: unknown } | null;
        if (!responseShowsSeedPersistence(payload)) {
          const remaining = creates.slice(index + 1).map((item) => item.seed.variantId);
          result.failed.push({
            variantId,
            detail:
              "worker did not echo seed persistence (no job with non-empty script_json + contract_json): "
              + "the deployed worker is ignoring `seed`, so this job set would re-author its paid script. "
              + `${payload?.created === false ? "Replayed" : "Created"} request_key ${body.requestKey} `
              + "must be stopped/removed before the exclusive lane claims it. "
              + `Aborting the ${remaining.length} remaining creates: ${remaining.join(", ") || "(none)"}`,
          });
          return result;
        }
        if (payload?.created === false) {
          result.alreadyExisted.push(variantId);
        } else {
          result.created.push(variantId);
        }
      } else {
        const detail = await response.text().catch(() => "");
        result.failed.push({
          variantId,
          detail: `HTTP ${response.status}: ${detail.slice(0, 300)}`,
        });
      }
    } catch (error) {
      result.failed.push({
        variantId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function hasFlag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

async function main(): Promise<number> {
  const companyId = argument("company")?.trim();
  const workbookArgument = argument("workbook")?.trim();
  if (!companyId || !workbookArgument) {
    throw new Error(
      "Usage: migrate-workbook-to-jobs.ts --company=<id> --workbook=<path> "
      + "[--base=<url>] [--limit=N] [--dry-run] [--confirm-seed-consumed]",
    );
  }
  requireExclusiveWorkersEnabled();
  if (!hasFlag("dry-run") && !hasFlag("confirm-seed-consumed")) {
    throw new Error(
      "Refusing a real run without --confirm-seed-consumed: until the video worker's "
      + "POST /api/exclusive/jobs consumes the `seed` block, created jobs would re-author their "
      + "paid workbook scripts (double spend). Verify the deployed worker persists seed "
      + "(script_json/contract_json on created jobs), then pass --confirm-seed-consumed. "
      + "Responses are still probed and the run aborts on the first job created without seed.",
    );
  }

  const workbook = path.resolve(workbookArgument);
  const rows = await readExclusiveScriptWorkbook(workbook);
  // Same current-server authority as deployment readiness: only rows the
  // server can produce TODAY become jobs; historical/invalid rows stay in the
  // read-only workbook.
  const assessment = await assessCurrentExclusiveProductionInventory(companyId, rows);
  const limitArgument = argument("limit");
  const limit = limitArgument === undefined ? undefined : Number(limitArgument);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error(`Invalid --limit: ${limitArgument}`);
  }
  const producibleRows = limit === undefined
    ? assessment.producibleRows
    : assessment.producibleRows.slice(0, limit);
  const creates = buildExclusiveMigrationCreates(companyId, producibleRows);

  if (hasFlag("dry-run")) {
    process.stdout.write(`${JSON.stringify({
      companyId,
      workbook,
      total: assessment.total,
      producible: assessment.producible,
      excluded: assessment.invalid,
      wouldCreate: creates.map((body) => body.requestKey),
      dryRun: true,
    }, null, 2)}\n`);
    return 0;
  }

  const baseUrl = argument("base")?.trim()
    || process.env.EXCLUSIVE_JOBS_BASE_URL?.trim()
    || process.env.PRODUCTION_WORKER_BASE_URL?.trim()
    || "http://127.0.0.1:8789";
  const posted = await postExclusiveMigrationCreates(creates, {
    baseUrl,
    createPath: process.env.EXCLUSIVE_JOBS_CREATE_PATH?.trim() || undefined,
    proxyToken: process.env.WORKER_PROXY_TOKEN?.trim() || undefined,
  });
  process.stdout.write(`${JSON.stringify({
    companyId,
    workbook,
    total: assessment.total,
    producible: assessment.producible,
    excluded: assessment.invalid,
    created: posted.created.length,
    alreadyExisted: posted.alreadyExisted.length,
    failed: posted.failed,
  }, null, 2)}\n`);
  return posted.failed.length > 0 ? 1 : 0;
}

if (isDirectExecution(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
