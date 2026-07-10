import { NextResponse } from "next/server";

import {
  isDiscoveryLockError,
  transformSocialPost,
  validateSocialTransformRequest,
} from "@/lib/socialTransform";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function statusForError(error: unknown): number {
  if (isDiscoveryLockError(error)) {
    return 409;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith("`") ? 400 : 500;
}

async function handlePost(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Body must be JSON with a `post` field." },
      { status: 400 },
    );
  }

  try {
    const request = validateSocialTransformRequest(body);
    const response = await transformSocialPost(request);
    return NextResponse.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: statusForError(error) });
  }
}

export async function POST(req: Request) {
  return withOperatorAuditCompletion(req, () => handlePost(req));
}
