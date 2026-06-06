import { NextResponse } from "next/server";
import { createDraftProjectFromInput } from "@/lib/projects/createProject";
import { readProjects, upsertProject } from "@/lib/projects/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ projects: await readProjects() });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const project = createDraftProjectFromInput(
    body && typeof body === "object" ? (body as Record<string, unknown>) : {},
  );

  return NextResponse.json({ project: await upsertProject(project) }, { status: 201 });
}
