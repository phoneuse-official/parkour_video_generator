import { NextResponse } from "next/server";

import { readHistory } from "@/lib/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const history = await readHistory();
  return NextResponse.json({ history });
}
