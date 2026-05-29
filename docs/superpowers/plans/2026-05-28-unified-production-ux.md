# Unified ParkourForge Production UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the restored ParkourForge engines into one coherent, user-friendly production app instead of separate feature buckets.

**Architecture:** Keep every powerful engine from `minicraft_parkour` and `Auto-Minecraft1`, but hide engine complexity behind workflow adapters and a unified `Project` model. The user-facing app should organize work as Command Center -> Create -> Discover -> Production -> Library, while advanced engine names stay in diagnostics and settings.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Zustand, Tailwind 4, Remotion, FastAPI workers, local SQLite/JSON state, Playwright, Python unittest.

---

## Product Direction

Do not make the user choose between old repo concepts like `Remotion`, `ProjectX`, `codex-video`, `Daily100`, or `auto-produce` as the primary navigation. Those names are implementation details.

Use user-language workflows:

- Find ideas
- Generate scripts
- Make variants
- Render videos
- Review quality
- Export/post
- Learn from performance
- Scale production

## Target Navigation

Replace the current feature-bucket navigation with:

1. `Command Center`
2. `Create`
3. `Discover`
4. `Production`
5. `Library`
6. `Settings`

Keep direct debug/engine links available inside Settings or advanced job detail panels, not as primary navigation.

## Execution Dependency

This UX plan can be started before the full feature-parity restoration is complete, but the first executable slice must be honest about unavailable engines:

- Shell-safe now: Command Center, Create source-mode selection, unified project model, Settings diagnostics, Library reading draft projects.
- Requires restored engines from `2026-05-28-power-feature-parity-restoration.md`: real Daily100, real social URL extraction, real ProjectX rendering, Drive upload, iPhone publishing, and production worker execution.
- If an engine is not restored yet, the UI must show a setup/offline state and must not pretend the action ran.

The first UX implementation must wire one real data flow: `Create -> draft Project -> Library`. This prevents the unified `Project` model from becoming unused decoration.

## Unified Object Model

Every video workflow should eventually produce a unified `Project`:

```ts
export type ProjectSourceKind =
  | "topic"
  | "manual_script"
  | "social_url"
  | "discovery_candidate"
  | "instagram_or_upload"
  | "reference_product";

export type ProjectEngine =
  | "remotion"
  | "projectx"
  | "video_worker"
  | "daily100";

export type ProjectStatus =
  | "draft"
  | "scripted"
  | "variants_ready"
  | "rendering"
  | "review"
  | "ready_to_post"
  | "posted"
  | "failed";

export type Project = {
  id: string;
  title: string;
  companyId: string;
  sourceKind: ProjectSourceKind;
  engine: ProjectEngine;
  status: ProjectStatus;
  source: {
    url?: string;
    text?: string;
    platform?: string;
    candidateId?: string;
    uploadedFileName?: string;
  };
  scriptPlan?: {
    hook?: string;
    script?: string;
    bridgePlanId?: string;
    qualityScore?: number;
    issues?: string[];
  };
  variants: Array<{
    id: string;
    title: string;
    script: string;
    renderId?: string;
    qualityScore?: number;
    selected?: boolean;
  }>;
  renders: Array<{
    id: string;
    variantId?: string;
    url: string;
    localPath?: string;
    engine: ProjectEngine;
    fps?: number | null;
    warnings?: string[];
    createdAt: string;
  }>;
  exportState?: {
    driveStatus?: "disabled" | "uploaded" | "failed";
    driveUrl?: string;
    publishingStatus?: "not_requested" | "queued" | "failed" | "posted";
  };
  performance?: {
    views?: number;
    likes?: number;
    comments?: number;
    saves?: number;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
};
```

## Task 1: Add Unified Product Spec and Route Map

**Files:**
- Create: `docs/UNIFIED_PRODUCT_UX.md`
- Modify: `README.md`

- [ ] **Step 1: Create the product UX document**

Create `docs/UNIFIED_PRODUCT_UX.md`:

