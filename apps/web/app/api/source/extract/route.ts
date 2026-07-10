import { NextResponse } from "next/server";

import { extractSocialPost } from "@/lib/socialExtract";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";
import type { LinkedinExtractRequest, LinkedinExtractResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePost(req: Request) {
  let body: LinkedinExtractRequest;
  try {
    body = (await req.json()) as LinkedinExtractRequest;
  } catch {
    return NextResponse.json(
      { error: "Body must be JSON with a `url` field." },
      { status: 400 },
    );
  }

  if (typeof body.url !== "string" || body.url.trim() === "") {
    return NextResponse.json(
      { error: "`url` must be a non-empty string." },
      { status: 400 },
    );
  }

  try {
    const post = await extractSocialPost(body.url.trim());
    const response: LinkedinExtractResponse = { post };
    return NextResponse.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lowerMessage = message.toLowerCase();
    const isUserInputIssue =
      lowerMessage.includes("unsupported url") ||
      lowerMessage.includes("valid url") ||
      lowerMessage.includes("valid linkedin url") ||
      lowerMessage.includes("linkedin post url") ||
      lowerMessage.includes("x/twitter post url") ||
      lowerMessage.includes("reddit post url") ||
      lowerMessage.includes("github repo") ||
      lowerMessage.includes("github extraction supports") ||
      lowerMessage.includes("paste the post manually") ||
      lowerMessage.includes("paste the post text manually");

    return NextResponse.json(
      {
        error: message,
        fallback:
          "If extraction keeps failing, use the manual fallback box and paste the original post text.",
      },
      { status: isUserInputIssue ? 400 : 500 },
    );
  }
}

export async function POST(req: Request) {
  return withOperatorAuditCompletion(req, () => handlePost(req));
}
