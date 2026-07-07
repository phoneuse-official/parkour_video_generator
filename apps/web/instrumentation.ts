/**
 * Next.js instrumentation hook (runs once at server startup).
 *
 * Keeps the render backend alive through request-triggered promise rejections.
 * A render batch aborts a slow /api/generate request (e.g. when the AI relay
 * saturates and image generation retries stall); the abort cascades into
 * in-flight fetches and surfaces as an unhandledRejection. On Node ≥15 an
 * unhandledRejection kills the process by default — which took the whole web
 * server down mid-batch and failed every remaining row with ECONNREFUSED
 * (incident 2026-07-07). A single bad request must never crash the server, so
 * we log and survive instead.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  process.on("unhandledRejection", (reason) => {
    const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    console.error("[instrumentation] unhandledRejection (server kept alive):", detail);
  });
  process.on("uncaughtException", (error) => {
    console.error("[instrumentation] uncaughtException (server kept alive):", error?.stack ?? error);
  });
}
