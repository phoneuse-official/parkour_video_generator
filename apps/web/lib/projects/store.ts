import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Project } from "./types";

export const DEFAULT_PROJECTS_DIR = path.join(
  /*turbopackIgnore: true*/ os.homedir(),
  ".parkourforge",
  "projects",
);

const PROJECTS_DIR = process.env.PARKOURFORGE_PROJECTS_DIR?.trim() || DEFAULT_PROJECTS_DIR;

const PROJECTS_FILE = path.join(PROJECTS_DIR, "projects.json");

async function ensureDir() {
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
}

export async function readProjects(): Promise<Project[]> {
  try {
    const raw = await fs.readFile(PROJECTS_FILE, "utf8");
    const parsed = JSON.parse(raw) as Project[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeProjects(projects: Project[]): Promise<void> {
  await ensureDir();
  const temp = `${PROJECTS_FILE}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temp, JSON.stringify(projects, null, 2));
  await fs.rename(temp, PROJECTS_FILE);
}

export async function upsertProject(project: Project): Promise<Project> {
  const projects = await readProjects();
  const index = projects.findIndex((item) => item.id === project.id);
  const next =
    index === -1
      ? [project, ...projects]
      : projects.map((item) => (item.id === project.id ? project : item));
  await writeProjects(next);
  return project;
}
