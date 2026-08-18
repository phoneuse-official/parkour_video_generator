import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export type DailyRemixBrand = "interviewcoder" | "cluely";

export type DailyRemixObligation = {
  day: string;
  brand: DailyRemixBrand;
  slot: number;
  requestKey: string;
  hardAdRequired: boolean;
  peterAssetId: "peter_interviewcoder" | "peter_cluely";
  stewieAssetId: "stewie_clean" | "stewie_nano";
};

type WorkerJob = {
  id: string;
  status: string;
  requestKey?: string | null;
  parentJobId?: string | null;
  batchVariantTarget?: number | null;
  batchVariantCanary?: number | null;
  fanoutState?: string | null;
};

type RemixSource = Record<string, unknown> & {
  sourceKey?: string;
  sourceUrl?: string;
};

type HardAd = {
  id: string;
  brand?: string;
  label?: string;
  enabled?: boolean;
  health?: string;
};

type DailyRemixPack = {
  day?: string;
  status?: string;
  target?: number;
  completed?: number;
  successDeficit?: number;
  ready?: boolean;
};

export type DailyRemixGoalSnapshot = {
  day: string;
  targetPacks: 8;
  targetVideos: 520;
  trackedPacks: number;
  readyPacks: number;
  blockedPacks: number;
  completedVideos: number;
  successDeficit: number;
  missingPacks: number;
  status: "complete" | "in_progress" | "at_risk";
};

export type DailyRemixAdmissionCapacity = {
  activeMasters: number;
  activeVariants: number;
  maxActiveMasters: number;
  maxActiveVariants: number;
  createSlots: number;
  heldReason?: "master_capacity" | "variant_backlog";
};

type DailyAutomationState = {
  version: 2;
  activatedDay: string;
  eightPackActivatedDay: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  lastSummary?: Record<string, unknown>;
};

export type DailyRemixReconcileSummary = {
  enabled: boolean;
  heldReason?: string;
  activatedDay?: string;
  due: number;
  existing: number;
  created: string[];
  hardAdBlocked: string[];
  sourceBlocked: number;
  fanoutReconciled: string[];
  fanoutReconcileFailed: string[];
  goal?: DailyRemixGoalSnapshot;
  capacity?: DailyRemixAdmissionCapacity;
};

const ACTIVE_STATUSES = new Set(["QUEUED", "PROCESSING"]);
const REPLACEABLE_TERMINAL_STATUSES = new Set(["FAILED", "CANCELLED"]);
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function utcDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function parseUtcDay(value: string): Date {
  if (!DAY_PATTERN.test(value)) throw new Error(`Invalid UTC day: ${value}`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || utcDay(parsed) !== value) {
    throw new Error(`Invalid UTC day: ${value}`);
  }
  return parsed;
}

