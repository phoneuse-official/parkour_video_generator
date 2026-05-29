import { NextResponse } from "next/server";
import { createDraftProjectFromInput } from "@/lib/projects/createProject";
import { readProjects, upsertProject } from "@/lib/projects/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ projects: await readProjects() });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const project = createDraftProjectFromInput(
    body && typeof body === "object" ? (body as Record<string, unknown>) : {},
  );

  return NextResponse.json({ project: await upsertProject(project) }, { status: 201 });
}