```markdown
# Unified Product UX

ParkourForge is a local video production console. The app should feel like one production workflow, not a menu of copied repo features.

## Primary Jobs

1. Find good content ideas.
2. Turn a topic, URL, post, uploaded video, or reference into scripts.
3. Generate multiple video variants.
4. Render selected videos.
5. Review quality and fix problems.
6. Export/post finished assets.
7. Learn from performance and scale output.

## Navigation

- Command Center: health, today, queues, failures, next actions.
- Create: guided source-to-video workflow.
- Discover: candidate research queue and bridge planning.
- Production: Daily100, batch rendering, workers, throughput.
- Library: finished renders, captions, exports, performance.
- Settings: providers, engines, paths, diagnostics.

## Engine Mapping

- Topic/manual/social/discovery script workflows can use Remotion or ProjectX.
- Instagram/upload workflows use the video worker.
- Daily100 uses discovery, social transform, production queue, render engines, and export engines.
- Drive, publishing, history, and performance feed Library and Command Center.

## UX Rule

Engine names are advanced details. Primary buttons should use user-language actions: Find ideas, Generate scripts, Make variants, Render selected, Review, Export, Run Daily100.
```

- [ ] **Step 2: Link it from README**

Add under the Docs section:

```markdown
- [Unified product UX](docs/UNIFIED_PRODUCT_UX.md)
```

- [ ] **Step 3: Verify**

Run:

```bash
test -f docs/UNIFIED_PRODUCT_UX.md && rg -n "Unified product UX" README.md
```

Expected: the document exists and README links it.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/UNIFIED_PRODUCT_UX.md
git commit -m "docs: define unified product ux"
```

## Task 2: Add Shared Project Types and Store

**Files:**
- Create: `apps/web/lib/projects/types.ts`
- Create: `apps/web/lib/projects/store.ts`
- Create: `apps/web/lib/projects/engineAdapters.ts`
- Test: `apps/web/tests/projects-store.test.ts`

- [ ] **Step 1: Add project types**

Create `apps/web/lib/projects/types.ts` with the `Project`, `ProjectSourceKind`, `ProjectEngine`, and `ProjectStatus` types from the Unified Object Model section.

- [ ] **Step 2: Add local project store helpers**

Create `apps/web/lib/projects/store.ts`:

```ts
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Project } from "./types";

const PROJECTS_DIR =
  process.env.PARKOURFORGE_PROJECTS_DIR ||
  path.join(process.cwd(), "public", "generated", "projects");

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
  const next = index === -1 ? [project, ...projects] : projects.map((item) => item.id === project.id ? project : item);
  await writeProjects(next);
  return project;
}
```

- [ ] **Step 3: Add adapter skeleton**

Create `apps/web/lib/projects/engineAdapters.ts`:

```ts
import type { ProjectEngine, ProjectSourceKind } from "./types";

export function preferredEngineForSource(sourceKind: ProjectSourceKind): ProjectEngine {
  if (sourceKind === "instagram_or_upload") return "video_worker";
  if (sourceKind === "reference_product") return "projectx";
  if (sourceKind === "discovery_candidate" || sourceKind === "social_url") return "remotion";
  return "remotion";
}

export function userFacingActionForEngine(engine: ProjectEngine): string {
  if (engine === "video_worker") return "Remix source video";
  if (engine === "projectx") return "Build studio video";
  if (engine === "daily100") return "Run production batch";
  return "Make variants";
}
```

- [ ] **Step 4: Add tests**

Create `apps/web/tests/projects-store.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { preferredEngineForSource, userFacingActionForEngine } from "@/lib/projects/engineAdapters";