export function buildDailyRemixObligations(
  activatedDay: string,
  throughDay: string,
  eightPackActivatedDay = activatedDay,
): DailyRemixObligation[] {
  const cursor = parseUtcDay(activatedDay);
  const end = parseUtcDay(throughDay);
  if (cursor > end) return [];
  const obligations: DailyRemixObligation[] = [];
  while (cursor <= end) {
    const day = utcDay(cursor);
    const slotsPerBrand = day >= eightPackActivatedDay ? 4 : 3;
    for (const brand of ["interviewcoder", "cluely"] as const) {
      for (let slot = 1; slot <= slotsPerBrand; slot += 1) {
        obligations.push({
          day,
          brand,
          slot,
          requestKey: `daily-remix:${day}:${brand}:${slot}`,
          hardAdRequired: brand === "cluely" && slot === 1,
          peterAssetId: brand === "cluely" ? "peter_cluely" : "peter_interviewcoder",
          stewieAssetId: slot % 2 === 0 ? "stewie_nano" : "stewie_clean",
        });
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return obligations;
}

export function nextDailyRemixRequestKey(
  obligation: DailyRemixObligation,
  jobs: WorkerJob[],
): string | null {
  const attempts = jobs.filter((job) => {
    const key = String(job.requestKey ?? "");
    return key === obligation.requestKey || key.startsWith(`${obligation.requestKey}:replacement:`);
  });
  if (attempts.length === 0) return obligation.requestKey;
  // COMPLETED is satisfied; QUEUED/PROCESSING/PAUSED is unfinished work that
  // must accumulate rather than spawn a duplicate. Unknown states fail safe.
  if (attempts.some((job) => !REPLACEABLE_TERMINAL_STATUSES.has(String(job.status).toUpperCase()))) {
    return null;
  }
  // Never replay a failed paid task. A replacement uses a new source and a
  // fresh idempotency key, mirroring the existing A3 replacement semantics.
  return `${obligation.requestKey}:replacement:${attempts.length}`;
}

function statePath(): string {
  const generatedDir = process.env.GENERATED_DIR?.trim() ||
    path.join(process.env.HOME ?? process.cwd(), "Movies", "InterviewPeterTool");
  return process.env.REMIX_DAILY_AUTOMATION_STATE_PATH?.trim() ||
    path.join(generatedDir, "history", "daily-remix-automation.json");
}

async function readState(today: string): Promise<DailyAutomationState> {
  try {
    const payload = JSON.parse(await readFile(statePath(), "utf8")) as Partial<DailyAutomationState>;
    const activatedDay = String(payload.activatedDay ?? "");
    if (![1, 2].includes(Number(payload.version)) || !DAY_PATTERN.test(activatedDay)) {
      throw new Error("invalid state");
    }
    const configuredEightPackDay = String(
      (payload as Partial<DailyAutomationState>).eightPackActivatedDay ?? "",
    );
    // A v1 state already covered historical 3+3 obligations. Upgrade only
    // today and forward; otherwise the new fourth slots would be backfilled
    // across every day since the old activation date.
    const eightPackActivatedDay = DAY_PATTERN.test(configuredEightPackDay)
      ? configuredEightPackDay
      : today;
    return {
      ...payload,
      version: 2,
      activatedDay,
      eightPackActivatedDay,
    } as DailyAutomationState;
  } catch {
    const configured = process.env.REMIX_DAILY_AUTOMATION_START_DATE?.trim();
    return {
      version: 2,
      activatedDay: configured && DAY_PATTERN.test(configured) ? configured : today,
      eightPackActivatedDay: today,
    };
  }
}

async function writeState(state: DailyAutomationState): Promise<void> {
  const target = statePath();
  await mkdir(path.dirname(target), { recursive: true });
  const staged = `${target}.${process.pid}.tmp`;
  await writeFile(staged, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o640 });
  await rename(staged, target);
}

async function acquireLock(): Promise<() => Promise<void>> {
  const lockPath = `${statePath()}.lock`;
  await mkdir(path.dirname(lockPath), { recursive: true });
  try {
    const handle = await open(lockPath, "wx", 0o640);
    await handle.writeFile(`${process.pid}\n`, "utf8");
    await handle.close();
  } catch {
    try {
      const ageMs = Date.now() - (await stat(lockPath)).mtimeMs;
      if (ageMs > 10 * 60_000) {
        await rm(lockPath, { force: true });
        return acquireLock();
      }
    } catch {
      // The lock disappeared between open/stat; let the next scheduler tick retry.
    }
    throw new Error("daily Remix reconciler is already running");
  }
  return async () => rm(lockPath, { force: true });
}

async function workerJson<T>(
  pathname: string,
  init: RequestInit = {},
): Promise<T> {
  const { baseUrl, proxyToken } = dailyRemixWorkerAccess();
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  headers.set("X-ParkourForge-Worker-Proxy", "1");
  headers.set("X-ParkourForge-Worker-Proxy-Token", proxyToken);
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({})) as T & { detail?: string };
  if (!response.ok) {
    throw new Error(payload.detail || `Worker request ${pathname} failed with ${response.status}`);
  }
  return payload;
}

export function dailyRemixWorkerAccess(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { baseUrl: string; proxyToken: string } {
  const baseUrl = (env.REMIX_DAILY_WORKER_BASE_URL?.trim() || "http://127.0.0.1:8789")
    .replace(/\/+$/, "");
  const proxyToken = env.WORKER_PROXY_TOKEN?.trim() || "";
  if (!proxyToken) {
    throw new Error("WORKER_PROXY_TOKEN is required for daily Remix worker access");
  }
  return { baseUrl, proxyToken };
}

function availableCluelyHardAd(ads: HardAd[]): HardAd | undefined {
  return ads.find((ad) => {
    const identity = `${ad.brand ?? ""} ${ad.label ?? ""}`.toLowerCase();
    return identity.includes("cluely") && ad.enabled === true && ad.health === "available";
  });
}

export function dailyRemixSourcePayload(source: RemixSource): Record<string, unknown> {
  return {
    ...source,
    selected: true,
    autoDiscovered: true,
  };
}

export function dailyRemixMasterPayload(
  obligation: DailyRemixObligation,
  source: RemixSource,
  hardAdId = "",
): Record<string, unknown> {
  return {
    sourceVideos: [dailyRemixSourcePayload(source)],
    selectedCharacterIds: [obligation.stewieAssetId, obligation.peterAssetId],
    subtitleTemplateId: "signal-yellow",
    subtitlePosition: "safe",
    variantCount: 1,
    variationStrategy: "balanced",
    projectMode: "growth",
    videoStyleId: "educational",
    scriptInputMode: "remix",
    hardAdId: obligation.hardAdRequired ? hardAdId : "",
    batchVariantTarget: 65,
    batchVariantCanary: 3,
    requestKey: obligation.requestKey,
    companyId: obligation.brand,
    batchDayKey: obligation.day,
  };
}

export function dailyRemixGoalSnapshot(
  day: string,
  packs: DailyRemixPack[],
): DailyRemixGoalSnapshot {
  const current = packs.filter((pack) => String(pack.day ?? "") === day);
  const readyPacks = current.filter((pack) => pack.ready === true).length;
  const blockedPacks = current.filter((pack) => pack.status === "blocked").length;
  const completedVideos = current.reduce(
    (total, pack) => total + Math.min(Number(pack.target ?? 65), Number(pack.completed ?? 0)),
    0,
  );
  const missingPacks = Math.max(0, 8 - current.length);
  const successDeficit = current.reduce(
    (total, pack) => total + Math.max(0, Number(pack.successDeficit ?? 0)),
    0,
  ) + missingPacks * 65;
  return {
    day,
    targetPacks: 8,
    targetVideos: 520,
    trackedPacks: current.length,
    readyPacks,
    blockedPacks,
    completedVideos,
    successDeficit,
    missingPacks,
    status: readyPacks >= 8
      ? "complete"
      : blockedPacks > 0 || missingPacks > 0
        ? "at_risk"
        : "in_progress",
  };
}

export function dailyRemixAdmissionCapacity(
  jobs: WorkerJob[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): DailyRemixAdmissionCapacity {
  const active = jobs.filter((job) => ACTIVE_STATUSES.has(String(job.status).toUpperCase()));
  const activeMasters = active.filter((job) => !String(job.parentJobId ?? "").trim()).length;
  const activeVariants = active.length - activeMasters;
  const maxActiveMasters = Math.max(1, Number(env.REMIX_DAILY_MAX_ACTIVE_MASTERS ?? 2));
  const maxActiveVariants = Math.max(3, Number(env.REMIX_DAILY_MAX_ACTIVE_VARIANTS ?? 130));
  const maxCreates = Math.max(1, Number(env.REMIX_DAILY_MAX_CREATES_PER_RUN ?? 2));
  const masterSlots = Math.max(0, maxActiveMasters - activeMasters);
  const variantBacklogFull = activeVariants >= maxActiveVariants;
  return {
    activeMasters,
    activeVariants,
    maxActiveMasters,
    maxActiveVariants,
    createSlots: variantBacklogFull ? 0 : Math.min(maxCreates, masterSlots),
    ...(variantBacklogFull
      ? { heldReason: "variant_backlog" as const }
      : masterSlots <= 0
        ? { heldReason: "master_capacity" as const }
        : {}),
  };
}

export async function reconcileDailyRemixAutomation(now = new Date()): Promise<DailyRemixReconcileSummary> {
  const enabled = ["1", "true", "yes", "on"].includes(
    String(process.env.REMIX_DAILY_AUTOMATION_ENABLED ?? "").trim().toLowerCase(),
  );
  if (!enabled) return { enabled: false, heldReason: "disabled", due: 0, existing: 0, created: [], hardAdBlocked: [], sourceBlocked: 0, fanoutReconciled: [], fanoutReconcileFailed: [] };

  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireLock();
  } catch {
    return { enabled: true, heldReason: "locked", due: 0, existing: 0, created: [], hardAdBlocked: [], sourceBlocked: 0, fanoutReconciled: [], fanoutReconcileFailed: [] };
  }

  const today = utcDay(now);
  const state = await readState(today);
  const minIntervalSec = Math.max(60, Number(process.env.REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC ?? 300));
  if (state.lastAttemptAt && now.getTime() - new Date(state.lastAttemptAt).getTime() < minIntervalSec * 1000) {
    await release();
    return { enabled: true, heldReason: "interval", activatedDay: state.activatedDay, due: 0, existing: 0, created: [], hardAdBlocked: [], sourceBlocked: 0, fanoutReconciled: [], fanoutReconcileFailed: [] };
  }

  state.lastAttemptAt = now.toISOString();
  await writeState(state);
  try {
    const obligations = buildDailyRemixObligations(
      state.activatedDay,
      today,
      state.eightPackActivatedDay,
    );
    const [daily, bootstrap, sourcesResponse, adsResponse] = await Promise.all([
      workerJson<{ jobs: WorkerJob[] }>(`/api/remix/daily/jobs?startDay=${encodeURIComponent(state.activatedDay)}`),
      workerJson<{ jobs: WorkerJob[] }>("/api/bootstrap"),
      workerJson<{ sources: RemixSource[] }>("/api/remix/sources?limit=100&autoRefresh=true"),
      workerJson<{ hardAds: HardAd[] }>("/api/hard-ads"),
    ]);
    const capacity = dailyRemixAdmissionCapacity(bootstrap.jobs);
    let remainingCapacity = capacity.createSlots;
    const availableSources = [...(sourcesResponse.sources ?? [])];
    const cluelyAd = availableCluelyHardAd(adsResponse.hardAds ?? []);
    const created: string[] = [];
    const hardAdBlocked: string[] = [];
    let sourceBlocked = 0;
    let covered = 0;
    const fanoutReconciled: string[] = [];
    const fanoutReconcileFailed: string[] = [];

    // Completion normally promotes the third successful canary immediately.
    // This tick is the durable backstop for worker failure, process restart,
    // or a completion callback lost between the DB commit and promotion.
    for (const master of daily.jobs) {
      if (
        String(master.status).toUpperCase() !== "COMPLETED"
        || Number(master.batchVariantTarget ?? 0) <= 0
        || Number(master.batchVariantCanary ?? 0) <= 0
        || master.fanoutState === "ready"
      ) continue;
      try {
        await workerJson(`/api/jobs/${encodeURIComponent(master.id)}/reconcile-fanout`, { method: "POST" });
        fanoutReconciled.push(master.id);
      } catch {
        fanoutReconcileFailed.push(master.id);
      }
    }

    for (const obligation of obligations) {
      const requestKey = nextDailyRemixRequestKey(obligation, daily.jobs);
      if (requestKey === null) {
        covered += 1;
        continue;
      }
      if (remainingCapacity <= 0) continue;
      if (obligation.hardAdRequired && !cluelyAd) {
        hardAdBlocked.push(requestKey);
        continue;
      }
      const source = availableSources.shift();
      if (!source) {
        sourceBlocked += 1;
        break;
      }
      const result = await workerJson<{ created?: boolean; jobs?: WorkerJob[] }>("/api/jobs", {
        method: "POST",
        body: JSON.stringify(dailyRemixMasterPayload(
          { ...obligation, requestKey },
          source,
          cluelyAd?.id ?? "",
        )),
      });
      if (result.created !== false) created.push(requestKey);
      daily.jobs.push(...(result.jobs ?? []).filter((job) => String(job.requestKey ?? "") === requestKey));
      covered += 1;
      remainingCapacity -= 1;
    }

    let goal: DailyRemixGoalSnapshot | undefined;
    try {
      const packResponse = await workerJson<{ packs?: DailyRemixPack[] }>(
        `/api/remix/daily/packs?startDay=${encodeURIComponent(today)}`,
      );
      goal = dailyRemixGoalSnapshot(today, packResponse.packs ?? []);
    } catch {
      // Goal telemetry must never stop admission; the next tick retries.
    }
    const summary: DailyRemixReconcileSummary = {
      enabled: true,
      activatedDay: state.activatedDay,
      due: obligations.length,
      existing: covered,
      created,
      hardAdBlocked,
      sourceBlocked,
      fanoutReconciled,
      fanoutReconcileFailed,
      goal,
      capacity,
    };
    state.lastSuccessAt = new Date().toISOString();
    state.lastError = undefined;
    state.lastSummary = summary;
    await writeState(state);
    return summary;
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    await writeState(state);
    throw error;
  } finally {
    await release();
  }
}
