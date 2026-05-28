import { NextResponse } from "next/server";
import { runDiscoveryScan } from "@/lib/discovery/scan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return NextResponse.json(await runDiscoveryScan());
}