describe("project engine adapters", () => {
  it("routes uploaded source videos to the video worker", () => {
    expect(preferredEngineForSource("instagram_or_upload")).toBe("video_worker");
  });

  it("routes reference product workflows to ProjectX", () => {
    expect(preferredEngineForSource("reference_product")).toBe("projectx");
  });

  it("uses user-facing labels instead of engine labels", () => {
    expect(userFacingActionForEngine("projectx")).toBe("Build studio video");
  });
});
```

- [ ] **Step 5: Add Vitest if missing**

If `vitest` is not installed, run:

```bash
pnpm --filter @parkourforge/web add -D vitest
```

Add script to `apps/web/package.json`:

```json
{
  "test": "vitest run"
}
```

Add root script to `package.json` so local verification runs the new tests:

```json
{
  "test:web": "pnpm --filter @parkourforge/web test",
  "verify": "pnpm lint && pnpm typecheck && pnpm build && pnpm test:web && pnpm test:python && .venv/bin/python -m compileall -q services/video-worker/app vendor/Minecraft vendor/proven-video vendor/subtitle-tools"
}
```

- [ ] **Step 6: Verify**

Run:

```bash
pnpm --filter @parkourforge/web test
pnpm typecheck
```

Expected: tests and typecheck pass.

- [ ] **Step 7: Commit**

```bash
git add apps/web/lib/projects apps/web/tests/projects-store.test.ts apps/web/package.json pnpm-lock.yaml
git commit -m "feat: add unified project model"
```

## Task 3: Rename Primary Navigation Around Workflows

**Files:**
- Modify: `apps/web/components/layout/sidebar.tsx`
- Modify: `apps/web/stores/app-store.ts`
- Create: `apps/web/app/(dashboard)/command-center/page.tsx`
- Create: `apps/web/app/(dashboard)/create/page.tsx`
- Create: `apps/web/app/(dashboard)/production/page.tsx`
- Modify: `apps/web/app/page.tsx`
- Test: `apps/web/tests/e2e/navigation.spec.ts`

- [ ] **Step 1: Update sidebar items**

First widen `activeTab` in `apps/web/stores/app-store.ts` so the new navigation ids typecheck:

```ts
activeTab:
  | "command-center"
  | "create"
  | "discovery"
  | "production"
  | "projects"
  | "settings"
  | "studio"
  | "remix";
```

Then set primary navigation in `apps/web/components/layout/sidebar.tsx`. Preserve the existing item shape because the component renders `item.icon` and `item.description`:

```ts
import {
  Compass,
  FolderOpen,
  Gauge,
  Home,
  PenTool,
  Settings,
  // keep existing imports used elsewhere in the component
} from "lucide-react";

const navItems = [
  {
    id: "command-center" as const,
    label: "Command Center",
    icon: Home,
    href: "/command-center",
    description: "Health and next actions",
  },
  {
    id: "create" as const,
    label: "Create",
    icon: PenTool,
    href: "/create",
    description: "Start from any source",
  },
  {
    id: "discovery" as const,
    label: "Discover",
    icon: Compass,
    href: "/discovery",
    description: "Find winning ideas",
  },
  {
    id: "production" as const,
    label: "Production",
    icon: Gauge,
    href: "/production",
    description: "Scale daily output",
  },
  {
    id: "projects" as const,
    label: "Library",
    icon: FolderOpen,
    href: "/projects",
    description: "Review and export",
  },
  {
    id: "settings" as const,
    label: "Settings",
    icon: Settings,
    href: "/settings",
    description: "Diagnostics and providers",
  },
];
```

Keep old route compatibility by linking `/studio` from Create and `/remix` from Create source cards rather than top-level navigation.

- [ ] **Step 2: Redirect home to Command Center**

Modify `apps/web/app/page.tsx`:

```ts
import { redirect } from "next/navigation";

