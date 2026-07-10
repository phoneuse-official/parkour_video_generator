const DEFAULT_DEPLOY_LOCK_DIR = "/opt/parkourforge-deploy-lock";
const DEPLOYMENT_WRITE_MARKERS = [
  "write-gate",
  "transaction-active",
  "recovery-required",
  "activation-committed",
] as const;

type NodeFsProbe = {
  accessSync: (filePath: string, mode: number) => void;
  constants: { R_OK: number; X_OK: number };
  lstatSync: (filePath: string) => {
    isDirectory: () => boolean;
    isSymbolicLink: () => boolean;
  };
};

export class DeploymentWriteGateError extends Error {
  readonly marker: string;

  constructor(marker: string) {
    super(`VPS deployment write gate is active (${marker}).`);
    this.name = "DeploymentWriteGateError";
    this.marker = marker;
  }
}

export function deploymentWriteGateMarker(): string | null {
  // This module is imported by operatorAuditRemote.ts, which proxy.ts also
  // imports. Keep the lookup runtime-only so Vercel's proxy bundle never gains
  // a static node:fs dependency.
  if (process.env.PARKOURFORGE_OPERATOR_AUDIT_LOCAL?.trim() !== "1") return null;

  const getBuiltinModule = (process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  }).getBuiltinModule;
  if (typeof getBuiltinModule !== "function") return "state-unavailable";

  try {
    const fs = getBuiltinModule("node:fs") as Partial<NodeFsProbe> | undefined;
    if (
      typeof fs?.accessSync !== "function" ||
      typeof fs.lstatSync !== "function" ||
      !fs.constants
    ) return "state-unavailable";
    const configuredLockDir = process.env.PARKOURFORGE_DEPLOY_LOCK_DIR?.trim() ||
      DEFAULT_DEPLOY_LOCK_DIR;
    const lockDir = configuredLockDir.replace(/\/+$/, "") || "/";
    const lockState = fs.lstatSync(lockDir);
    if (lockState.isSymbolicLink() || !lockState.isDirectory()) return "state-unavailable";
    fs.accessSync(lockDir, fs.constants.R_OK | fs.constants.X_OK);
    for (const marker of DEPLOYMENT_WRITE_MARKERS) {
      try {
        fs.lstatSync(`${lockDir}/${marker}`);
        return marker;
      } catch (error) {
        if ((error as { code?: unknown })?.code !== "ENOENT") return "state-unavailable";
      }
    }
    return null;
  } catch {
    return "state-unavailable";
  }
}

export function assertDeploymentWritesAllowed(): void {
  const marker = deploymentWriteGateMarker();
  if (marker) throw new DeploymentWriteGateError(marker);
}

export function deploymentWriteGateResponse(marker: string): Response {
  return Response.json(
    {
      error: "VPS writes are temporarily unavailable while deployment recovery is active.",
      code: "VPS_DEPLOYMENT_WRITE_GATE",
      marker,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": "30",
      },
    },
  );
}
