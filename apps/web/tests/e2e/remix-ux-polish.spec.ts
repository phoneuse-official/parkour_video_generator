import { expect, test, type Locator, type Page } from "@playwright/test";

type RemixJobStatus = "QUEUED" | "PROCESSING" | "PAUSED" | "COMPLETED" | "FAILED";

type MockRemixJobOptions = {
  id: string;
  title: string;
  status: RemixJobStatus;
  progress?: number;
  phase?: string;
  createdAt?: string;
  updatedAt?: string;
  errorMessage?: string;
  finalPath?: string;
  parentJobId?: string;
  variantIndex?: number;
};

const DEFAULT_CHARACTERS = [
  {
    id: "stewie_clean",
    label: "Stewie Clean",
    slot: "left",
    assetPath: "/assets/stewie.png",
    previewUrl: "",
    voiceId: "",
    description: "Default left track",
  },
  {
    id: "peter_clean",
    label: "Peter Clean",
    slot: "right",
    assetPath: "/assets/peter.png",
    previewUrl: "",
    voiceId: "",
    description: "Default Peter appearance",
  },
];

const DEFAULT_SUBTITLE_TEMPLATES = [
  { id: "signal-yellow", label: "Signal Yellow", category: "static" },
];

function mockRemixJob({
  progress,
  phase,
  createdAt = "2026-07-15T07:00:00Z",
  updatedAt = createdAt,
  ...options
}: MockRemixJobOptions) {
  return {
    ...options,
    phase:
      phase ??
      (options.status === "PROCESSING"
        ? "Rendering"
        : options.status === "FAILED"
          ? "Failed"
          : options.status === "COMPLETED"
            ? "Ready to review"
            : "Waiting for worker"),
    progress:
      progress ??
      (options.status === "COMPLETED"
        ? 100
        : options.status === "PROCESSING"
          ? 45
          : 0),
    renderEngine: "worker-ffmpeg",
    createdAt,
    updatedAt,
    sourceType: "video",
    sourceLabel: "Uploaded file",
    sourceRef: "",
    selectedCharacterIds: ["stewie_clean", "peter_clean"],
    subtitleTemplateId: "signal-yellow",
    subtitlePosition: "bottom",
    resolution: "1080x1920",
    projectMode: "growth",
    scriptInputMode: "remix",
  };
}

async function mockBootstrap(
  page: Page,
  jobs: () => Array<ReturnType<typeof mockRemixJob>>,
  characters = DEFAULT_CHARACTERS,
) {
  await page.route("**/api/worker/bootstrap", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {},
        jobs: jobs(),
        characters,
        subtitleTemplates: DEFAULT_SUBTITLE_TEMPLATES,
        hardAds: [],
      }),
    });
  });
}

async function mockPopularSource(page: Page, previewUrl = "") {
  await page.route("**/api/worker/remix/sources**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        refreshing: false,
        catalogStale: false,
        errorsByAuthor: {},
        sources: [
          {
            id: "source_responsive",
            caption: "Responsive source",
            sourceType: "video",
            sourceLabel: "Popular Reel",
            sourceRef: "https://example.com/reel/responsive",
            autoDiscovered: true,
            previewUrl,
            posterUrl: "",
          },
        ],
      }),
    });
  });
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) <=
          window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

async function expectAtLeast44Px(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(43.5);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
}

async function waitForMaterialToSettle(locator: Locator) {
  await expect
    .poll(() =>
      locator.evaluate((node) => {
        const scale = getComputedStyle(node).scale;
        return scale === "none" ? 1 : Number.parseFloat(scale);
      }),
    )
    .toBe(1);
}

async function readMaterial(locator: Locator) {
  return locator.evaluate((node) => {
    const alphaFrom = (value: string) => {
      if (!value.startsWith("rgba")) return 1;
      const values = value.match(/[\d.]+/g);
      return values ? Number(values[values.length - 1]) : 1;
    };
    const readLayer = (style: CSSStyleDeclaration) => ({
      backgroundAlpha: alphaFrom(style.backgroundColor),
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      boxShadow: style.boxShadow,
    });
    const style = getComputedStyle(node);
    return {
      backdrop:
        style.backdropFilter ||
        (style as CSSStyleDeclaration & { webkitBackdropFilter?: string })
          .webkitBackdropFilter ||
        "none",
      ...readLayer(style),
      before: readLayer(getComputedStyle(node, "::before")),
      after: readLayer(getComputedStyle(node, "::after")),
    };
  });
}

