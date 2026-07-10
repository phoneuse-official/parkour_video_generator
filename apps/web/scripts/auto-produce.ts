import {
  DEFAULT_COMPANY_ID,
  isCompanyId,
  type CompanyId,
} from "../config/brand";
import { internalWorkerProxyHeaders } from "../lib/workerProxyAccess";

type AutoProduceMode = "fast" | "quality";
type RenderScope = "production" | "smoke";

type AutoProduceResult = {
  errors?: unknown[];
};

function argValue(name: string): string | undefined {
  return process.argv
    .slice(2)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=");
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function companyArg(): CompanyId {
  const value = argValue("company");
  if (isCompanyId(value)) {
    return value;
  }
  return DEFAULT_COMPANY_ID;
}

function productionModeArg(): AutoProduceMode {
  return argValue("mode") === "quality" ? "quality" : "fast";
}

function renderScopeArg(): RenderScope {
  return hasFlag("smoke") || argValue("scope") === "smoke" ? "smoke" : "production";
}

function numberArg(name: string, envName: string, fallback: number): number {
  const parsed = Number(argValue(name) ?? process.env[envName] ?? fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function joinUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
}

async function readAutoProduceSse(
  baseUrl: string,
  payload: Record<string, unknown>,
): Promise<AutoProduceResult> {
  const response = await fetch(joinUrl(baseUrl, "/api/discovery/auto-produce"), {
    method: "POST",
    headers: internalWorkerProxyHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `HTTP ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";

    for (const chunk of chunks) {
      const event = chunk.match(/^event:\s*(.+)$/m)?.[1]?.trim() ?? "message";
      const dataRaw = chunk.match(/^data:\s*(.+)$/m)?.[1];
      const data = dataRaw ? JSON.parse(dataRaw) as Record<string, unknown> : {};
      if (event === "progress") {
        const message = typeof data.message === "string" ? data.message : data.stage;
        if (message) {
          console.error(`[auto:produce] ${message}`);
        }
      } else if (event === "done") {
        return data as AutoProduceResult;
      } else if (event === "error") {
        throw new Error(typeof data.message === "string" ? data.message : "Auto produce failed.");
      }
    }
  }

  throw new Error("Auto produce SSE stream ended before done.");
}

async function main() {
  const baseUrl =
    argValue("base-url") ??
    process.env.AUTO_PRODUCE_BASE_URL ??
    "http://127.0.0.1:3000";
  const result = await readAutoProduceSse(baseUrl, {
    companyId: companyArg(),
    limit: numberArg("limit", "AUTO_PRODUCE_LIMIT", 3),
    variantsPerCandidate: numberArg(
      "variants",
      "AUTO_PRODUCE_VARIANTS_PER_CANDIDATE",
      1,
    ),
    maxRenders: numberArg("max-renders", "AUTO_PRODUCE_MAX_RENDERS", 1),
    scanFirst: !hasFlag("no-scan"),
    renderQuality: argValue("quality") === "draft" ? "draft" : "final",
    renderScope: renderScopeArg(),
    productionMode: productionModeArg(),
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(Array.isArray(result.errors) && result.errors.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