export default function Home() {
  redirect("/command-center");
}
```

- [ ] **Step 3: Create Command Center page**

Create a first version with sections:
- Service health
- Today production
- Ready to review
- Failed jobs
- Next actions

- [ ] **Step 4: Create Create page**

Create source-mode cards:
- Topic
- Manual script
- Social URL
- Discovery candidate
- Instagram/upload source
- Reference/product

Each card links to the correct existing or planned workflow route.

- [ ] **Step 5: Create Production placeholder page**

Create a page that explains Daily100 will live here and shows disabled controls until the production queue is restored:
- target videos
- fast/quality
- draft/final
- start batch

- [ ] **Step 6: Add navigation test**

Create `apps/web/tests/e2e/navigation.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("primary navigation uses workflow language", async ({ page }) => {
  await page.goto("/command-center");
  await expect(page.getByRole("link", { name: /Command Center/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Create/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Discover/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Production/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Library/i })).toBeVisible();
});
```

- [ ] **Step 7: Verify**

Run:

```bash
pnpm test:e2e -- apps/web/tests/e2e/navigation.spec.ts
pnpm typecheck
```

Expected: navigation test and typecheck pass. Typecheck specifically protects the `activeTab` union and `navItems` shape.

- [ ] **Step 8: Commit**

```bash
git add apps/web/components/layout/sidebar.tsx apps/web/stores/app-store.ts apps/web/app/page.tsx apps/web/app/'(dashboard)'/command-center apps/web/app/'(dashboard)'/create apps/web/app/'(dashboard)'/production apps/web/tests/e2e/navigation.spec.ts
git commit -m "feat: organize navigation around workflows"
```

## Task 4: Build Create as the Unified Entry Point

**Files:**
- Modify: `apps/web/app/(dashboard)/create/page.tsx`
- Create: `apps/web/app/(dashboard)/create/social/page.tsx`
- Create: `apps/web/app/(dashboard)/create/remix/page.tsx`
- Create: `apps/web/app/(dashboard)/create/reference/page.tsx`
- Create: `apps/web/app/api/projects/route.ts`
- Test: `apps/web/tests/e2e/create-flow.spec.ts`

- [ ] **Step 1: Add source mode routing**

The Create page should route:
- Topic -> `/studio`
- Manual script -> `/studio`
- Social URL -> `/create/social`
- Discovery candidate -> `/discovery`
- Instagram/upload source -> `/create/remix`
- Reference/product -> `/create/reference`

- [ ] **Step 2: Add projects API for the first real flow**

Create `apps/web/app/api/projects/route.ts`:

```ts
import { NextResponse } from "next/server";
import { readProjects, upsertProject } from "@/lib/projects/store";
import { preferredEngineForSource } from "@/lib/projects/engineAdapters";
import type { Project, ProjectSourceKind } from "@/lib/projects/types";

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isSourceKind(value: unknown): value is ProjectSourceKind {
  return (
    value === "topic" ||
    value === "manual_script" ||
    value === "social_url" ||
    value === "discovery_candidate" ||
    value === "instagram_or_upload" ||
    value === "reference_product"
  );
}

export async function GET() {
  return NextResponse.json({ projects: await readProjects() });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const sourceKind = isSourceKind(body.sourceKind) ? body.sourceKind : "topic";
  const now = new Date().toISOString();
  const project: Project = {
    id: makeId("project"),
    title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : "Untitled project",
    companyId: typeof body.companyId === "string" ? body.companyId : "interviewcoder",
    sourceKind,
    engine: preferredEngineForSource(sourceKind),
    status: "draft",
    source: {
      url: typeof body.url === "string" ? body.url : undefined,
      text: typeof body.text === "string" ? body.text : undefined,
      platform: typeof body.platform === "string" ? body.platform : undefined,
      candidateId: typeof body.candidateId === "string" ? body.candidateId : undefined,
      uploadedFileName: typeof body.uploadedFileName === "string" ? body.uploadedFileName : undefined,
    },
    variants: [],
    renders: [],
    createdAt: now,
    updatedAt: now,
  };
  return NextResponse.json({ project: await upsertProject(project) }, { status: 201 });
}
```

- [ ] **Step 3: Create Social URL page**

Create a page with one URL input, provider explanation text, and a disabled/friendly state if `/api/linkedin/extract` is not restored yet.

- [ ] **Step 4: Create Remix page wrapper**

Create a page that frames the existing `/remix` route as “Remix source video” and links to `/remix`.

- [ ] **Step 5: Create Reference page wrapper**

Create a page that frames ProjectX as “Build from reference/product.” If `services/projectX` is not restored beyond runtime files yet, show a setup state instead of a broken form.

- [ ] **Step 6: Add Playwright test**

Create `apps/web/tests/e2e/create-flow.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("create page exposes all source modes", async ({ page }) => {
  await page.goto("/create");
  await expect(page.getByText("Topic")).toBeVisible();
  await expect(page.getByText("Manual script")).toBeVisible();
  await expect(page.getByText("Social URL")).toBeVisible();
  await expect(page.getByText("Discovery candidate")).toBeVisible();
  await expect(page.getByText("Instagram/upload source")).toBeVisible();
  await expect(page.getByText("Reference/product")).toBeVisible();
});