test("remix tabs stay keyboard-operable without horizontal overflow at 320 and 768 pixels", async ({
  page,
}) => {
  const jobs = [
    mockRemixJob({
      id: "responsive_running",
      title: "Responsive running task",
      status: "PROCESSING",
    }),
    mockRemixJob({
      id: "responsive_failed",
      title: "Responsive failed task",
      status: "FAILED",
      errorMessage: "Worker stopped",
    }),
  ];
  await mockBootstrap(page, () => jobs);
  await mockPopularSource(page);

  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto("/create?mode=remix");

    const remixTab = page.getByRole("tab", { name: /Remix/ });
    const scriptTab = page.getByRole("tab", { name: /Script/ });
    await expect(remixTab).toHaveAttribute("aria-selected", "true");
    await expectAtLeast44Px(remixTab);
    await expectAtLeast44Px(scriptTab);
    await remixTab.focus();
    await remixTab.press("ArrowRight");
    await expect(scriptTab).toHaveAttribute("aria-selected", "true");
    await expect(scriptTab).toBeFocused();
    await scriptTab.press("ArrowLeft");
    await expect(remixTab).toHaveAttribute("aria-selected", "true");
    await expect(remixTab).toBeFocused();
    await expectNoHorizontalOverflow(page);
    if (width === 320) {
      for (const href of [
        "/command-center",
        "/create",
        "/discovery",
        "/production",
        "/projects",
        "/settings",
      ]) {
        await expect(
          page.locator(`aside nav a[href="${href}"]`),
        ).toHaveAccessibleName(/\S/);
        await expectAtLeast44Px(page.locator(`aside nav a[href="${href}"]`));
      }
    } else {
      await expectAtLeast44Px(page.locator("aside > button[aria-expanded]"));
      await expectAtLeast44Px(
        page.locator('aside a[href="/create"][aria-label]').first(),
      );
      await expectAtLeast44Px(page.getByRole("button", { name: /Mode$/ }));
      for (const option of await page
        .getByRole("group", { name: /UI language/ })
        .getByRole("button")
        .all()) {
        await expectAtLeast44Px(option);
      }
    }

    await page.goto("/remix");
    const runningTab = page.getByRole("tab", { name: /Running/ });
    const attentionTab = page.getByRole("tab", { name: /Needs attention/ });
    await expect(runningTab).toHaveAttribute("aria-selected", "true");
    await runningTab.focus();
    await runningTab.press("ArrowRight");
    await expect(attentionTab).toHaveAttribute("aria-selected", "true");
    await expect(attentionTab).toBeFocused();
    await expectNoHorizontalOverflow(page);
  }

  await page.setViewportSize({ width: 768, height: 480 });
  await page.goto("/create?mode=remix");
  const sidebar = page.locator("aside");
  const sidebarNav = sidebar.locator("nav");
  const themeToggle = page.getByRole("button", {
    name: /Light Mode|Dark Mode/,
  });
  await expect(sidebarNav).toHaveCSS("overflow-y", "auto");
  const themeToggleBox = await themeToggle.boundingBox();
  expect(themeToggleBox).not.toBeNull();
  expect((themeToggleBox?.y ?? 0) + (themeToggleBox?.height ?? 0)).toBeLessThanOrEqual(
    480,
  );
  await expectNoHorizontalOverflow(page);
});

test("spatial controls preserve state with reduced motion and opaque contrast fallbacks", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
  await mockBootstrap(page, () => []);
  await mockPopularSource(page);
  await page.goto("/create?mode=remix");

  const reveal = page.locator("[data-spatial-reveal]:visible").first();
  const control = page.locator("[data-spatial-control]:visible").first();
  const glass = page.locator('[data-spatial-surface="glass"]:visible').first();
  const content = page.locator('[data-spatial-surface="content"]:visible').first();
  const nestedGlass = page
    .locator('[data-spatial-surface] [data-spatial-surface="glass"]:visible')
    .first();
  const inset = page.locator("[data-spatial-inset]:visible").first();
  const glassButton = page.locator('[data-spatial-button="glass"]:visible').first();
  const primary = page.locator("[data-spatial-primary]:visible").first();
  const activePage = page.locator('[aria-current="page"]:visible').first();
  const contentInput = page
    .locator(
      '[data-spatial-surface="content"] input:not([type="checkbox"]):not([type="radio"]):visible',
    )
    .first();
  await expect(reveal).toBeVisible();
  await expect(glass).toBeVisible();
  await expect(content).toBeVisible();
  await expect(nestedGlass).toBeVisible();
  await expect(inset).toBeVisible();
  await expect(glassButton).toBeVisible();
  await expect(primary).toBeVisible();
  await expect(activePage).toBeVisible();
  await expect(contentInput).toBeVisible();
  await expect
    .poll(() => reveal.evaluate((node) => getComputedStyle(node).animationName))
    .toBe("none");
  await expect
    .poll(() =>
      control.evaluate((node) =>
        getComputedStyle(node)
          .transitionDuration.split(",")
          .every((duration) => Number.parseFloat(duration) === 0),
      ),
    )
    .toBe(true);

  for (const locator of [
    glass,
    content,
    nestedGlass,
    inset,
    glassButton,
    primary,
    activePage,
    contentInput,
  ]) {
    const material = await readMaterial(locator);
    expect(material.backdrop).toBe("none");
    expect(material.backgroundImage).toBe("none");
    expect(material.backgroundAlpha).toBe(1);
  }

  const remixTab = page.getByRole("tab", { name: /Remix/ });
  const scriptTab = page.getByRole("tab", { name: /Script/ });
  await scriptTab.click();
  await expect(scriptTab).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(() =>
      page
        .locator("[data-spatial-segment-indicator]")
        .first()
        .evaluate((node) => getComputedStyle(node).transform),
    )
    .not.toBe("none");
  await remixTab.focus();
  await expect
    .poll(() =>
      remixTab.evaluate((node) =>
        Number.parseFloat(getComputedStyle(node).outlineWidth),
      ),
    )
    .toBeGreaterThanOrEqual(2);

  await page.evaluate(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");
  });
  await expect
    .poll(() => glass.evaluate((node) => getComputedStyle(node).backgroundColor))
    .toBe("rgb(255, 255, 255)");

  await remixTab.click();
  await expect(contentInput).toBeVisible();
  await page.emulateMedia({ forcedColors: "active" });
  for (const locator of [nestedGlass, activePage, contentInput]) {
    const material = await readMaterial(locator);
    expect(material.backdrop).toBe("none");
    await expect
      .poll(() => locator.evaluate((node) => getComputedStyle(node).boxShadow))
      .toBe("none");
  }
});

