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
  variant?: string;
  enabled?: boolean;
  health?: string;
};

type RemixSourceCatalogResponse = {
  ok?: boolean;
  sources?: RemixSource[];
  refreshing?: boolean;
  started?: boolean;
  catalogStale?: boolean;
};

export type DailyRemixFanoutReconcilePayload = {
  ok?: boolean;
  skipped?: boolean;
  stage?: string | null;
  reason?: unknown;
  count?: number;
};

export type DailyRemixFanoutReconcileError = {
  jobId: string;
  stage: string;
  reason: string;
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
  reservedVariants: number;
  variantCapacityUsed: number;
  availableVariantCapacity: number;
  maxActiveMasters: number;
  maxActiveVariants: number;
  createSlots: number;
  heldReason?: "master_capacity" | "variant_backlog";
};

export type DailyRemixAutomationState = {
  // Keep the persisted envelope at v1 so the immediately previous release can
  // read it after a rollback. eightPackActivatedDay is an additive v1 field.
  version: 1;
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
  fanoutReconcileErrors?: DailyRemixFanoutReconcileError[];
  sourceRefreshRequested?: boolean;
  sourceRefreshStarted?: boolean;
  sourceRefreshInProgress?: boolean;
  sourceRefreshError?: string;
  goalTelemetryError?: string;
  atRiskReasons?: string[];
  goal?: DailyRemixGoalSnapshot;
  capacity?: DailyRemixAdmissionCapacity;
};

const ACTIVE_STATUSES = new Set(["QUEUED", "PROCESSING"]);
const REPLACEABLE_TERMINAL_STATUSES = new Set(["FAILED", "CANCELLED"]);
const FANOUT_RESERVATION_RELEASE_STATES = new Set(["blocked", "complete", "ready"]);
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const DAILY_REMIX_VARIANT_TARGET = 65;
export const REVIEWED_CLUELY_HARD_AD_ID = "ad_cluely_v1";
export const REVIEWED_CLUELY_HARD_AD_VARIANT = "official-product-broll-v1";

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

function recordValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function optionalIsoTimestamp(
  payload: Record<string, unknown>,
  key: "lastAttemptAt" | "lastSuccessAt",
): string | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  const parsed = typeof value === "string" ? new Date(value) : null;
  if (
    !parsed
    || !Number.isFinite(parsed.getTime())
    || parsed.toISOString() !== value
  ) {
    throw new Error(`Invalid daily Remix state ${key}`);
  }
  return value;
}

export function parseDailyRemixAutomationState(
  rawState: unknown,
  today: string,
): DailyRemixAutomationState {
  parseUtcDay(today);
  const payload = recordValue(rawState);
  if (!payload) throw new Error("Invalid daily Remix state: expected an object");
  if (payload.version !== 1 && payload.version !== 2) {
    throw new Error(`Unsupported daily Remix state version: ${String(payload.version)}`);
  }
  if (typeof payload.activatedDay !== "string") {
    throw new Error("Invalid daily Remix state activatedDay");
  }
  parseUtcDay(payload.activatedDay);

  let eightPackActivatedDay: string;
  if (payload.eightPackActivatedDay === undefined && payload.version === 1) {
    // A legacy v1 state represented the historical 3+3 contract. Start the
    // two new slots today rather than manufacturing a historical debt.
    eightPackActivatedDay = today;
  } else if (typeof payload.eightPackActivatedDay === "string") {
    parseUtcDay(payload.eightPackActivatedDay);
    eightPackActivatedDay = payload.eightPackActivatedDay;
  } else {
    throw new Error("Invalid daily Remix state eightPackActivatedDay");
  }

  const lastError = payload.lastError;
  if (lastError !== undefined && typeof lastError !== "string") {
    throw new Error("Invalid daily Remix state lastError");
  }
  const lastSummary = payload.lastSummary;
  if (lastSummary !== undefined && !recordValue(lastSummary)) {
    throw new Error("Invalid daily Remix state lastSummary");
  }
  return {
    version: 1,
    activatedDay: payload.activatedDay,
    eightPackActivatedDay,
    lastAttemptAt: optionalIsoTimestamp(payload, "lastAttemptAt"),
    lastSuccessAt: optionalIsoTimestamp(payload, "lastSuccessAt"),
    ...(lastError === undefined ? {} : { lastError }),
    ...(lastSummary === undefined ? {} : { lastSummary: lastSummary as Record<string, unknown> }),
  };
}

export function dailyRemixPositiveIntegerEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  const normalized = raw.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new Error(`${name} must be a finite positive integer`);
  }
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a finite positive integer`);
  }
  return value;
}

export function buildDailyRemixObligations(
  activatedDay: string,
  throughDay: string,
  eightPackActivatedDay = activatedDay,
): DailyRemixObligation[] {
  const cursor = parseUtcDay(activatedDay);
  const end = parseUtcDay(throughDay);
  parseUtcDay(eightPackActivatedDay);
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

function newState(today: string): DailyRemixAutomationState {
  parseUtcDay(today);
  const configured = process.env.REMIX_DAILY_AUTOMATION_START_DATE;
  const activatedDay = configured === undefined ? today : configured.trim();
  parseUtcDay(activatedDay);
  return {
    version: 1,
    activatedDay,
    eightPackActivatedDay: today,
  };
}

async function readState(today: string): Promise<DailyRemixAutomationState> {
  let serialized: string;
  try {
    serialized = await readFile(statePath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return newState(today);
    }
    throw error;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(serialized);
  } catch (error) {
    throw new Error(`Daily Remix state is corrupt at ${statePath()}`, { cause: error });
  }
  return parseDailyRemixAutomationState(payload, today);
}

async function writeState(state: DailyRemixAutomationState): Promise<void> {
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
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
      throw error;
    }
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

export function availableReviewedCluelyHardAd(ads: HardAd[]): HardAd | undefined {
  return ads.find((ad) => (
    ad.id === REVIEWED_CLUELY_HARD_AD_ID
    && String(ad.brand ?? "").trim().toLowerCase() === "cluely"
    && ad.variant === REVIEWED_CLUELY_HARD_AD_VARIANT
    && ad.enabled === true
    && ad.health === "available"
  ));
}

export function dailyRemixSourcesNeedRefresh(response: RemixSourceCatalogResponse): boolean {
  return response.catalogStale === true
    || !Array.isArray(response.sources)
    || response.sources.length === 0;
}

function printableReason(reason: unknown, fallback: string): string {
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  if (reason === undefined || reason === null) return fallback;
  try {
    return JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

export function dailyRemixFanoutReconcileError(
  jobId: string,
  payload: DailyRemixFanoutReconcilePayload,
): DailyRemixFanoutReconcileError | undefined {
  if (payload.ok === true) return undefined;
  return {
    jobId,
    stage: String(payload.stage ?? "unknown"),
    reason: printableReason(payload.reason, "fan-out reconcile returned ok != true"),
  };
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
  if (obligation.hardAdRequired && hardAdId !== REVIEWED_CLUELY_HARD_AD_ID) {
    throw new Error(
      `Daily Cluely hard-ad slot requires reviewed asset ${REVIEWED_CLUELY_HARD_AD_ID}`,
    );
  }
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
    batchVariantTarget: DAILY_REMIX_VARIANT_TARGET,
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
  declaredMasters: WorkerJob[] = [],
): DailyRemixAdmissionCapacity {
  const active = jobs.filter((job) => ACTIVE_STATUSES.has(String(job.status).toUpperCase()));
  const activeMasters = active.filter((job) => !String(job.parentJobId ?? "").trim()).length;
  const activeVariants = active.length - activeMasters;
  const maxActiveMasters = dailyRemixPositiveIntegerEnv(
    env,
    "REMIX_DAILY_MAX_ACTIVE_MASTERS",
    2,
  );
  const maxActiveVariants = dailyRemixPositiveIntegerEnv(
    env,
    "REMIX_DAILY_MAX_ACTIVE_VARIANTS",
    130,
  );
  const maxCreates = dailyRemixPositiveIntegerEnv(
    env,
    "REMIX_DAILY_MAX_CREATES_PER_RUN",
    2,
  );
  const activeChildrenByMaster = new Map<string, number>();
  for (const job of active) {
    const parentJobId = String(job.parentJobId ?? "").trim();
    if (!parentJobId) continue;
    activeChildrenByMaster.set(parentJobId, (activeChildrenByMaster.get(parentJobId) ?? 0) + 1);
  }
  const uniqueMasters = new Map(
    declaredMasters
      .filter((master) => !String(master.parentJobId ?? "").trim())
      .map((master) => [master.id, master]),
  );
  let reservedVariants = 0;
  for (const master of uniqueMasters.values()) {
    const status = String(master.status).toUpperCase();
    const fanoutState = String(master.fanoutState ?? "").trim().toLowerCase();
    if (
      REPLACEABLE_TERMINAL_STATUSES.has(status)
      || FANOUT_RESERVATION_RELEASE_STATES.has(fanoutState)
    ) continue;
    const rawTarget = master.batchVariantTarget;
    if (rawTarget === undefined || rawTarget === null || Number(rawTarget) === 0) continue;
    const target = Number(rawTarget);
    if (!Number.isSafeInteger(target) || target <= 0) {
      throw new Error(`Invalid batchVariantTarget for daily Remix master ${master.id}`);
    }
    reservedVariants += Math.max(0, target - (activeChildrenByMaster.get(master.id) ?? 0));
  }
  const variantCapacityUsed = activeVariants + reservedVariants;
  const availableVariantCapacity = Math.max(0, maxActiveVariants - variantCapacityUsed);
  const masterSlots = Math.max(0, maxActiveMasters - activeMasters);
  const variantPackSlots = Math.floor(availableVariantCapacity / DAILY_REMIX_VARIANT_TARGET);
  const createSlots = Math.min(maxCreates, masterSlots, variantPackSlots);
  const variantBacklogFull = variantPackSlots <= 0;
  return {
    activeMasters,
    activeVariants,
    reservedVariants,
    variantCapacityUsed,
    availableVariantCapacity,
    maxActiveMasters,
    maxActiveVariants,
    createSlots,
    ...(variantBacklogFull
      ? { heldReason: "variant_backlog" as const }
      : masterSlots <= 0
        ? { heldReason: "master_capacity" as const }
        : {}),
  };
}

function mergeDailyMasterSnapshots(
  dailyMasters: WorkerJob[],
  bootstrapJobs: WorkerJob[],
): WorkerJob[] {
  const bootstrapById = new Map(bootstrapJobs.map((job) => [job.id, job]));
  return dailyMasters.map((master) => ({
    ...master,
    ...(bootstrapById.get(master.id) ?? {}),
  }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptySummary(
  enabled: boolean,
  heldReason: string,
  activatedDay?: string,
): DailyRemixReconcileSummary {
  return {
    enabled,
    heldReason,
    activatedDay,
    due: 0,
    existing: 0,
    created: [],
    hardAdBlocked: [],
    sourceBlocked: 0,
    fanoutReconciled: [],
    fanoutReconcileFailed: [],
  };
}

export async function reconcileDailyRemixAutomation(now = new Date()): Promise<DailyRemixReconcileSummary> {
  const enabled = ["1", "true", "yes", "on"].includes(
    String(process.env.REMIX_DAILY_AUTOMATION_ENABLED ?? "").trim().toLowerCase(),
  );
  if (!enabled) return emptySummary(false, "disabled");

  let release: () => Promise<void>;
  try {
    release = await acquireLock();
  } catch (error) {
    if (error instanceof Error && error.message === "daily Remix reconciler is already running") {
      return emptySummary(true, "locked");
    }
    throw error;
  }

  let state: DailyRemixAutomationState | undefined;
  try {
    const today = utcDay(now);
    state = await readState(today);
    // Persist schema normalization before an interval hold so a rollback can
    // never encounter a still-v2 file during this otherwise idle window.
    await writeState(state);
    const minIntervalSec = Math.max(60, dailyRemixPositiveIntegerEnv(
      process.env,
      "REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC",
      300,
    ));
    if (
      state.lastAttemptAt
      && now.getTime() - new Date(state.lastAttemptAt).getTime() < minIntervalSec * 1000
    ) {
      return emptySummary(true, "interval", state.activatedDay);
    }

    // Validate every capacity knob before any Worker request (including a
    // potentially paid source refresh). Invalid limits fail closed.
    dailyRemixAdmissionCapacity([], process.env, []);

    state.lastAttemptAt = now.toISOString();
    await writeState(state);
    const obligations = buildDailyRemixObligations(
      state.activatedDay,
      today,
      state.eightPackActivatedDay,
    );
    const [daily, initialBootstrap, initialSourcesResponse, adsResponse] = await Promise.all([
      workerJson<{ jobs: WorkerJob[] }>(`/api/remix/daily/jobs?startDay=${encodeURIComponent(state.activatedDay)}`),
      workerJson<{ jobs: WorkerJob[] }>("/api/bootstrap"),
      workerJson<RemixSourceCatalogResponse>("/api/remix/sources?limit=100"),
      workerJson<{ hardAds: HardAd[] }>("/api/hard-ads"),
    ]);
    let bootstrapJobs = [...(initialBootstrap.jobs ?? [])];
    let dailyMasters = mergeDailyMasterSnapshots(daily.jobs ?? [], bootstrapJobs);

    let sourcesResponse = initialSourcesResponse;
    let sourceRefreshRequested = false;
    let sourceRefreshStarted = false;
    let sourceRefreshInProgress = false;
    let sourceRefreshError: string | undefined;
    if (sourcesResponse.ok !== true) {
      throw new Error("Remix source catalog returned ok != true");
    }
    if (dailyRemixSourcesNeedRefresh(sourcesResponse)) {
      sourceRefreshRequested = true;
      try {
        const refreshed = await workerJson<RemixSourceCatalogResponse>(
          "/api/remix/sources/refresh?limit=100",
          { method: "POST" },
        );
        if (refreshed.ok !== true) {
          throw new Error("Remix source refresh returned ok != true");
        }
        sourceRefreshStarted = refreshed.started === true;
        sourceRefreshInProgress = refreshed.refreshing === true;
        sourcesResponse = {
          ...sourcesResponse,
          ...refreshed,
          sources: Array.isArray(refreshed.sources)
            ? refreshed.sources
            : sourcesResponse.sources,
        };
      } catch (error) {
        sourceRefreshError = errorMessage(error);
      }
    }

    const created: string[] = [];
    const hardAdBlocked: string[] = [];
    let sourceBlocked = 0;
    let covered = 0;
    const fanoutReconciled: string[] = [];
    const fanoutReconcileFailed: string[] = [];
    const fanoutReconcileErrors: DailyRemixFanoutReconcileError[] = [];
    let fanoutCapacityReloadFailed = false;
    const recordFanoutFailure = (failure: DailyRemixFanoutReconcileError): void => {
      if (!fanoutReconcileFailed.includes(failure.jobId)) {
        fanoutReconcileFailed.push(failure.jobId);
      }
      fanoutReconcileErrors.push(failure);
    };

    // Completion normally promotes the third successful canary immediately.
    // This tick is the durable backstop for worker failure, process restart,
    // or a completion callback lost between the DB commit and promotion.
    for (const initialMaster of dailyMasters) {
      const master = dailyMasters.find((candidate) => candidate.id === initialMaster.id)
        ?? initialMaster;
      const fanoutState = String(master.fanoutState ?? "").trim().toLowerCase();
      if (
        String(master.status).toUpperCase() !== "COMPLETED"
        || Number(master.batchVariantTarget ?? 0) <= 0
        || Number(master.batchVariantCanary ?? 0) <= 0
        || FANOUT_RESERVATION_RELEASE_STATES.has(fanoutState)
      ) continue;

      const beforeFanout = dailyRemixAdmissionCapacity(
        bootstrapJobs,
        process.env,
        dailyMasters,
      );
      if (beforeFanout.variantCapacityUsed > beforeFanout.maxActiveVariants) {
        const failure = {
          jobId: master.id,
          stage: "variant_capacity",
          reason: `reserved variant capacity ${beforeFanout.variantCapacityUsed}/${beforeFanout.maxActiveVariants}`,
        };
        recordFanoutFailure(failure);
        continue;
      }

      let responsePayload: DailyRemixFanoutReconcilePayload | undefined;
      try {
        responsePayload = await workerJson<DailyRemixFanoutReconcilePayload>(
          `/api/jobs/${encodeURIComponent(master.id)}/reconcile-fanout`,
          { method: "POST" },
        );
        const logicalFailure = dailyRemixFanoutReconcileError(master.id, responsePayload);
        if (logicalFailure) {
          recordFanoutFailure(logicalFailure);
        } else {
          fanoutReconciled.push(master.id);
        }
        const responseStage = String(responsePayload.stage ?? "").trim().toLowerCase();
        if (["blocked", "canary", "complete", "fanout", "ready"].includes(responseStage)) {
          master.fanoutState = responseStage;
        }
      } catch (error) {
        recordFanoutFailure({
          jobId: master.id,
          stage: "transport",
          reason: errorMessage(error),
        });
      }

      // A fan-out request may have committed even when its HTTP response was
      // lost. Re-read the authoritative active set before considering another
      // lineage; stale arithmetic here could release two 62-job waves at once.
      try {
        const [refreshedBootstrap, refreshedDaily] = await Promise.all([
          workerJson<{ jobs: WorkerJob[] }>("/api/bootstrap"),
          workerJson<{ jobs: WorkerJob[] }>(
            `/api/remix/daily/jobs?startDay=${encodeURIComponent(state.activatedDay)}`,
          ),
        ]);
        bootstrapJobs = [...(refreshedBootstrap.jobs ?? [])];
        dailyMasters = mergeDailyMasterSnapshots(refreshedDaily.jobs ?? dailyMasters, bootstrapJobs);
      } catch (error) {
        fanoutCapacityReloadFailed = true;
        recordFanoutFailure({
          jobId: master.id,
          stage: "capacity_reload",
          reason: errorMessage(error),
        });
        break;
      }
    }

    const capacity = dailyRemixAdmissionCapacity(
      bootstrapJobs,
      process.env,
      dailyMasters,
    );
    let remainingCapacity = fanoutCapacityReloadFailed ? 0 : capacity.createSlots;
    const availableSources = Array.isArray(sourcesResponse.sources)
      ? [...sourcesResponse.sources]
      : [];
    const cluelyAd = availableReviewedCluelyHardAd(adsResponse.hardAds ?? []);

    for (const obligation of obligations) {
      const requestKey = nextDailyRemixRequestKey(obligation, dailyMasters);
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
      dailyMasters.push(...(result.jobs ?? []).filter(
        (job) => String(job.requestKey ?? "") === requestKey,
      ));
      covered += 1;
      remainingCapacity -= 1;
    }

    let goal: DailyRemixGoalSnapshot | undefined;
    let goalTelemetryError: string | undefined;
    try {
      const packResponse = await workerJson<{ packs?: DailyRemixPack[] }>(
        `/api/remix/daily/packs?startDay=${encodeURIComponent(today)}`,
      );
      goal = dailyRemixGoalSnapshot(today, packResponse.packs ?? []);
    } catch (error) {
      goalTelemetryError = errorMessage(error);
    }
    const atRiskReasons = [
      ...fanoutReconcileErrors.map((failure) => (
        `fanout:${failure.jobId}:${failure.stage}:${failure.reason}`
      )),
      ...(sourceRefreshError ? [`source_refresh:${sourceRefreshError}`] : []),
      ...(goalTelemetryError ? [`goal_telemetry:${goalTelemetryError}`] : []),
      ...(hardAdBlocked.length > 0 ? ["reviewed_cluely_hard_ad_unavailable"] : []),
      ...(sourceBlocked > 0 ? ["source_catalog_empty"] : []),
    ];
    if (goal && atRiskReasons.length > 0) {
      goal = { ...goal, status: "at_risk" };
    }
    const summary: DailyRemixReconcileSummary = {
      enabled: true,
      ...(fanoutCapacityReloadFailed
        ? { heldReason: "fanout_capacity_reload" }
        : capacity.createSlots === 0 && covered < obligations.length && capacity.heldReason
          ? { heldReason: capacity.heldReason }
          : {}),
      activatedDay: state.activatedDay,
      due: obligations.length,
      existing: covered,
      created,
      hardAdBlocked,
      sourceBlocked,
      fanoutReconciled,
      fanoutReconcileFailed,
      ...(fanoutReconcileErrors.length > 0 ? { fanoutReconcileErrors } : {}),
      ...(sourceRefreshRequested ? { sourceRefreshRequested: true } : {}),
      ...(sourceRefreshRequested ? { sourceRefreshStarted } : {}),
      ...(sourceRefreshRequested ? { sourceRefreshInProgress } : {}),
      ...(sourceRefreshError ? { sourceRefreshError } : {}),
      ...(goalTelemetryError ? { goalTelemetryError } : {}),
      ...(atRiskReasons.length > 0 ? { atRiskReasons } : {}),
      goal,
      capacity,
    };
    state.lastSuccessAt = new Date().toISOString();
    state.lastError = atRiskReasons.length > 0 ? atRiskReasons.join("; ") : undefined;
    state.lastSummary = summary;
    await writeState(state);
    return summary;
  } catch (error) {
    if (state) {
      state.lastError = errorMessage(error);
      try {
        await writeState(state);
      } catch (stateError) {
        throw new AggregateError(
          [error, stateError],
          `Daily Remix reconcile failed and state could not record the error: ${errorMessage(error)}`,
        );
      }
    }
    throw error;
  } finally {
    await release();
  }
}