test("create can save a draft project", async ({ page }) => {
  await page.goto("/create");
  await page.getByRole("button", { name: /Create draft/i }).click();
  await expect(page.getByText(/Draft saved/i)).toBeVisible();
});
```

- [ ] **Step 7: Verify and commit**

```bash
pnpm test:e2e -- apps/web/tests/e2e/create-flow.spec.ts
git add apps/web/app/'(dashboard)'/create apps/web/app/api/projects apps/web/tests/e2e/create-flow.spec.ts
git commit -m "feat: add unified create entry point"
```

## Task 5: Convert Discovery Into an Action Queue

**Files:**
- Modify: `apps/web/app/(dashboard)/discovery/page.tsx`
- Create: `apps/web/components/discovery/candidate-card.tsx`
- Create: `apps/web/components/discovery/candidate-actions.tsx`
- Test: `apps/web/tests/e2e/discovery-actions.spec.ts`

- [ ] **Step 1: Extract candidate card component**

Create a card that shows:
- platform
- score
- title
- source text preview
- bridge status
- generated/rendered status

- [ ] **Step 2: Add action buttons**

Add buttons:
- Generate scripts
- Make variants
- Add to Production
- Reject
- Save

If the underlying API route is not restored, the button should show a disabled tooltip or friendly setup message.

- [ ] **Step 3: Add empty state**

Replace raw setup text with:

```text
No candidates yet. Run a scan after provider keys are configured, or paste a social URL from Create.
```

- [ ] **Step 4: Test**

Create `apps/web/tests/e2e/discovery-actions.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("discovery is action oriented", async ({ page }) => {
  await page.goto("/discovery");
  await expect(page.getByRole("button", { name: /Dry scan|Run scan/i })).toBeVisible();
  await expect(page.getByText(/No candidates yet|Candidates/i)).toBeVisible();
});
```

- [ ] **Step 5: Commit**

```bash
git add apps/web/app/'(dashboard)'/discovery/page.tsx apps/web/components/discovery apps/web/tests/e2e/discovery-actions.spec.ts
git commit -m "feat: make discovery an action queue"
```

## Task 6: Build Production Around Throughput and Workers

**Files:**
- Modify: `apps/web/app/(dashboard)/production/page.tsx`
- Create: `apps/web/components/production/production-controls.tsx`
- Create: `apps/web/components/production/worker-status.tsx`
- Create: `apps/web/components/production/queue-depths.tsx`
- Test: `apps/web/tests/e2e/production-console.spec.ts`

- [ ] **Step 1: Add production controls**

Controls:
- Daily10, Daily25, Daily50, Daily100
- fast/quality
- draft/final
- scan first
- start
- pause render
- resume render
- stop

- [ ] **Step 2: Add worker status**

Show:
- web app
- video worker
- studio worker
- optional Windows worker

- [ ] **Step 3: Add queue depth panels**

Show queue depths:
- source
- script
- prepare
- render
- upload

- [ ] **Step 4: Test**

Create `apps/web/tests/e2e/production-console.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("production console exposes scale controls", async ({ page }) => {
  await page.goto("/production");
  await expect(page.getByText("Daily100")).toBeVisible();
  await expect(page.getByText("Workers")).toBeVisible();
  await expect(page.getByText("Queue")).toBeVisible();
});
```

- [ ] **Step 5: Commit**

```bash
git add apps/web/app/'(dashboard)'/production/page.tsx apps/web/components/production apps/web/tests/e2e/production-console.spec.ts
git commit -m "feat: add production console ux"
```

## Task 7: Turn Projects Into Library

**Files:**
- Modify: `apps/web/app/(dashboard)/projects/page.tsx`
- Create: `apps/web/components/library/render-card.tsx`
- Create: `apps/web/components/library/library-filters.tsx`
- Create: `apps/web/components/library/project-card.tsx`
- Test: `apps/web/tests/e2e/library.spec.ts`

- [ ] **Step 1: Rename page copy to Library**

Keep route `/projects` for compatibility, but display `Library`.

- [ ] **Step 2: Add filters**

Filters:
- status
- engine
- company
- date
- ready to post
- exported

- [ ] **Step 3: Add render card**

Each render card should show:
- title
- preview/download
- source kind
- engine
- quality status
- Drive/export status
- actions: Review, Rerender, Export

- [ ] **Step 4: Read draft projects**

Library must call `GET /api/projects` and render draft projects before any render exists. This is the second half of the first real flow: `Create -> draft Project -> Library`.

- [ ] **Step 5: Test**

Create `apps/web/tests/e2e/library.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("library page uses production language", async ({ page }) => {
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.getByText(/No renders yet|Download/i)).toBeVisible();
});