test("quiet glass stays uniformly translucent without light spots in dark and light modes", async ({
  page,
}) => {
  await mockBootstrap(page, () => []);
  await mockPopularSource(page);
  await page.goto("/create?mode=remix");

  const ambient = page.locator(".spatial-backdrop");
  const blurredMaterials = [
    page.locator('[data-spatial-surface="glass"]:visible').first(),
    page.locator('[data-spatial-surface="content"]:visible').first(),
    page.locator("[data-spatial-inset]:visible").first(),
    page.locator("[data-spatial-primary]:visible").first(),
  ];
  const nestedMaterials = [
    page.locator('[data-spatial-button="glass"]:visible').first(),
    page.locator("[data-spatial-segment-indicator]:visible").first(),
    page.locator('[aria-current="page"]:visible').first(),
  ];
  const materials = [...blurredMaterials, ...nestedMaterials];

  const expectQuietMaterial = async (material: Locator) => {
    await expect(material).toBeVisible();
    const computed = await readMaterial(material);
    expect(computed.backgroundImage).toBe("none");
    expect(computed.backgroundAlpha).toBeGreaterThan(0);
    expect(computed.backgroundAlpha).toBeLessThan(1);
    expect(computed.boxShadow).not.toContain("inset");
    for (const reflection of [computed.before, computed.after]) {
      expect(reflection.backgroundImage).toBe("none");
      expect(reflection.backgroundAlpha).toBe(0);
      expect(reflection.boxShadow).toBe("none");
    }
  };

  await expect(ambient).toBeVisible();
  for (const material of blurredMaterials) {
    const computed = await readMaterial(material);
    expect(computed.backdrop).toContain("blur(");
  }
  for (const material of materials) await expectQuietMaterial(material);

  const darkAmbient = await readMaterial(ambient);
  expect(darkAmbient.backgroundImage).toBe("none");
  expect(darkAmbient.backgroundAlpha).toBe(1);

  await page.getByRole("button", { name: "Light Mode" }).click();
  for (const material of blurredMaterials) {
    const computed = await readMaterial(material);
    expect(computed.backdrop).toContain("blur(");
  }
  for (const material of materials) await expectQuietMaterial(material);
  const lightAmbient = await readMaterial(ambient);
  expect(lightAmbient.backgroundImage).toBe("none");
  expect(lightAmbient.backgroundAlpha).toBe(1);
  expect(lightAmbient.backgroundColor).not.toBe(darkAmbient.backgroundColor);
});

