import { isCompanyId, type CompanyId } from "@/config/brand";
import {
  runAutoProduce,
  type AutoProduceMode,
  type AutoProduceProgress,
} from "@/lib/autoProduceClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseCompany(value: unknown): CompanyId {
  return isCompanyId(value) ? value : "interviewcoder";
}

function parseProductionMode(value: unknown): AutoProduceMode {
  return value === "quality" ? "quality" : "fast";
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, payload: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`),
        );
      };
      void runAutoProduce({
        baseUrl: new URL(req.url).origin,
        companyId: parseCompany(body.companyId),
        limit: Number(body.limit ?? 3),
        variantsPerCandidate: Number(body.variantsPerCandidate ?? 1),
        scanFirst: body.scanFirst !== false,
        renderQuality: body.renderQuality === "draft" ? "draft" : "final",
        productionMode: parseProductionMode(body.productionMode),
        onProgress: (event: AutoProduceProgress) => send("progress", event),
      })
        .then((result) => {
          send("done", result);
          controller.close();
        })
        .catch((error) => {
          send("error", { message: error instanceof Error ? error.message : String(error) });
          controller.close();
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
