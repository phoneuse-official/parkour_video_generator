import {
  isActiveProductionCompanyId,
  productionCompanyIdErrorMessage,
  type CompanyId,
} from "@/config/brand";
import {
  runAutoProduce,
  type AutoProduceMode,
  type AutoProduceProgress,
} from "@/lib/autoProduceClient";
import type { RenderOutputScope } from "@/lib/generatedPaths";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 1800;

function parseCompany(value: unknown): CompanyId {
  return isActiveProductionCompanyId(value) ? value : "interviewcoder";
}

function hasExplicitCompany(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

function parseProductionMode(value: unknown): AutoProduceMode {
  if (value === "quality" || value === "growth") {
    return value;
  }
  return "fast";
}

function parseRenderScope(body: {
  renderScope?: unknown;
  scope?: unknown;
  smoke?: unknown;
}): RenderOutputScope {
  return body.smoke === true || body.scope === "smoke" || body.renderScope === "smoke"
    ? "smoke"
    : "production";
}

async function readOptionalJson(req: Request): Promise<{
  body: {
    companyId?: unknown;
    limit?: unknown;
    variantsPerCandidate?: unknown;
    maxRenders?: unknown;
    scanFirst?: unknown;
    scanResetFirst?: unknown;
    renderQuality?: unknown;
    productionMode?: unknown;
    renderScope?: unknown;
    scope?: unknown;
    smoke?: unknown;
  };
  invalid: boolean;
}> {
  const text = await req.text();
  if (text.trim() === "") {
    return { body: {}, invalid: false };
  }
  try {
    return {
      body: JSON.parse(text) as {
        companyId?: unknown;
        limit?: unknown;
        variantsPerCandidate?: unknown;
        maxRenders?: unknown;
        scanFirst?: unknown;
        scanResetFirst?: unknown;
        renderQuality?: unknown;
        productionMode?: unknown;
        renderScope?: unknown;
        scope?: unknown;
        smoke?: unknown;
      },
      invalid: false,
    };
  } catch {
    return { body: {}, invalid: true };
  }
}

async function post(req: Request) {
  // Auto-produce runs the full local pipeline (TTS/render/ffmpeg) — on the
  // Vercel origin it must execute on the production worker like /api/render.
  const proxied = await proxyToProductionWorker(req, "/api/discovery/auto-produce");
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }

  const { body, invalid } = await readOptionalJson(req);
  if (invalid) {
    return Response.json({ error: "Body must be valid JSON." }, { status: 400 });
  }
  if (hasExplicitCompany(body.companyId) && !isActiveProductionCompanyId(body.companyId)) {
    return Response.json({ error: productionCompanyIdErrorMessage() }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      req.signal.addEventListener("abort", () => {
        closed = true;
      });
      const send = (event: string, payload: unknown): boolean => {
        if (closed) {
          return false;
        }
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`),
          );
          return true;
        } catch {
          closed = true;
          return false;
        }
      };
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
        }
      };

      void runAutoProduce({
        baseUrl: new URL(req.url).origin,
        companyId: parseCompany(body.companyId),
        limit: parsePositiveInt(body.limit, 40, 40),
        variantsPerCandidate: parsePositiveInt(body.variantsPerCandidate, 1, 4),
        maxRenders: parsePositiveInt(body.maxRenders, 1, 5),
        scanFirst: body.scanFirst !== false,
        scanResetFirst: body.scanResetFirst !== false,
        renderQuality: body.renderQuality === "draft" ? "draft" : "final",
        productionMode: parseProductionMode(body.productionMode),
        renderScope: parseRenderScope(body),
        abortSignal: req.signal,
        onProgress: (event: AutoProduceProgress) => {
          send("progress", event);
        },
      })
        .then((result) => {
          send("done", result);
          close();
        })
        .catch((error) => {
          send("error", {
            message: error instanceof Error ? error.message : String(error),
          });
          close();
        });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export const POST = auditedOperatorRoute(post);