test("character picker keeps its choices scrollable and Done action pinned on a short phone", async ({
  page,
}) => {
  const characters = [
    DEFAULT_CHARACTERS[0],
    ...Array.from({ length: 8 }, (_, index) => ({
      id: index === 0 ? "peter_clean" : `peter_${index + 1}`,
      label: index === 0 ? "Peter Clean" : `Peter ${index + 1}`,
      slot: "right",
      assetPath: `/assets/peter-${index + 1}.png`,
      previewUrl: "",
      voiceId: "",
      description: `Peter option ${index + 1}`,
    })),
  ];
  await mockBootstrap(page, () => [], characters);
  await mockPopularSource(page);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/create?mode=remix");

  await expect(page.getByRole("button", { name: /^Next page$/ })).toBeEnabled();
  await page.getByRole("button", { name: /^Next page$/ }).click();
  const trigger = page.getByRole("button", {
    name: /Select Peter appearance/,
  });
  await trigger.click();

  const dialog = page.getByRole("dialog", {
    name: /Select Peter appearance/i,
  });
  const done = dialog.getByRole("button", { name: /^Done$/ });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("8 options", { exact: true }).first(),
  ).toBeVisible();
  await expect(done).toBeVisible();
  await waitForMaterialToSettle(dialog);
  const dialogBox = await dialog.boundingBox();
  const doneBox = await done.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(doneBox).not.toBeNull();
  expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(7);
  expect(dialogBox?.y ?? -1).toBeGreaterThanOrEqual(7);
  expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(
    313,
  );
  expect((dialogBox?.y ?? 0) + (dialogBox?.height ?? 0)).toBeLessThanOrEqual(
    473,
  );
  expect((doneBox?.y ?? 0) + (doneBox?.height ?? 0)).toBeLessThanOrEqual(480);
  await expectAtLeast44Px(done);

  const lastChoice = dialog.getByText("Peter 8", { exact: true });
  await lastChoice.scrollIntoViewIfNeeded();
  await expect(lastChoice).toBeVisible();
  await expect(done).toBeVisible();
  await lastChoice.click();
  await expect(dialog.getByRole("radio", { name: /Peter 8/ })).toBeChecked();
  await done.click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test("active 69-variant progress stays visible, wraps, and updates from polling", async ({
  page,
}) => {
  let bootstrapCalls = 0;
  let advanced = false;
  let allFailed = false;
  const liveJobs = () => {
    const parent = mockRemixJob({
      id: "live_batch_parent",
      title: "Live batch",
      status: "PROCESSING",
      progress: allFailed ? 0 : advanced ? 72 : 46,
    });
    const variants = Array.from({ length: 69 }, (_, index) => {
      const variantIndex = index + 1;
      const completedThrough = advanced ? 60 : 58;
      const runningThrough = advanced ? 67 : 66;
      const status: RemixJobStatus =
        allFailed
          ? "FAILED"
          : variantIndex <= completedThrough
            ? "COMPLETED"
            : variantIndex <= runningThrough
              ? "PROCESSING"
              : "QUEUED";
      return mockRemixJob({
        id: `live_batch_variant_${variantIndex}`,
        title: "Live batch",
        parentJobId: parent.id,
        variantIndex,
        status,
        progress:
          status === "COMPLETED" ? 100 : status === "PROCESSING" ? 65 : 0,
      });
    });
    return [parent, ...variants];
  };

  await mockBootstrap(page, () => {
    bootstrapCalls += 1;
    return liveJobs();
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/remix");

  const taskCard = page.locator(
    '[data-remix-task-card="job:live_batch_parent"]',
  );
  const liveMap = taskCard.locator("[data-remix-variant-map]");
  await expect(taskCard).toBeVisible();
  await expect(liveMap).toBeVisible();
  await expect(
    taskCard.getByRole("region", { name: /variant status map/ }),
  ).toHaveCount(1);
  await expect(taskCard).toContainText("58/69 complete");
  await expect(taskCard).toContainText("8 running · 3 queued");
  await expect(liveMap.locator("details, summary")).toHaveCount(0);
  await expect(liveMap.locator("[aria-expanded]")).toHaveCount(0);
  await expect(liveMap).not.toHaveAttribute("hidden", "");
  await expect(liveMap.getByRole("progressbar")).toHaveCount(0);
  await expect(
    taskCard.getByRole("progressbar", { name: "Total progress" }),
  ).toHaveAttribute("aria-valuenow", "92");
  await expect(
    taskCard.getByRole("progressbar", { name: "Total progress" }),
  ).toHaveCount(1);
  await expect(liveMap.getByRole("listitem")).toHaveCount(69);

  const mapMaterial = await readMaterial(liveMap);
  expect(mapMaterial.backgroundImage).toBe("none");
  expect(mapMaterial.boxShadow).not.toContain("inset");
  const firstCellMaterial = await readMaterial(
    liveMap.locator("[data-spatial-status-cell]").first(),
  );
  expect(firstCellMaterial.backgroundImage).toBe("none");
  expect(firstCellMaterial.boxShadow).toBe("none");
  await expect
    .poll(() =>
      liveMap
        .locator("[data-spatial-status-progress]")
        .first()
        .evaluate((node) => getComputedStyle(node).boxShadow),
    )
    .toBe("none");

  const firstCell = liveMap.getByRole("listitem").first();
  const lastCell = liveMap.getByRole("listitem").last();
  const firstBox = await firstCell.boundingBox();
  const lastBox = await lastCell.boundingBox();
  expect(firstBox).not.toBeNull();
  expect(lastBox).not.toBeNull();
  expect(firstBox?.width ?? 0).toBeGreaterThanOrEqual(27.5);
  expect(firstBox?.height ?? 0).toBeGreaterThanOrEqual(27.5);
  expect(lastBox?.y ?? 0).toBeGreaterThan(firstBox?.y ?? 0);
  await expectNoHorizontalOverflow(page);

  await page.evaluate(() => {
    document.body.dataset.pollSentinel = "kept";
  });
  const callsBeforeUpdate = bootstrapCalls;
  advanced = true;
  await expect
    .poll(() => bootstrapCalls, { timeout: 8_000 })
    .toBeGreaterThan(callsBeforeUpdate);
  await expect(taskCard).toContainText("60/69 complete");
  await expect(taskCard).toContainText("7 running · 2 queued");
  await expect(
    liveMap.getByRole("listitem", { name: "Variant 59: Done" }),
  ).toBeVisible();
  await expect(
    taskCard.getByRole("progressbar", { name: "Total progress" }),
  ).toHaveAttribute("aria-valuenow", "94");
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.pollSentinel))
    .toBe("kept");

  allFailed = true;
  await page.getByRole("button", { name: /^Refresh$/ }).click();
  await expect(taskCard).toContainText("0/69 complete");
  await expect(taskCard).toContainText("69 failed");
  await expect(liveMap).toBeVisible();
  await expect(liveMap.locator("details, summary")).toHaveCount(0);
  await expect(liveMap.getByRole("listitem")).toHaveCount(69);
  await expect(liveMap.getByRole("listitem").first()).toBeVisible();
  await expect(liveMap.getByRole("listitem").last()).toBeVisible();

  await page.setViewportSize({ width: 768, height: 720 });
  await expect(liveMap).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("finished variant maps stay expanded inside their task card", async ({
  page,
}) => {
  const parent = mockRemixJob({
    id: "finished_batch_parent",
    title: "Finished batch",
    status: "COMPLETED",
    finalPath: "/tmp/finished-batch.mp4",
  });
  await mockBootstrap(page, () => [
    parent,
    ...Array.from({ length: 4 }, (_, index) =>
      mockRemixJob({
        id: `finished_batch_variant_${index + 1}`,
        title: "Finished batch",
        parentJobId: parent.id,
        variantIndex: index + 1,
        status: "COMPLETED",
        finalPath: `/tmp/finished-batch-${index + 1}.mp4`,
      }),
    ),
  ]);
  await page.goto("/remix");

  const taskCard = page.locator(
    '[data-remix-task-card="job:finished_batch_parent"]',
  );
  const historyMap = taskCard.locator("[data-remix-variant-map]");
  await expect(taskCard).toBeVisible();
  await expect(historyMap).toBeVisible();
  await expect(historyMap.locator("details, summary")).toHaveCount(0);
  await expect(historyMap.locator("[aria-expanded]")).toHaveCount(0);
  await expect(historyMap).not.toHaveAttribute("hidden", "");
  await expect
    .poll(() => historyMap.evaluate((node) => node.tagName))
    .toBe("SECTION");
  await expect(historyMap.getByRole("listitem")).toHaveCount(4);
  await expect(historyMap.getByRole("listitem").first()).toBeVisible();
  await expect(historyMap.getByRole("listitem").last()).toBeVisible();
});

test("each inline task card owns its own always-visible variant map", async ({
  page,
}) => {
  const firstParent = mockRemixJob({
    id: "inline_first_parent",
    title: "First inline task",
    status: "PROCESSING",
  });
  const secondParent = mockRemixJob({
    id: "inline_second_parent",
    title: "Second inline task",
    status: "PROCESSING",
    createdAt: "2026-07-15T08:00:00Z",
  });
  const variantsFor = (
    parent: ReturnType<typeof mockRemixJob>,
    count: number,
  ) =>
    Array.from({ length: count }, (_, index) =>
      mockRemixJob({
        id: `${parent.id}_variant_${index + 1}`,
        title: parent.title,
        parentJobId: parent.id,
        variantIndex: index + 1,
        status: index === 0 ? "PROCESSING" : "QUEUED",
      }),
    );

  await mockBootstrap(page, () => [
    firstParent,
    ...variantsFor(firstParent, 3),
    secondParent,
    ...variantsFor(secondParent, 5),
  ]);
  await page.goto("/remix");

  const firstCard = page.locator(
    '[data-remix-task-card="job:inline_first_parent"]',
  );
  const secondCard = page.locator(
    '[data-remix-task-card="job:inline_second_parent"]',
  );
  const firstMap = firstCard.locator("[data-remix-variant-map]");
  const secondMap = secondCard.locator("[data-remix-variant-map]");

  await expect(firstCard).toBeVisible();
  await expect(secondCard).toBeVisible();
  await expect(firstMap).toBeVisible();
  await expect(secondMap).toBeVisible();
  await expect(firstMap.getByRole("listitem")).toHaveCount(3);
  await expect(secondMap.getByRole("listitem")).toHaveCount(5);
  await expect(firstMap.locator("details, summary")).toHaveCount(0);
  await expect(secondMap.locator("details, summary")).toHaveCount(0);
  await expect(page.locator("[data-remix-variant-map]")).toHaveCount(2);
  await expect(firstCard.locator("time[data-remix-created-at]")).toHaveAttribute(
    "datetime",
    firstParent.createdAt,
  );
  await expect(secondCard.locator("time[data-remix-created-at]")).toHaveAttribute(
    "datetime",
    secondParent.createdAt,
  );
});

test("task creation time stays visible without squeezing a narrow title", async ({
  page,
}) => {
  const parent = mockRemixJob({
    id: "timestamp_parent",
    title: "A deliberately long Remix task title that still needs room on mobile",
    status: "PROCESSING",
    createdAt: "2026-07-15T07:00:00Z",
    updatedAt: "2026-07-15T08:30:00Z",
  });
  await mockBootstrap(page, () => [parent]);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/remix");

  const taskCard = page.locator('[data-remix-task-card="job:timestamp_parent"]');
  const createdTime = taskCard.locator("time[data-remix-created-at]");
  const title = taskCard.getByRole("heading", { name: parent.title });

  await expect(taskCard).toBeVisible();
  await expect(createdTime).toBeVisible();
  await expect(createdTime).toHaveAttribute("datetime", parent.createdAt);
  await expect(createdTime).toHaveAttribute(
    "title",
    /Created:[\s\S]*Updated:/,
  );
  await expect(title).toBeVisible();

  const titleBox = await title.boundingBox();
  expect(titleBox).not.toBeNull();
  expect(titleBox?.width ?? 0).toBeGreaterThan(180);
  await expectNoHorizontalOverflow(page);
});

test("light task titles and numeric metadata keep the shell typeface", async ({
  page,
}) => {
  const parent = mockRemixJob({
    id: "typography_parent",
    title: "Typography task",
    status: "PROCESSING",
  });
  await mockBootstrap(page, () => [
    parent,
    mockRemixJob({
      id: "typography_variant_1",
      title: parent.title,
      parentJobId: parent.id,
      variantIndex: 1,
      status: "QUEUED",
    }),
  ]);
  await page.goto("/remix");
  await page.getByRole("button", { name: "Light Mode" }).click();

  const shell = page.locator("[data-spatial-shell]");
  const taskCard = page.locator(
    '[data-remix-task-card="job:typography_parent"]',
  );
  const title = taskCard.getByRole("heading", { name: "Typography task" });
  const numericMetadata = taskCard.getByText("0/1 complete", {
    exact: true,
  }).first();
  await expect(taskCard).toBeVisible();
  await expect(title).toBeVisible();
  await expect(numericMetadata).toBeVisible();

  const [shellType, titleType, metadataType] = await Promise.all(
    [shell, title, numericMetadata].map((locator) =>
      locator.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          family: style.fontFamily,
          numeric: style.fontVariantNumeric,
        };
      }),
    ),
  );
  expect(titleType.family).toBe(shellType.family);
  expect(metadataType.family).toBe(shellType.family);
  expect(metadataType.family.toLowerCase()).not.toContain("mono");
  expect(metadataType.numeric).toContain("tabular-nums");
});

