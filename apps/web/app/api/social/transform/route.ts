import { NextResponse } from "next/server";
import { isCompanyId } from "@/config/brand";
import { transformSocialPostToScripts } from "@/lib/socialTransform";
import type { SocialSourcePost } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (!isCompanyId(body.companyId)) {
    return NextResponse.json({ error: "Invalid companyId." }, { status: 400 });
  }
  const post = body.post as SocialSourcePost | undefined;
  if (!post?.postText) {
    return NextResponse.json({ error: "post.postText is required." }, { status: 400 });
  }
  return NextResponse.json(
    await transformSocialPostToScripts({
      companyId: body.companyId,
      post,
    }),
  );
}
