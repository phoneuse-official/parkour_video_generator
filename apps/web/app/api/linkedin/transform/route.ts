import { NextResponse } from "next/server";

import {
  isDiscoveryLockError,
  transformSocialPost,
  validateSocialTransformRequest,
} from "@/lib/socialTransform";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";
import type { ViralRewriteRequest } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const TRANSFORM_TIMEOUT_MS = 90_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  const timer = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error("Transform timed out after 90s. Try again.")),
      ms,
    ),
  );
  return Promise.race([promise, timer]);
}

function statusForError(error: unknown): number {
  if (isDiscoveryLockError(error)) {
    return 409;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith("`") ? 400 : 500;
}

async function handlePost(req: Request) {
  let body: ViralRewriteRequest;
  try {
    body = (await req.json()) as ViralRewriteRequest;
  } catch {
    return NextResponse.json(
      { error: "Body must be JSON with a `post` field." },
      { status: 400 },
    );
  }

  if (!body.post || typeof body.post.postText !== "string" || body.post.postText.trim() === "") {
    return NextResponse.json(
      { error: "`post.postText` must be a non-empty string." },
      { status: 400 },
    );
  }

  try {
    const request = validateSocialTransformRequest({
      ...body,
      source: "manual",
    });
    const response = await withTimeout(
      transformSocialPost(request, { appendHistoryOnAccepted: true }),
      TRANSFORM_TIMEOUT_MS,
    );
    return NextResponse.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: message },
      { status: statusForError(error) },
    );
  }
}

export async function POST(req: Request) {
  return withOperatorAuditCompletion(req, () => handlePost(req));
}