test("single-job action menu escapes clipping and the variant dialog keeps its footer visible", async ({
  page,
}) => {
  const completed = mockRemixJob({
    id: "portal_completed",
    title: "Portal completed task",
    status: "COMPLETED",
    finalPath: "/tmp/portal-completed.mp4",
  });
  await mockBootstrap(page, () => [completed]);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/remix");

  const moreActions = page.getByRole("button", {
    name: /More actions for Portal completed task/,
  });
  await moreActions.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Retry$/ })).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect(menuBox).not.toBeNull();
  expect(menuBox?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(320);
  expect(menuBox?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual(480);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(moreActions).toBeFocused();

  const createVariants = page.getByRole("button", {
    name: /^Top up this batch$/,
  });
  await createVariants.click();
  const dialog = page.getByRole("dialog", { name: /^Top up this batch$/ });
  const submit = dialog.getByRole("button", { name: /^Top up this batch$/ });
  const cancel = dialog.getByRole("button", { name: /^Cancel$/ });
  await expect(dialog).toBeVisible();
  await expect(submit).toBeVisible();
  await expect(cancel).toBeVisible();
  await waitForMaterialToSettle(dialog);
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(7);
  expect(dialogBox?.y ?? -1).toBeGreaterThanOrEqual(7);
  expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(
    313,
  );
  expect((dialogBox?.y ?? 0) + (dialogBox?.height ?? 0)).toBeLessThanOrEqual(
    473,
  );
  await dialog.getByText("Subtitle placement").scrollIntoViewIfNeeded();
  await expect(dialog.getByText("Subtitle placement")).toBeVisible();
  await expect(submit).toBeVisible();
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect(createVariants).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test("Select all only selects jobs visible in the current task filter", async ({
  page,
}) => {
  const jobs = [
    mockRemixJob({
      id: "visible_running",
      title: "Visible running task",
      status: "PROCESSING",
    }),
    mockRemixJob({
      id: "hidden_completed",
      title: "Hidden completed task",
      status: "COMPLETED",
      finalPath: "/tmp/hidden-completed.mp4",
      createdAt: "2026-07-14T07:00:00Z",
    }),
    mockRemixJob({
      id: "hidden_failed",
      title: "Hidden failed task",
      status: "FAILED",
      errorMessage: "Worker stopped",
      createdAt: "2026-07-13T07:00:00Z",
    }),
  ];
  await mockBootstrap(page, () => jobs);
  await page.goto("/remix");

  await page.getByRole("button", { name: /^Select all$/ }).click();
  for (const checkbox of await page
    .getByRole("checkbox", { name: "Select Visible running task" })
    .all()) {
    await expect(checkbox).toBeChecked();
  }
  await expect(
    page.getByRole("button", { name: /^Pause selected \(1\)$/ }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /^Start selected \(0\)$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Delete selected \(0\)$/ }),
  ).toHaveCount(0);

  await page.getByRole("tab", { name: /Completed/ }).click();
  for (const checkbox of await page
    .getByRole("checkbox", { name: "Select Hidden completed task" })
    .all()) {
    await expect(checkbox).not.toBeChecked();
  }
  await expect(
    page.getByRole("button", { name: /Pause selected/ }),
  ).toHaveCount(0);
});

test("an unselected background failure does not take over Completed review or clear its selection", async ({
  page,
}) => {
  let backgroundStatus: RemixJobStatus = "PROCESSING";
  await mockBootstrap(page, () => [
    mockRemixJob({
      id: "background_task",
      title: "Background task",
      status: backgroundStatus,
    }),
    mockRemixJob({
      id: "completed_review",
      title: "Completed review task",
      status: "COMPLETED",
      finalPath: "/tmp/completed-review.mp4",
      createdAt: "2026-07-14T07:00:00Z",
    }),
  ]);
  await page.goto("/remix");

  const completedTab = page.getByRole("tab", { name: /Completed/ });
  await completedTab.click();
  const completedCheckboxes = page.getByRole("checkbox", {
    name: "Select Completed review task",
  });
  await completedCheckboxes.first().check();
  const deleteSelected = page.getByRole("button", {
    name: /^Delete selected \(1\)$/,
  });
  await expect(deleteSelected).toBeEnabled();

  backgroundStatus = "FAILED";
  await page.getByRole("button", { name: /^Refresh$/ }).click();
  await expect(completedTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("heading", { name: "Completed review task" }),
  ).toBeVisible();
  for (const checkbox of await completedCheckboxes.all()) {
    await expect(checkbox).toBeChecked();
  }
  await expect(deleteSelected).toBeEnabled();
});

test("activity rail counts every recent terminal failure while keeping its list compact", async ({
  page,
}) => {
  const now = Date.now();
  await mockBootstrap(page, () => [
    mockRemixJob({
      id: "recent_failure_one",
      title: "Recent failure one",
      status: "FAILED",
      updatedAt: new Date(now - 1_000).toISOString(),
    }),
    mockRemixJob({
      id: "recent_failure_two",
      title: "Recent failure two",
      status: "FAILED",
      updatedAt: new Date(now - 2_000).toISOString(),
    }),
  ]);
  await mockPopularSource(page);
  await page.goto("/create?mode=remix");

  const activitySummary = page
    .locator("details")
    .filter({ hasText: "Remix worker jobs" })
    .locator("summary");
  await expect(activitySummary).toContainText("2 failed");
});

test("a running task that fails during refresh stays selected in Needs attention", async ({
  page,
}) => {
  let status: RemixJobStatus = "PROCESSING";
  await mockBootstrap(page, () => [
    mockRemixJob({
      id: "transitioning_task",
      title: "Transitioning task",
      status,
    }),
  ]);
  await page.route(
    "**/api/worker/jobs/transitioning_task/retry",
    async (route) => {
      status = "QUEUED";
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          mockRemixJob({
            id: "transitioning_task",
            title: "Transitioning task",
            status,
          }),
        ),
      });
    },
  );
  await page.goto("/remix");

  await expect(page.getByRole("tab", { name: /Running/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "Transitioning task" }),
  ).toBeVisible();

  status = "FAILED";
  await page.getByRole("button", { name: /^Refresh$/ }).click();
  await expect(
    page.getByRole("tab", { name: /Needs attention/ }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("heading", { name: "Transitioning task" }),
  ).toBeVisible();
  await expect(page.getByText("Batch failed")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Retry$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Show details/ })).toHaveCount(
    0,
  );

  await page.getByRole("button", { name: /^Retry$/ }).click();
  await expect(page.getByRole("tab", { name: /Running/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "Transitioning task" }),
  ).toBeVisible();
  const resumedCard = page.locator(
    '[data-remix-task-card="job:transitioning_task"]',
  );
  await expect(resumedCard).toBeVisible();
  await expect(resumedCard).toContainText("Queued");
  await expect(resumedCard).toContainText("0/1 complete");
});

