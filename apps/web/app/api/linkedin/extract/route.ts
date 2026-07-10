import { sourceExtractPost } from "@/app/api/source/extract/route";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = auditedOperatorRoute(sourceExtractPost);
