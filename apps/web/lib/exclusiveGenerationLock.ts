import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";

const DEFAULT_STALE_MS = 45 * 60_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
const MIN_HEARTBEAT_MS = 25;
const RELEASE_GUARD_RETRIES = 20;
const SAFE_SCOPED_VARIANT_ID = /^[a-z0-9][a-z0-9-]*$/;

type GenerationLockResult = {
  acquired: boolean;
  release: () => Promise<void>;
};

type GenerationLockOwner = {
  version: 1;
  token: string;
  pid: number;
  hostname: string;
  createdAt: string;
  bootId?: string;
  processStartTicks?: string;
};

type InodeSnapshot = {
  device: number;
  inode: number;
};

type GenerationLockSnapshot = InodeSnapshot & {
  heartbeatDevice: number;
  heartbeatInode: number;
  heartbeatAtMs: number;
  owner: GenerationLockOwner;
};

function isFsError(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error &&
    (error as { code?: unknown }).code === code);
}

async function inodeSnapshot(target: string): Promise<InodeSnapshot> {
  const info = await stat(target);
  return { device: info.dev, inode: info.ino };
}

function parseProcStartTicks(raw: string, expectedPid: number): string {
  // /proc/<pid>/stat field 2 is a parenthesized command and may itself contain
  // spaces or parentheses. Split only after its final closing parenthesis;
  // starttime is field 22, therefore index 19 when field 3 starts the suffix.
  const firstSpace = raw.indexOf(" ");
  const commandEnd = raw.lastIndexOf(")");
  const pid = Number(raw.slice(0, firstSpace));
  const suffix = commandEnd >= 0 ? raw.slice(commandEnd + 1).trim().split(/\s+/) : [];
  const startTicks = suffix[19];
  if (pid !== expectedPid || !startTicks || !/^\d+$/.test(startTicks)) {
    throw new Error(`Could not validate Linux process identity for pid ${expectedPid}.`);
  }
  return startTicks;
}

async function linuxBootId(): Promise<string> {
  const value = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
  if (!/^[a-f0-9-]{16,64}$/i.test(value)) {
    throw new Error("Linux boot id is missing or malformed.");
  }
  return value;
}

async function linuxProcessStartTicks(pid: number): Promise<string> {
  const raw = await readFile(`/proc/${pid}/stat`, "utf8");
  return parseProcStartTicks(raw, pid);
}

async function currentGenerationLockOwner(token: string): Promise<GenerationLockOwner> {
  const owner: GenerationLockOwner = {
    version: 1,
    token,
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
  };
  if (process.platform === "linux") {
    owner.bootId = await linuxBootId();
    owner.processStartTicks = await linuxProcessStartTicks(process.pid);
  }
  return owner;
}

function parseGenerationLockOwner(raw: string): GenerationLockOwner {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error("Generation lock owner receipt is not valid JSON.", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Generation lock owner receipt is not an object.");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "version",
    "token",
    "pid",
    "hostname",
    "createdAt",
    "bootId",
    "processStartTicks",
  ]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) {
    throw new Error("Generation lock owner receipt contains unsupported fields.");
  }
  if (
    record.version !== 1 ||
    typeof record.token !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(record.token) ||
    !Number.isInteger(record.pid) ||
    (record.pid as number) < 1 ||
    typeof record.hostname !== "string" ||
    !record.hostname.trim() ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt)) ||
    (record.bootId !== undefined && (
      typeof record.bootId !== "string" || !/^[a-f0-9-]{16,64}$/i.test(record.bootId)
    )) ||
    (record.processStartTicks !== undefined && (
      typeof record.processStartTicks !== "string" || !/^\d+$/.test(record.processStartTicks)
    )) ||
    (record.bootId === undefined) !== (record.processStartTicks === undefined)
  ) {
    throw new Error("Generation lock owner receipt is malformed.");
  }
  return record as GenerationLockOwner;
}