test("failed jobs hide arbitrary internal paths and still explain missing error messages", async ({
  page,
}) => {
  const internalPath = "/data/parkourforge/jobs/42/private-result.json";
  const jobs = [
    mockRemixJob({
      id: "failed_path",
      title: "Path failure",
      status: "FAILED",
      errorMessage: `Renderer crashed while reading ${internalPath}`,
      updatedAt: "2026-07-15T09:00:00Z",
    }),
    mockRemixJob({
      id: "failed_empty",
      title: "Missing reason",
      status: "FAILED",
      updatedAt: "2026-07-15T08:00:00Z",
    }),
  ];
  await mockBootstrap(page, () => jobs);
  await page.goto("/remix");

  await page.getByRole("tab", { name: /Needs attention/ }).click();
  const pathCard = page.locator('[data-remix-task-card="job:failed_path"]');
  const missingCard = page.locator(
    '[data-remix-task-card="job:failed_empty"]',
  );
  await expect(pathCard.getByText("Batch failed")).toBeVisible();
  await expect(missingCard.getByText("Batch failed")).toBeVisible();
  await expect(page.getByText(internalPath, { exact: false })).toHaveCount(0);
  const detailsToggle = pathCard.getByRole("button", {
    name: /^Show details$/,
  });
  await expect(detailsToggle).toHaveAttribute("aria-expanded", "false");
  await detailsToggle.click();
  await expect(
    pathCard.getByRole("button", { name: /^Hide details$/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(pathCard.getByText(internalPath, { exact: false })).toBeVisible();

  await expect(
    missingCard.getByText(
      /Open the task details or server log before retrying/i,
    ),
  ).toBeVisible();
  await expect(
    missingCard.getByRole("button", { name: /^Retry$/ }),
  ).toBeVisible();
  await expect(
    missingCard.getByRole("button", { name: /^Show details$/ }),
  ).toHaveCount(0);
});

test("output preview locks background scrolling and skips invisible video controls on error", async ({
  page,
}) => {
  const completed = mockRemixJob({
    id: "preview_accessibility",
    title: "Preview accessibility task",
    status: "COMPLETED",
    finalPath: "/tmp/preview-accessibility.mp4",
  });
  const previewHref = `/ux-preview-error.mp4?expires=${Math.floor(Date.now() / 1000) + 600}&sig=test`;
  await mockBootstrap(page, () => [completed]);
  await page.route("**/api/library/remix-links", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        links: { preview_accessibility: previewHref },
      }),
    });
  });
  await page.route("**/ux-preview-error.mp4*", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "text/plain",
      body: "preview unavailable",
    });
  });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/remix");

  const preview = page.getByRole("button", { name: /^Preview$/ });
  await preview.click();
  const dialog = page.getByRole("dialog", { name: /Preview remix output/i });
  const close = dialog.getByRole("button", { name: /Close preview/i });
  const retry = dialog.getByRole("button", { name: /Try preview again/i });
  await expect(dialog).toBeVisible();
  await waitForMaterialToSettle(dialog.locator("section"));
  const frameBox = await dialog.locator("section").boundingBox();
  expect(frameBox).not.toBeNull();
  expect(frameBox?.x ?? -1).toBeGreaterThanOrEqual(7);
  expect(frameBox?.y ?? -1).toBeGreaterThanOrEqual(7);
  expect((frameBox?.x ?? 0) + (frameBox?.width ?? 0)).toBeLessThanOrEqual(313);
  expect((frameBox?.y ?? 0) + (frameBox?.height ?? 0)).toBeLessThanOrEqual(473);
  await expect(retry).toBeVisible();
  await expectAtLeast44Px(close);
  await expectAtLeast44Px(retry);
  await expect(close).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .toBe("hidden");

  await close.press("Tab");
  await expect(retry).toBeFocused();
  await retry.press("Shift+Tab");
  await expect(close).toBeFocused();
  await expect(dialog.locator("video")).toHaveAttribute("tabindex", "-1");
  await retry.click();
  await expect(close).toBeFocused();

  await close.click();
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .not.toBe("hidden");
});