test("library can show draft projects", async ({ page, request }) => {
  await request.post("/api/projects", {
    data: { title: "Draft from test", sourceKind: "topic", text: "test topic" },
  });
  await page.goto("/projects");
  await expect(page.getByText("Draft from test")).toBeVisible();
});
```

- [ ] **Step 6: Commit**

```bash
git add apps/web/app/'(dashboard)'/projects/page.tsx apps/web/components/library apps/web/tests/e2e/library.spec.ts
git commit -m "feat: turn projects into library"
```

## Task 8: Make Settings a Diagnostics Center

**Files:**
- Modify: `apps/web/app/(dashboard)/settings/page.tsx`
- Create: `apps/web/components/settings/service-health.tsx`
- Create: `apps/web/components/settings/provider-status.tsx`
- Test: `apps/web/tests/e2e/settings-diagnostics.spec.ts`

- [ ] **Step 1: Add diagnostics sections**

Sections:
- Services: web, video worker, studio worker
- Providers: OpenAI, Anthropic, Fish, ElevenLabs, Apify, Brave, SerpAPI, Giphy, Klipy, Drive
- Local paths: generated dir, discovery dir, production sqlite, worker runtime
- Backgrounds: configured/probed status

- [ ] **Step 2: Do not show secrets**

Only display present/missing. Never render secret values.

- [ ] **Step 3: Test**

Create `apps/web/tests/e2e/settings-diagnostics.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("settings shows diagnostics without secrets", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Services")).toBeVisible();
  await expect(page.getByText("Providers")).toBeVisible();
});
```

- [ ] **Step 4: Commit**

```bash
git add apps/web/app/'(dashboard)'/settings/page.tsx apps/web/components/settings apps/web/tests/e2e/settings-diagnostics.spec.ts
git commit -m "feat: add diagnostics settings"
```

## Task 9: Full Verification

**Files:**
- Modify: `apps/web/tests/e2e/smoke.spec.ts`
- Modify: `package.json`

- [ ] **Step 1: Update smoke routes**

Routes:
- `/`
- `/command-center`
- `/create`
- `/discovery`
- `/production`
- `/projects`
- `/settings`
- `/studio`
- `/remix`

- [ ] **Step 2: Run checks**

```bash
pnpm typecheck
pnpm build
pnpm --filter @parkourforge/web test
pnpm test:e2e
```

Expected: all pass.

- [ ] **Step 3: Commit**

```bash
git add apps/web/tests/e2e/smoke.spec.ts package.json
git commit -m "test: verify unified ux shell"
```

## Self-Review

- Spec coverage: The plan creates a product-level UX layer above the feature restoration plan, including navigation, unified project model, Create entry point, Discovery action queue, Production console, Library, and Settings diagnostics. It explicitly depends on `2026-05-28-power-feature-parity-restoration.md` for unavailable engines and wires one real flow: `Create -> draft Project -> Library`.
- Placeholder scan: The plan uses explicit files, route names, test names, and expected commands. It avoids replacing engine restoration with vague polish, and it avoids shell-only unification by requiring the project API and Library read path.
- Type consistency: `ProjectSourceKind`, `ProjectEngine`, `ProjectStatus`, and `Project` are used consistently across store, adapters, and UI tasks.