async function generationLockSnapshot(lockDir: string): Promise<GenerationLockSnapshot> {
  const [lockInfo, heartbeatInfo, ownerRaw] = await Promise.all([
    stat(lockDir),
    stat(path.join(lockDir, "heartbeat")),
    readFile(path.join(lockDir, "owner"), "utf8"),
  ]);
  if (!heartbeatInfo.isFile()) {
    throw new Error("Generation lock heartbeat is not a regular file.");
  }
  return {
    device: lockInfo.dev,
    inode: lockInfo.ino,
    heartbeatDevice: heartbeatInfo.dev,
    heartbeatInode: heartbeatInfo.ino,
    heartbeatAtMs: heartbeatInfo.mtimeMs,
    owner: parseGenerationLockOwner(ownerRaw),
  };
}

async function exactGenerationLockOwnerIsActive(owner: GenerationLockOwner): Promise<boolean> {
  if (owner.hostname !== os.hostname()) {
    throw new Error("Generation lock belongs to another host; stale takeover is unsafe.");
  }
  if (process.platform === "linux") {
    if (!owner.bootId || !owner.processStartTicks) {
      throw new Error("Generation lock has no exact Linux process identity.");
    }
    const currentBootId = await linuxBootId();
    if (currentBootId !== owner.bootId) return false;
    try {
      return await linuxProcessStartTicks(owner.pid) === owner.processStartTicks;
    } catch (error) {
      if (isFsError(error, "ENOENT")) return false;
      throw new Error("Could not verify the generation lock owner's Linux process identity.", {
        cause: error,
      });
    }
  }

  // Non-Linux hosts have no portable process start-time identity. A live PID
  // therefore blocks takeover, while PID reuse only causes a safe lock leak
  // (false-live), never overlapping paid work.
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    if (isFsError(error, "ESRCH")) return false;
    if (isFsError(error, "EPERM")) return true;
    throw new Error("Could not verify the generation lock owner's process.", { cause: error });
  }
}

/**
 * Serialize create, stale takeover, and release for one variant. The guard is
 * deliberately fail-closed if a process dies while holding it: automatically
 * stealing the arbitration guard would recreate the same check/rename race it
 * exists to prevent.
 */
async function acquireGenerationLockGuard(
  lockDir: string,
  retries = 0,
): Promise<(() => Promise<void>) | null> {
  const guardDir = `${lockDir}.guard`;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await mkdir(guardDir);
      const owned = await inodeSnapshot(guardDir);
      return async () => {
        const current = await inodeSnapshot(guardDir).catch(() => null);
        if (current?.device === owned.device && current.inode === owned.inode) {
          await rm(guardDir, { recursive: true, force: true });
        }
      };
    } catch (error) {
      if (!isFsError(error, "EEXIST")) throw error;
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return null;
}

/** Variant-scoped paid-work lock. An SSE disconnect can leave the server
 * working after the client has gone away; a second POST must see IN_PROGRESS
 * instead of starting TTS and AI again. */