test("source preview returns focus, locks scrolling, and hides failed video controls", async ({
  page,
}) => {
  await mockBootstrap(page, () => []);
  await mockPopularSource(page, "/ux-source-preview-error.mp4");
  await page.route("**/ux-source-preview-error.mp4*", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "text/plain",
      body: "source preview unavailable",
    });
  });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/create?mode=remix");

  const preview = page.getByRole("button", { name: /Preview source/i });
  await preview.click();
  const dialog = page.getByRole("dialog", { name: /Preview source video/i });
  const close = dialog.getByRole("button", { name: /Close source preview/i });
  await expect(dialog).toBeVisible();
  await waitForMaterialToSettle(dialog);
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(7);
  expect(dialogBox?.y ?? -1).toBeGreaterThanOrEqual(7);
  expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(313);
  expect((dialogBox?.y ?? 0) + (dialogBox?.height ?? 0)).toBeLessThanOrEqual(473);
  await expect(close).toBeFocused();
  const retry = dialog.getByRole("button", { name: /Try preview again/i });
  await expect(retry).toBeVisible();
  await expectAtLeast44Px(close);
  await expectAtLeast44Px(retry);
  await expect(dialog.locator("video")).toHaveAttribute("tabindex", "-1");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .toBe("hidden");

  await retry.click();
  await expect(close).toBeFocused();

  await close.click();
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .not.toBe("hidden");
});