export async function acquireExclusiveGenerationLock(params: {
  scopedVariantId: string;
  rootDir?: string;
  staleMs?: number;
  /** Test/diagnostic override; production callers use the bounded default. */
  heartbeatMs?: number;
}): Promise<GenerationLockResult> {
  if (!SAFE_SCOPED_VARIANT_ID.test(params.scopedVariantId)) {
    throw new Error("Invalid company-scoped variant id for generation lock.");
  }
  const root = params.rootDir ?? path.join(GENERATED_HISTORY_DIR, "exclusive-generation-locks");
  const lockDir = path.join(root, `${params.scopedVariantId}.lock`);
  const ownerToken = randomUUID();
  const owner = await currentGenerationLockOwner(ownerToken);
  const ownerReceipt = JSON.stringify(owner);
  const staleMs = Math.max(60_000, params.staleMs ?? DEFAULT_STALE_MS);
  const maxHeartbeatMs = Math.max(MIN_HEARTBEAT_MS, Math.floor(staleMs / 3));
  const heartbeatMs = Math.max(
    MIN_HEARTBEAT_MS,
    Math.min(maxHeartbeatMs, params.heartbeatMs ?? Math.min(DEFAULT_HEARTBEAT_MS, maxHeartbeatMs)),
  );
  await mkdir(root, { recursive: true });

  const releaseGuard = await acquireGenerationLockGuard(lockDir);
  if (!releaseGuard) {
    return { acquired: false, release: async () => undefined };
  }

  let ownedHeartbeat: Awaited<ReturnType<typeof open>> | undefined;
  const create = async (): Promise<boolean> => {
    try {
      await mkdir(lockDir);
    } catch (error) {
      if (isFsError(error, "EEXIST")) return false;
      throw error;
    }
    let heartbeat: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await writeFile(path.join(lockDir, "owner"), ownerReceipt, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      heartbeat = await open(path.join(lockDir, "heartbeat"), "wx+", 0o600);
      await heartbeat.writeFile(`${ownerToken}\n`, "utf8");
      await heartbeat.sync();
      ownedHeartbeat = heartbeat;
      return true;
    } catch (error) {
      await heartbeat?.close().catch(() => undefined);
      // The per-variant guard prevents another owner from appearing inside a
      // directory whose receipt or heartbeat failed to initialize.
      await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  };

  let acquired = false;
  try {
    acquired = await create();
    if (!acquired) {
      const before = await generationLockSnapshot(lockDir).catch((error: unknown) => {
        if (isFsError(error, "ENOENT")) return null;
        throw error;
      });
      if (!before) {
        acquired = await create();
      } else if (Date.now() - before.heartbeatAtMs >= staleMs) {
        // Heartbeat age alone is never authority to steal. A long provider
        // request or a paused event loop can exceed staleMs while the exact
        // process remains alive; only a proven-dead owner may be replaced.
        if (await exactGenerationLockOwnerIsActive(before.owner)) {
          acquired = false;
        } else {
          const staleDir = `${lockDir}.stale-${randomUUID()}`;
          try {
            await rename(lockDir, staleDir);
          } catch (error) {
            if (isFsError(error, "ENOENT")) {
              acquired = await create();
            } else {
              throw error;
            }
          }
          if (!acquired) {
            const [moved, movedHeartbeat] = await Promise.all([
              inodeSnapshot(staleDir),
              inodeSnapshot(path.join(staleDir, "heartbeat")),
            ]);
            if (
              moved.device !== before.device ||
              moved.inode !== before.inode ||
              movedHeartbeat.device !== before.heartbeatDevice ||
              movedHeartbeat.inode !== before.heartbeatInode
            ) {
              await rename(staleDir, lockDir).catch(() => undefined);
              throw new Error("Generation lock changed during stale takeover.");
            }
            try {
              acquired = await create();
            } finally {
              await rm(staleDir, { recursive: true, force: true });
            }
          }
        }
      }
    }
  } finally {
    await releaseGuard();
  }

  if (!acquired || !ownedHeartbeat) {
    await ownedHeartbeat?.close().catch(() => undefined);
    return { acquired: false, release: async () => undefined };
  }

  let heartbeatChain = Promise.resolve();
  let heartbeatFailed = false;
  const heartbeatTimer = setInterval(() => {
    heartbeatChain = heartbeatChain.then(async () => {
      const now = new Date();
      await ownedHeartbeat!.utimes(now, now);
    }).catch((error) => {
      if (!heartbeatFailed) {
        heartbeatFailed = true;
        console.error(
          "[exclusiveGenerationLock] heartbeat failed; stale takeover remains fail-closed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    });
  }, heartbeatMs);
  heartbeatTimer.unref?.();

  let released = false;
  return {
    acquired: true,
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(heartbeatTimer);
      await heartbeatChain;
      const releaseOperationGuard = await acquireGenerationLockGuard(
        lockDir,
        RELEASE_GUARD_RETRIES,
      );
      if (!releaseOperationGuard) {
        await ownedHeartbeat?.close().catch(() => undefined);
        return;
      }
      try {
        let currentOwner: string;
        try {
          currentOwner = await readFile(path.join(lockDir, "owner"), "utf8");
        } catch (error) {
          if (isFsError(error, "ENOENT")) return;
          throw error;
        }
        if (currentOwner === ownerReceipt) {
          await ownedHeartbeat?.close();
          ownedHeartbeat = undefined;
          await rm(lockDir, { recursive: true, force: true });
        }
      } finally {
        await ownedHeartbeat?.close().catch(() => undefined);
        ownedHeartbeat = undefined;
        await releaseOperationGuard();
      }
    },
  };
}
