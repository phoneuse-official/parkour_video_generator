const state = {
  bootstrap: null,
  inputMode: "topic",
  projectMode: "growth",
  sceneEngineMode: "fast",
  styleId: "educational",
  durationId: "30",
  backgroundIndex: 0,
  searchProvider: "gpt_search",
  searchMode: "image-first",
  subtitleTemplateId: "signal-yellow",
  subtitlePosition: "center",
  soundEffectsEnabled: true,
  assets: [],
  latestPlan: null,
  sceneMediaOverrides: [],
  sceneEdits: [],
  bridgeEdit: null,
  visualDirectorReport: [],
  visualDirectorQa: null,
  visualDirectorRunning: false,
  visualDirectorStartedForPlan: false,
  activeDirectorJobId: "",
  directorPolling: false,
  activeStep: "setupStep",
  referenceAssetId: "",
  referenceAudioMode: "paced",
  activeRenderJobId: "",
  activeRenderStartedAt: 0,
  renderPolling: false,
  debugLog: [],
};

const WORKSPACE_STORAGE_KEY = "projectx_workspace_v1";
const DEBUG_LOG_STORAGE_KEY = "projectx_debug_log_v1";
const MAX_DEBUG_LOG_ENTRIES = 250;

const STEP_CONFIG = [
  { id: "setupStep", kicker: "Step 1 / 5", title: "Setup", hint: "Define the input, style, and background first." },
  { id: "castStep", kicker: "Step 2 / 5", title: "Character", hint: "Confirm the cast, caption style, and voice tone." },
  { id: "scriptStep", kicker: "Step 3 / 5", title: "Script", hint: "Generate hooks and review the scene-by-scene script." },
  { id: "mediaStep", kicker: "Step 4 / 5", title: "Scenes & Media", hint: "Assign visuals and adjust each scene before rendering." },
  { id: "previewStep", kicker: "Step 5 / 5", title: "Preview", hint: "Render and review the current video output." },
];

const els = {
  modelBadge: document.getElementById("modelBadge"),
  currentStepKicker: document.getElementById("currentStepKicker"),
  currentStepTitle: document.getElementById("currentStepTitle"),
  currentStepHint: document.getElementById("currentStepHint"),
  prevStep: document.getElementById("prevStep"),
  nextStep: document.getElementById("nextStep"),
  topicInputWrap: document.getElementById("topicInputWrap"),
  scriptInputWrap: document.getElementById("scriptInputWrap"),
  referenceInputWrap: document.getElementById("referenceInputWrap"),
  referenceAudioModes: document.getElementById("referenceAudioModes"),
  softAdPanel: document.getElementById("softAdPanel"),
  inputModes: document.getElementById("inputModes"),
  topicInput: document.getElementById("topicInput"),
  scriptInput: document.getElementById("scriptInput"),
  referenceUrl: document.getElementById("referenceUrl"),
  referenceVideoUpload: document.getElementById("referenceVideoUpload"),
  referenceAssetSelect: document.getElementById("referenceAssetSelect"),
  referenceStatus: document.getElementById("referenceStatus"),
  projectModes: document.getElementById("projectModes"),
  sceneEngineModes: document.getElementById("sceneEngineModes"),
  styles: document.getElementById("styles"),
  durations: document.getElementById("durations"),
  backgrounds: document.getElementById("backgrounds"),
  subtitleTemplates: document.getElementById("subtitleTemplates"),
  subtitlePositions: document.getElementById("subtitlePositions"),
  soundEffectModes: document.getElementById("soundEffectModes"),
  searchProviders: document.getElementById("searchProviders"),
  searchModes: document.getElementById("searchModes"),
  characters: document.getElementById("characters"),
  productName: document.getElementById("productName"),
  productSummary: document.getElementById("productSummary"),
  productUrl: document.getElementById("productUrl"),
  targetAudience: document.getElementById("targetAudience"),
  ctaText: document.getElementById("ctaText"),
  assetUpload: document.getElementById("assetUpload"),
  clearAssets: document.getElementById("clearAssets"),
  resetProject: document.getElementById("resetProject"),
  assets: document.getElementById("assets"),
  captureUrl: document.getElementById("captureUrl"),
  captureDesktop: document.getElementById("captureDesktop"),
  captureMobile: document.getElementById("captureMobile"),
  captureClip: document.getElementById("captureClip"),
  captureStatus: document.getElementById("captureStatus"),
  searchQuery: document.getElementById("searchQuery"),
  searchAssets: document.getElementById("searchAssets"),
  searchAndImport: document.getElementById("searchAndImport"),
  autoSourceAssets: document.getElementById("autoSourceAssets"),
  searchStatus: document.getElementById("searchStatus"),
  searchResults: document.getElementById("searchResults"),
  directorStatus: document.getElementById("directorStatus"),
  fixSceneAssets: document.getElementById("fixSceneAssets"),
  directorProgress: document.getElementById("directorProgress"),
  directorProgressText: document.getElementById("directorProgressText"),
  previewText: document.getElementById("previewText"),
  previewStewie: document.getElementById("previewStewie"),
  previewPeter: document.getElementById("previewPeter"),
  previewStatus: document.getElementById("previewStatus"),
  previewAudio: document.getElementById("previewAudio"),
  generatePlan: document.getElementById("generatePlan"),
  regenerateScript: document.getElementById("regenerateScript"),
  regenerateHooks: document.getElementById("regenerateHooks"),
  addScene: document.getElementById("addScene"),
  renderMvp: document.getElementById("renderMvp"),
  scriptStatus: document.getElementById("scriptStatus"),
  results: document.getElementById("results"),
  hookResults: document.getElementById("hookResults"),
  planMeta: document.getElementById("planMeta"),
  renderStatus: document.getElementById("renderStatus"),
  renderPreview: document.getElementById("renderPreview"),
  renderLink: document.getElementById("renderLink"),
  refreshMediaPlan: document.getElementById("refreshMediaPlan"),
  mediaPlanResults: document.getElementById("mediaPlanResults"),
  stepLinks: Array.from(document.querySelectorAll("[data-step-link]")),
  stepSections: Array.from(document.querySelectorAll(".wizard-step")),
};

function captureUiState() {
  return {
    topicInput: els.topicInput?.value || "",
    scriptInput: els.scriptInput?.value || "",
    referenceUrl: els.referenceUrl?.value || "",
    productName: els.productName?.value || "",
    productSummary: els.productSummary?.value || "",
    productUrl: els.productUrl?.value || "",
    targetAudience: els.targetAudience?.value || "",
    ctaText: els.ctaText?.value || "",
    captureUrl: els.captureUrl?.value || "",
    searchQuery: els.searchQuery?.value || "",
  };
}

function samePlanShape(a, b) {
  const aScenes = Array.isArray(a?.scenes) ? a.scenes : [];
  const bScenes = Array.isArray(b?.scenes) ? b.scenes : [];
  if (aScenes.length !== bScenes.length) return false;
  if (!aScenes.length && !bScenes.length) return true;
  return aScenes.every((scene, index) => {
    const other = bScenes[index] || {};
    return String(scene?.line || "").trim() === String(other?.line || "").trim()
      && String(scene?.visual || "").trim() === String(other?.visual || "").trim()
      && String(scene?.purpose || "").trim() === String(other?.purpose || "").trim();
  });
}

function applyUiState(ui = {}) {
  if (els.topicInput) els.topicInput.value = ui.topicInput || "";
  if (els.scriptInput) els.scriptInput.value = ui.scriptInput || "";
  if (els.referenceUrl) els.referenceUrl.value = ui.referenceUrl || "";
  if (els.productName) els.productName.value = ui.productName || "";
  if (els.productSummary) els.productSummary.value = ui.productSummary || "";
  if (els.productUrl) els.productUrl.value = ui.productUrl || "";
  if (els.targetAudience) els.targetAudience.value = ui.targetAudience || "";
  if (els.ctaText) els.ctaText.value = ui.ctaText || "";
  if (els.captureUrl) els.captureUrl.value = ui.captureUrl || "";
  if (els.searchQuery) els.searchQuery.value = ui.searchQuery || "";
}

function persistWorkspaceState() {
  try {
    const payload = {
      state: {
        inputMode: state.inputMode,
        projectMode: state.projectMode,
        sceneEngineMode: state.sceneEngineMode,
        styleId: state.styleId,
        durationId: state.durationId,
        backgroundIndex: state.backgroundIndex,
        searchProvider: state.searchProvider,
        searchMode: state.searchMode,
        subtitleTemplateId: state.subtitleTemplateId,
        subtitlePosition: state.subtitlePosition,
        assets: state.assets,
        latestPlan: state.latestPlan,
        sceneMediaOverrides: state.sceneMediaOverrides,
        sceneEdits: state.sceneEdits,
        bridgeEdit: state.bridgeEdit,
        visualDirectorReport: state.visualDirectorReport,
        visualDirectorQa: state.visualDirectorQa,
        visualDirectorRunning: state.visualDirectorRunning,
        visualDirectorStartedForPlan: state.visualDirectorStartedForPlan,
        activeDirectorJobId: state.activeDirectorJobId,
        activeStep: state.activeStep,
        referenceAssetId: state.referenceAssetId,
        referenceAudioMode: state.referenceAudioMode,
        soundEffectsEnabled: state.soundEffectsEnabled,
        activeRenderJobId: state.activeRenderJobId,
        activeRenderStartedAt: state.activeRenderStartedAt,
        projectCleared: state.projectCleared,
        characterId: state.characterId,
      },
      ui: captureUiState(),
      savedAt: Date.now(),
    };
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn("Failed to persist workspace state", error);
  }
}

function restoreWorkspaceState() {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return;
    const payload = JSON.parse(raw);
    const saved = payload?.state || {};
    Object.assign(state, {
      inputMode: saved.inputMode || state.inputMode,
      projectMode: saved.projectMode || state.projectMode,
      sceneEngineMode: saved.sceneEngineMode || state.sceneEngineMode,
      styleId: saved.styleId || state.styleId,
      durationId: saved.durationId || state.durationId,
      backgroundIndex: Number.isFinite(saved.backgroundIndex) ? saved.backgroundIndex : state.backgroundIndex,
      searchProvider: saved.searchProvider || state.searchProvider,
      searchMode: saved.searchMode || state.searchMode,
      subtitleTemplateId: saved.subtitleTemplateId || state.subtitleTemplateId,
      subtitlePosition: saved.subtitlePosition || state.subtitlePosition,
      assets: Array.isArray(saved.assets) ? saved.assets : [],
      latestPlan: saved.latestPlan || null,
      sceneMediaOverrides: Array.isArray(saved.sceneMediaOverrides) ? saved.sceneMediaOverrides : [],
      sceneEdits: Array.isArray(saved.sceneEdits) ? saved.sceneEdits : [],
      bridgeEdit: saved.bridgeEdit || null,
      visualDirectorReport: Array.isArray(saved.visualDirectorReport) ? saved.visualDirectorReport : [],
      visualDirectorQa: saved.visualDirectorQa || null,
      visualDirectorRunning: false,
      // If director ran before but no assets survived (e.g. page reload after clear),
      // reset the flag so it re-runs when the user enters Step 4.
      visualDirectorStartedForPlan: Boolean(saved.visualDirectorStartedForPlan) && (Array.isArray(saved.assets) && saved.assets.length > 0),
      activeDirectorJobId: saved.activeDirectorJobId || "",
      activeStep: saved.activeStep || state.activeStep,
      referenceAssetId: saved.referenceAssetId || "",
      referenceAudioMode: saved.referenceAudioMode || "paced",
      soundEffectsEnabled: saved.soundEffectsEnabled !== false,
      activeRenderJobId: saved.activeRenderJobId || "",
      activeRenderStartedAt: Number(saved.activeRenderStartedAt || 0),
      projectCleared: Boolean(saved.projectCleared),
      characterId: saved.characterId || "peter",
    });
    applyUiState(payload?.ui || {});
  } catch (error) {
    console.warn("Failed to restore workspace state", error);
  }
}

function summarizeForDebug(value, depth = 0) {
  if (value == null) return value;
  if (depth >= 2) {
    if (Array.isArray(value)) return `<array len=${value.length}>`;
    if (typeof value === "object") return `<object keys=${Object.keys(value).length}>`;
  }
  if (Array.isArray(value)) {
    return {
      len: value.length,
      sample: value.slice(0, 3).map((item) => summarizeForDebug(item, depth + 1)),
    };
  }
  if (typeof value === "object") {
    const summary = {};
    Object.entries(value).slice(0, 10).forEach(([key, item]) => {
      summary[key] = summarizeForDebug(item, depth + 1);
    });
    const extraKeys = Object.keys(value).length - Object.keys(summary).length;
    if (extraKeys > 0) summary.__extraKeys = extraKeys;
    return summary;
  }
  if (typeof value === "string") {
    const text = value.trim();
    return text.length <= 180 ? text : `${text.slice(0, 179)}…`;
  }
  return value;
}

function persistDebugLog() {
  try {
    const trimmed = (state.debugLog || []).slice(-MAX_DEBUG_LOG_ENTRIES);
    state.debugLog = trimmed;
    window.localStorage.setItem(DEBUG_LOG_STORAGE_KEY, JSON.stringify(trimmed));
  } catch (error) {
    console.warn("Failed to persist debug log", error);
  }
}

function restoreDebugLog() {
  try {
    const raw = window.localStorage.getItem(DEBUG_LOG_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.debugLog = Array.isArray(parsed) ? parsed.slice(-MAX_DEBUG_LOG_ENTRIES) : [];
  } catch (error) {
    console.warn("Failed to restore debug log", error);
  }
}

function stateSummary() {
  return {
    activeStep: state.activeStep,
    inputMode: state.inputMode,
    projectMode: state.projectMode,
    sceneCount: state.latestPlan?.scenes?.length || 0,
    assetCount: state.assets.length,
    overrideCount: state.sceneMediaOverrides.length,
    visualDirectorRunning: state.visualDirectorRunning,
    activeDirectorJobId: state.activeDirectorJobId,
    activeRenderJobId: state.activeRenderJobId,
  };
}

function addDebugLog(level, event, details = {}) {
  const entry = {
    id: `debug_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
    ts: new Date().toISOString(),
    level,
    event,
    step: state.activeStep,
    details: summarizeForDebug(details),
  };
  state.debugLog = [...(state.debugLog || []), entry].slice(-MAX_DEBUG_LOG_ENTRIES);
  persistDebugLog();
  const fn = level === "error" ? console.error : (level === "warn" ? console.warn : console.log);
  fn("[projectx]", event, entry.details);
  return entry;
}

function clearDebugLog() {
  state.debugLog = [];
  persistDebugLog();
}

function summarizeRequestBody(body, headers = {}) {
  if (!body) return null;
  if (body instanceof FormData) {
    return Array.from(body.entries()).map(([key, value]) => ({
      key,
      value: value?.name || value?.constructor?.name || typeof value,
    }));
  }
  const contentType = headers["Content-Type"] || headers["content-type"] || "";
  if (typeof body === "string" && contentType.includes("application/json")) {
    try {
      return summarizeForDebug(JSON.parse(body));
    } catch (_) {
      return body.slice(0, 180);
    }
  }
  if (typeof body === "string") return body.slice(0, 180);
  return body?.constructor?.name || typeof body;
}

function logAction(action, details = {}, level = "info") {
  return addDebugLog(level, `action:${action}`, { ...details, state: stateSummary() });
}

async function request(url, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const startedAt = Date.now();
  addDebugLog("info", "request:start", {
    method,
    url,
    headers: Object.keys(options.headers || {}),
    body: summarizeRequestBody(options.body, options.headers || {}),
  });
  let response;
  let payload = {};
  try {
    response = await fetch(url, options);
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    addDebugLog("error", "request:network_error", {
      method,
      url,
      durationMs: Date.now() - startedAt,
      error: error.message,
    });
    throw error;
  }
  const requestId = response.headers.get("X-Request-ID") || payload.requestId || "";
  const durationMs = Date.now() - startedAt;
  if (!response.ok) {
    addDebugLog("error", "request:error", {
      method,
      url,
      status: response.status,
      durationMs,
      requestId,
      response: payload,
    });
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.requestId = requestId;
    error.status = response.status;
    throw error;
  }
  addDebugLog("info", "request:success", {
    method,
    url,
    status: response.status,
    durationMs,
    requestId,
  });
  return payload;
}

function formatDirectorProgress(progress = {}) {
  const stage = String(progress.stage || "").trim();
  const message = String(progress.message || "").trim();
  const current = Number(progress.current || 0);
  const total = Number(progress.total || 0);
  const sceneIndex = Number.isFinite(Number(progress.sceneIndex)) ? Number(progress.sceneIndex) : null;
  const sceneLabel = sceneIndex != null && sceneIndex >= 0 ? `scene ${sceneIndex + 1}` : "";
  if (total > 0 && current > 0 && current <= total) {
    return `${message || "Visual director is working..."} (${current}/${total}${sceneLabel ? ` · ${sceneLabel}` : ""})`;
  }
  if (stage === "queued") return message || "Scene sourcing is queued.";
  if (sceneLabel) return `${message || "Visual director is working..."} (${sceneLabel})`;
  return message || "Visual director is working...";
}

function setDirectorProgress(progress = {}, { visible = true } = {}) {
  if (els.directorProgress) els.directorProgress.hidden = !visible;
  if (els.directorProgressText) els.directorProgressText.textContent = formatDirectorProgress(progress);
}

function renderSegmented(target, items, selectedId, onSelect) {
  target.innerHTML = "";
  target.classList.toggle("visual-segmented", items.some((item) => item.previewUrl));
  items.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = selectedId === item.id ? "active" : "";
    if (item.previewUrl) {
      button.classList.add("segment-card");
      button.innerHTML = `
        <img class="option-thumb" src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.name)}">
        <span class="option-copy">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.description || "")}</span>
        </span>
      `;
    } else {
      button.textContent = item.name;
    }
    button.addEventListener("click", () => onSelect(item.id));
    target.appendChild(button);
  });
}

function renderChoiceList(target, items, selectedId, onSelect) {
  target.innerHTML = "";
  target.classList.toggle("visual-choice-grid", items.some((item) => item.previewUrl));
  items.forEach((item) => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = `choice ${selectedId === item.id ? "active" : ""}`;
    node.innerHTML = item.previewUrl ? `
      <img class="choice-thumb" src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.name)}">
      <div class="choice-copy">
        <strong>${item.name}</strong>
        <div>${escapeHtml(item.description || item.role || "")}</div>
      </div>
    ` : `<strong>${item.name}</strong><div>${escapeHtml(item.description || item.role || "")}</div>`;
    node.addEventListener("click", () => onSelect(item.id));
    target.appendChild(node);
  });
}

function renderCharacters(characters = []) {
  // Stewie is always fixed. Right-slot characters (peter variants) are selectable.
  if (!state.characterId) state.characterId = "peter";
  els.characters.innerHTML = characters.map((item) => {
    const isRight = item.slot === "right";
    const isSelected = isRight ? state.characterId === item.id : true;
    const cls = isRight
      ? `choice${isSelected ? " active" : ""}`
      : "choice choice-locked active";
    return `
    <div class="${cls}" data-character-id="${escapeHtml(item.id)}">
      ${item.previewUrl ? `<img class="choice-thumb" src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.name)}">` : ""}
      <div class="choice-copy">
        <strong>${escapeHtml(item.name)}</strong>
        <div>${escapeHtml(item.description || "")}</div>
        <div class="subtle">${escapeHtml(item.slot || "")} side</div>
      </div>
    </div>`;
  }).join("");
  els.characters.querySelectorAll("[data-character-id]").forEach((node) => {
    const id = node.getAttribute("data-character-id");
    const char = characters.find((c) => c.id === id);
    if (char?.slot === "right") {
      node.addEventListener("click", () => {
        state.characterId = id;
        persistWorkspaceState();
        renderCharacters(characters);
      });
    }
  });
}

function setEmptyState(target, message) {
  if (!target) return;
  target.className = "results empty";
  target.textContent = message;
}

function renderUiState() {
  if (els.topicInputWrap) els.topicInputWrap.hidden = state.inputMode !== "topic";
  if (els.scriptInputWrap) els.scriptInputWrap.hidden = state.inputMode !== "script";
  if (els.referenceInputWrap) els.referenceInputWrap.hidden = state.inputMode !== "reference";
  if (els.softAdPanel) els.softAdPanel.hidden = state.projectMode !== "ad";
  renderStepState();
}

async function maybeStartVisualDirectorForMediaStep(stepId) {
  if (stepId !== "mediaStep") return;
  if (!state.latestPlan) return;
  if (state.visualDirectorRunning) return;
  const hasDirectorReport = Array.isArray(state.visualDirectorReport) && state.visualDirectorReport.length > 0;
  if (hasDirectorReport || state.activeDirectorJobId) return;
  // Only auto-run when the user has a plan but no sourced scene result at all.
  const hasAssets = state.assets.length > 0;
  if (state.visualDirectorStartedForPlan && hasAssets) return;
  if (els.directorStatus) els.directorStatus.textContent = "Visual director is generating scene visuals...";
  els.searchStatus.textContent = "Visual director is generating scene visuals...";
  renderUiState();
  try {
    await runVisualDirector(false);
  } finally {
    state.visualDirectorRunning = false;
    renderUiState();
  }
}

async function setActiveStep(stepId) {
  if (!STEP_CONFIG.find((item) => item.id === stepId)) return;
  logAction("set_active_step", { targetStep: stepId });
  state.activeStep = stepId;
  renderStepState();
  persistWorkspaceState();
  await maybeStartVisualDirectorForMediaStep(stepId);
}

async function shiftStep(direction) {
  const index = STEP_CONFIG.findIndex((item) => item.id === state.activeStep);
  const nextIndex = Math.min(STEP_CONFIG.length - 1, Math.max(0, index + direction));
  await setActiveStep(STEP_CONFIG[nextIndex].id);
}

function renderStepState() {
  const current = STEP_CONFIG.find((item) => item.id === state.activeStep) || STEP_CONFIG[0];
  els.stepSections.forEach((section) => {
    section.hidden = section.id !== current.id;
  });
  els.stepLinks.forEach((button) => {
    button.classList.toggle("active", button.getAttribute("data-step-link") === current.id);
  });
  if (els.currentStepKicker) els.currentStepKicker.textContent = current.kicker;
  if (els.currentStepTitle) els.currentStepTitle.textContent = current.title;
  if (els.currentStepHint) els.currentStepHint.textContent = current.hint;
  if (els.prevStep) els.prevStep.disabled = STEP_CONFIG[0].id === current.id;
  // Disable Next on steps 2-3 if no plan yet — prevents entering Step 4 with stale/null plan
  const needsPlan = ["castStep", "scriptStep"].includes(current.id);
  if (els.nextStep) els.nextStep.disabled = STEP_CONFIG[STEP_CONFIG.length - 1].id === current.id || (needsPlan && !state.latestPlan);
  if (els.generatePlan) els.generatePlan.hidden = !["setupStep", "scriptStep"].includes(current.id);
  if (els.generatePlan) {
    if (current.id === "scriptStep" && state.latestPlan) {
      els.generatePlan.textContent = state.visualDirectorStartedForPlan ? "Go to Scenes" : "Generate Scenes";
      els.generatePlan.title = "Use the approved script and start Step 4 scene sourcing.";
    } else {
      els.generatePlan.textContent = "Generate Script";
      els.generatePlan.title = "Generate a new script plan from the current inputs.";
    }
  }
  if (els.refreshMediaPlan) els.refreshMediaPlan.hidden = !["scriptStep", "mediaStep"].includes(current.id);
  if (els.renderMvp) els.renderMvp.hidden = !["mediaStep", "previewStep"].includes(current.id);
  if (els.renderMvp) {
    const directorStillRunning = state.visualDirectorRunning;
    const qa = state.visualDirectorQa || {};
    const retryCount = Array.isArray(qa.retrySuggestions) ? qa.retrySuggestions.length : 0;
    const score = Number(qa.score || 0);
    const blockedByQa = qa && (qa.readiness === "weak" || (score > 0 && score < 60) || retryCount > 0);
    els.renderMvp.disabled = directorStillRunning;
    els.renderMvp.title = directorStillRunning
      ? "Wait for visual director to finish before rendering"
      : blockedByQa
        ? "Visual director marked weak scenes. Render will continue in force mode so you can inspect the cut."
        : "";
    els.renderMvp.textContent = directorStillRunning ? "Sourcing visuals…" : "Render";
  }
}

function renderAssets() {
  if (!state.assets.length) {
    els.assets.className = "results empty";
    els.assets.textContent = "No assets uploaded.";
    renderReferenceAssetOptions();
    return;
  }
  els.assets.className = "results";
  els.assets.innerHTML = state.assets.map((asset, index) => {
    const thumb = asset.previewImageUrl || (((asset.mediaType || "").startsWith("image/")) ? asset.url : "");
    const isVideo = (asset.mediaType || "").startsWith("video/");
    return `
      <div class="asset-card">
        <a href="${asset.url}" target="_blank" class="asset-link">
          ${isVideo ? `<video class="asset-thumb" src="${escapeHtml(asset.url)}" muted playsinline loop></video>` : (thumb ? `<img class="asset-thumb" src="${escapeHtml(thumb)}" alt="${escapeHtml(asset.filename)}">` : `<div class="asset-thumb asset-thumb-empty">ASSET</div>`)}
        </a>
        <strong>${escapeHtml(asset.filename)}</strong>
        <div>${escapeHtml(asset.mediaType || "")}</div>
        <div class="subtle">Asset ${index + 1}</div>
      </div>
    `;
  }).join("");
  renderReferenceAssetOptions();
}

function renderReferenceAssetOptions() {
  if (!els.referenceAssetSelect) return;
  const videoAssets = state.assets.filter((asset) => (asset.mediaType || "").startsWith("video/"));
  els.referenceAssetSelect.innerHTML = [
    `<option value="">None</option>`,
    ...videoAssets.map((asset) => `<option value="${escapeHtml(asset.id)}" ${state.referenceAssetId === asset.id ? "selected" : ""}>${escapeHtml(asset.filename || asset.id)}</option>`),
  ].join("");
  if (els.referenceStatus) {
    if (state.referenceAssetId) {
      const match = videoAssets.find((asset) => asset.id === state.referenceAssetId);
      els.referenceStatus.textContent = match ? `Using uploaded reference video: ${match.filename}` : "Selected reference video is missing.";
    } else if ((els.referenceUrl?.value || "").trim()) {
      els.referenceStatus.textContent = "Using reel URL as the reference source.";
    } else {
      els.referenceStatus.textContent = "No reference source selected.";
    }
  }
}

function renderScriptPlan(plan, raw = "") {
  const scenes = plan?.scenes || [];
  const hooks = plan?.hooks || [];
  const notes = plan?.notes || [];
  const bridge = plan?.bridge || null;
  const speedOptions = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
  if (!scenes.length) {
    setEmptyState(els.results, "No script scenes yet.");
  } else {
    els.results.className = "results";
    els.results.innerHTML = scenes.map((scene, index) => `
      <div class="result-card script-scene-card">
        <div class="scene-head">
          <strong>Scene ${index + 1}</strong>
          <span class="subtle">${escapeHtml(scene.speaker || "")} · ${escapeHtml(scene.purpose || "")}</span>
        </div>
        <label class="scene-select-wrap">
          <span class="subtle">Speaker</span>
          <select data-script-scene-speaker="${index}">
            <option value="Stewie" ${String(scene.speaker || "") === "Stewie" ? "selected" : ""}>Stewie</option>
            <option value="Peter" ${String(scene.speaker || "") === "Peter" ? "selected" : ""}>Peter</option>
          </select>
        </label>
        <label class="scene-select-wrap">
          <span class="subtle">Scene Copy</span>
          <textarea data-script-scene-line="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.line || "")}</textarea>
        </label>
        <label class="scene-select-wrap">
          <span class="subtle">Scene Visual</span>
          <textarea data-script-scene-visual="${index}" class="scene-textarea" rows="2">${escapeHtml(scene.visual || "")}</textarea>
        </label>
        <div class="scene-voice-row">
          <div class="scene-speed-group" role="group" aria-label="TTS speed for scene ${index + 1}">
            ${speedOptions.map((speed) => `
              <button
                type="button"
                class="ghost ${Math.abs(getSceneTtsSpeed(index, scene) - speed) < 0.01 ? "active" : ""}"
                data-script-scene-speed="${index}"
                data-speed="${speed}"
              >${speed}x</button>
            `).join("")}
          </div>
          <div class="actions scene-actions-row">
            <button type="button" class="ghost" data-script-scene-preview="${index}">Preview TTS</button>
          </div>
        </div>
        <div class="subtle scene-inline-status" data-scene-status="${index}"></div>
      </div>
    `).join("");
    scenes.forEach((_, index) => {
      const speakerInput = els.results.querySelector(`[data-script-scene-speaker="${index}"]`);
      const lineInput = els.results.querySelector(`[data-script-scene-line="${index}"]`);
      const visualInput = els.results.querySelector(`[data-script-scene-visual="${index}"]`);
      const previewBtn = els.results.querySelector(`[data-script-scene-preview="${index}"]`);
      const speedButtons = els.results.querySelectorAll(`[data-script-scene-speed="${index}"]`);
      if (speakerInput) {
        speakerInput.addEventListener("change", (event) => {
          upsertSceneEdit(index, { speaker: event.target.value });
        });
      }
      if (lineInput) {
        lineInput.addEventListener("change", (event) => {
          upsertSceneEdit(index, { line: event.target.value });
        });
      }
      if (visualInput) {
        visualInput.addEventListener("change", (event) => {
          upsertSceneEdit(index, { visual: event.target.value });
        });
      }
      speedButtons.forEach((button) => {
        button.addEventListener("click", () => {
          const speed = Number(button.getAttribute("data-speed") || "1");
          upsertSceneEdit(index, { ttsSpeed: speed });
          renderScriptPlan(getWorkingPlan() || state.latestPlan, raw);
        });
      });
      if (previewBtn) {
        previewBtn.addEventListener("click", () => {
          previewSceneTts(index);
        });
      }
    });
  }

  if (!hooks.length) {
    setEmptyState(els.hookResults, "No hooks yet.");
  } else {
    els.hookResults.className = "results";
    els.hookResults.innerHTML = hooks.map((hook, index) => `
      <div class="result-card hook-card">
        <div class="hook-card-text">${escapeHtml(hook)}</div>
        <button type="button" class="ghost hook-use-btn" data-hook-index="${index}">Use this hook</button>
      </div>
    `).join("");
    els.hookResults.querySelectorAll(".hook-use-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hookText = hooks[parseInt(btn.dataset.hookIndex, 10)];
        if (!hookText) return;
        // Apply to Scene 1 line
        upsertSceneEdit(0, { line: hookText });
        const lineInput = els.results.querySelector('[data-script-scene-line="0"]');
        if (lineInput) {
          lineInput.value = hookText;
          // visual flash to confirm
          lineInput.style.outline = "2px solid var(--accent)";
          setTimeout(() => { lineInput.style.outline = ""; }, 1200);
        }
        persistWorkspaceState();
      });
    });
  }

  const metaCards = [];
  if (bridge?.enabled) {
    metaCards.push(`
      <div class="result-card">
        <strong>Bridge</strong>
        <label class="scene-select-wrap">
          <span class="subtle">Bridge Copy</span>
          <textarea data-bridge-text class="scene-textarea" rows="3">${escapeHtml((state.bridgeEdit?.text ?? bridge.text) || "")}</textarea>
        </label>
        <label class="scene-select-wrap">
          <span class="subtle">CTA Copy</span>
          <textarea data-bridge-cta class="scene-textarea" rows="2">${escapeHtml((state.bridgeEdit?.cta ?? bridge.cta) || "")}</textarea>
        </label>
      </div>
    `);
  }
  notes.forEach((note) => {
    metaCards.push(`<div class="result-card">${escapeHtml(note)}</div>`);
  });
  if (raw) {
    metaCards.push(`<div class="result-card"><strong>Raw model output</strong><pre>${escapeHtml(raw)}</pre></div>`);
  }
  if (!metaCards.length) {
    setEmptyState(els.planMeta, "No bridge or notes yet.");
  } else {
    els.planMeta.className = "results";
    els.planMeta.innerHTML = metaCards.join("");
    const bridgeText = els.planMeta.querySelector("[data-bridge-text]");
    const bridgeCta = els.planMeta.querySelector("[data-bridge-cta]");
    if (bridgeText) {
      bridgeText.addEventListener("change", (event) => {
        state.bridgeEdit = {
          ...(state.bridgeEdit || {}),
          text: event.target.value,
          enabled: true,
        };
      });
    }
    if (bridgeCta) {
      bridgeCta.addEventListener("change", (event) => {
        state.bridgeEdit = {
          ...(state.bridgeEdit || {}),
          cta: event.target.value,
          enabled: true,
        };
      });
    }
  }
}

function adBriefPayload() {
  return {
    productName: els.productName.value,
    productSummary: els.productSummary.value,
    productUrl: els.productUrl.value,
    targetAudience: els.targetAudience.value,
    ctaText: els.ctaText.value,
    assetIds: state.assets.map((asset) => asset.id),
  };
}

function getSceneEditsPayload() {
  return state.sceneEdits.filter((item) => item && (
    item.line ||
    item.visual ||
    item.speaker ||
    typeof item.ttsSpeed === "number"
  ));
}

function upsertSceneEdit(sceneIndex, patch) {
  const current = state.sceneEdits.find((item) => item.sceneIndex === sceneIndex) || { sceneIndex };
  const nextItem = { ...current, ...patch, sceneIndex };
  const filtered = state.sceneEdits.filter((item) => item.sceneIndex !== sceneIndex);
  if (
    (nextItem.line || "").trim() ||
    (nextItem.visual || "").trim() ||
    (nextItem.speaker || "").trim() ||
    typeof nextItem.ttsSpeed === "number"
  ) {
    filtered.push(nextItem);
  }
  state.sceneEdits = filtered.sort((a, b) => a.sceneIndex - b.sceneIndex);
  persistWorkspaceState();
}

function getSceneTtsSpeed(sceneIndex, scene = null) {
  const edit = state.sceneEdits.find((item) => item.sceneIndex === sceneIndex);
  const value = Number(edit?.ttsSpeed ?? scene?.ttsSpeed ?? 1.0);
  return Number.isFinite(value) ? value : 1.0;
}

async function previewSceneTts(sceneIndex) {
  const workingPlan = getWorkingPlan();
  const scene = workingPlan?.scenes?.[sceneIndex];
  if (!scene) return;
  const speaker = String(scene.speaker || "Stewie");
  const characterId = speaker.toLowerCase().includes("peter") ? "peter" : "stewie";
  const text = String(scene.line || "").trim();
  if (!text) {
    setSceneStatus(sceneIndex, "Scene text is empty.");
    return;
  }
  const speed = getSceneTtsSpeed(sceneIndex, scene);
  setSceneStatus(sceneIndex, `Rendering preview at ${speed.toFixed(1)}x...`);
  try {
    const payload = await request("/api/tts/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ characterId, text, speed }),
    });
    els.previewAudio.src = payload.audioUrl;
    els.previewAudio.play().catch(() => {});
    setSceneStatus(sceneIndex, `Preview ready at ${speed.toFixed(1)}x.`);
  } catch (error) {
    setSceneStatus(sceneIndex, error.message);
  }
}

function setSceneStatus(sceneIndex, message) {
  const nodes = [
    ...els.mediaPlanResults.querySelectorAll(`[data-scene-status="${sceneIndex}"]`),
    ...els.results.querySelectorAll(`[data-scene-status="${sceneIndex}"]`),
  ];
  nodes.forEach((node) => {
    node.textContent = message || "";
  });
}

function getWorkingPlan() {
  if (!state.latestPlan) return null;
  const plan = JSON.parse(JSON.stringify(state.latestPlan));
  const scenes = plan.scenes || [];
  state.sceneEdits.forEach((edit) => {
    const scene = scenes[edit.sceneIndex];
    if (!scene) return;
    if (typeof edit.speaker === "string") scene.speaker = edit.speaker;
    if (typeof edit.line === "string") scene.line = edit.line;
    if (typeof edit.visual === "string") scene.visual = edit.visual;
    if (typeof edit.ttsSpeed === "number") scene.ttsSpeed = edit.ttsSpeed;
  });
  if (plan.bridge && state.bridgeEdit) {
    if (typeof state.bridgeEdit.text === "string") plan.bridge.text = state.bridgeEdit.text;
    if (typeof state.bridgeEdit.cta === "string") plan.bridge.cta = state.bridgeEdit.cta;
    if (typeof state.bridgeEdit.enabled === "boolean") plan.bridge.enabled = state.bridgeEdit.enabled;
  }
  return plan;
}

function addManualScene() {
  if (!state.latestPlan) {
    els.scriptStatus.textContent = "Generate a script plan first.";
    return;
  }
  const plan = JSON.parse(JSON.stringify(state.latestPlan));
  const scenes = Array.isArray(plan.scenes) ? plan.scenes : [];
  const lastScene = scenes.length ? scenes[scenes.length - 1] : null;
  const start = lastScene ? Number(lastScene.end ?? lastScene.start ?? 0) : 0;
  const duration = 2.8;
  scenes.push({
    speaker: "Stewie",
    purpose: "manual insert",
    line: "Add your custom line here.",
    visual: "Describe the custom scene visual here.",
    start,
    end: Number((start + duration).toFixed(2)),
    duration,
    sourceSegments: [],
  });
  plan.scenes = scenes;
  if (Array.isArray(plan.hooks)) {
    plan.hooks = scenes.slice(0, 3).map((scene) => scene.line || "");
  }
  state.latestPlan = plan;
  state.projectCleared = false;
  renderScriptPlan(plan, "");
  refreshMediaPlan();
  setActiveStep("scriptStep");
  els.scriptStatus.textContent = `Added Scene ${scenes.length}.`;
  persistWorkspaceState();
}

function getSceneMediaPayload() {
  return state.sceneMediaOverrides.filter((item) => item != null);
}

function assetHasRenderableSource(asset) {
  if (!asset || typeof asset !== "object") return false;
  return Boolean(asset.url || asset.path || asset.previewImageUrl || asset.thumb || asset.thumbUrl);
}

function inlineSceneAssetToRenderAsset(scene, assetId) {
  if (!scene || typeof scene !== "object") return null;
  const rawAsset = scene.asset && typeof scene.asset === "object" ? scene.asset : null;
  if (!rawAsset || !assetHasRenderableSource(rawAsset)) return null;
  const sourceUrl = rawAsset.url || rawAsset.previewImageUrl || rawAsset.thumb || rawAsset.thumbUrl || rawAsset.path || "";
  const mediaType = rawAsset.mediaType || rawAsset.type || (/(\.mp4|\.mov|\.webm|\.m4v)(\?|$)/i.test(sourceUrl) ? "video/mp4" : "image/png");
  const label = rawAsset.filename || rawAsset.label || `Scene ${assetId}`;
  return {
    ...rawAsset,
    id: assetId,
    filename: label,
    label,
    mediaType,
    type: mediaType,
    url: rawAsset.url || sourceUrl,
    previewImageUrl: rawAsset.previewImageUrl || rawAsset.thumb || rawAsset.thumbUrl || sourceUrl,
  };
}

function buildRenderableMediaPayload(workingPlan) {
  const renderAssets = state.assets.filter(Boolean).map((asset) => ({ ...asset }));
  const assetIds = new Set(renderAssets.map((asset) => String(asset.id || "").trim()).filter(Boolean));
  const scenes = Array.isArray(workingPlan?.scenes) ? workingPlan.scenes : [];
  const sceneMedia = [];

  getSceneMediaPayload().forEach((item) => {
    if (!item || typeof item !== "object") return;
    const assetId = String(item.assetId || "").trim();
    if (!assetId) {
      sceneMedia.push({ ...item, assetId: "" });
      return;
    }
    if (!assetIds.has(assetId)) {
      const sceneIndex = Number(item.sceneIndex);
      const scene = Number.isFinite(sceneIndex) ? scenes[sceneIndex] : null;
      const recovered = inlineSceneAssetToRenderAsset(scene, assetId);
      if (recovered) {
        renderAssets.push(recovered);
        assetIds.add(assetId);
      } else if (assetId.startsWith("scene-")) {
        logAction("render_payload_dropped_placeholder_asset", { sceneIndex, assetId }, "warn");
        return;
      }
    }
    sceneMedia.push({ ...item, assetId });
  });

  return { assets: renderAssets, sceneMedia };
}

function buildRenderPayload() {
  const workingPlan = getWorkingPlan();
  if (!workingPlan) return null;
  const qa = state.visualDirectorQa || {};
  const retryCount = Array.isArray(qa.retrySuggestions) ? qa.retrySuggestions.length : 0;
  const qaScore = Number(qa.score || 0);
  const mediaPayload = buildRenderableMediaPayload(workingPlan);
  return {
    plan: workingPlan,
    backgroundIndex: state.backgroundIndex,
    assets: mediaPayload.assets,
    adBrief: adBriefPayload(),
    sceneMedia: mediaPayload.sceneMedia,
    directorQa: state.visualDirectorQa || null,
    forceRenderWeak: Boolean(qa && (qa.readiness === "weak" || (qaScore > 0 && qaScore < 60) || retryCount > 0)),
    subtitleTemplateId: state.subtitleTemplateId,
    subtitlePosition: state.subtitlePosition,
    referenceAudioMode: state.referenceAudioMode,
    characterId: state.characterId || "peter",
    soundEffectsEnabled: state.soundEffectsEnabled !== false,
  };
}

function setSceneMediaOverride(sceneIndex, assetId, placement) {
  const next = state.sceneMediaOverrides.filter((item) => item.sceneIndex !== sceneIndex);
  if (assetId) {
    const existing = state.sceneMediaOverrides.find((item) => item.sceneIndex === sceneIndex);
    next.push({ sceneIndex, assetId, placement: placement || existing?.placement || "center-card" });
  } else {
    // Keep a cleared marker — tells the server not to auto-assign this scene
    next.push({ sceneIndex, assetId: "", placement: "" });
  }
  state.sceneMediaOverrides = next.sort((a, b) => a.sceneIndex - b.sceneIndex);
  persistWorkspaceState();
}

function setScenePlacementOverride(sceneIndex, placement) {
  const existing = state.sceneMediaOverrides.find((item) => item.sceneIndex === sceneIndex);
  const assetId = existing?.assetId || "";
  const next = state.sceneMediaOverrides.filter((item) => item.sceneIndex !== sceneIndex);
  if (assetId) {
    next.push({ sceneIndex, assetId, placement: placement || "center-card" });
  }
  state.sceneMediaOverrides = next.sort((a, b) => a.sceneIndex - b.sceneIndex);
  persistWorkspaceState();
}

function renderMediaPlan(mediaPlan, options = {}) {
  const sceneMedia = mediaPlan?.sceneMedia || [];
  const workingPlan = getWorkingPlan();
  const scenes = workingPlan?.scenes || [];
  const panelError = String(options.errorMessage || "").trim();
  const assetOptions = [{ id: "", filename: "None" }, ...state.assets];
  const speedOptions = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
  const placementOptions = [
    { id: "center-card", name: "Center Card" },
    { id: "top-card", name: "Top Card" },
    { id: "feature-full", name: "Feature Full" },
  ];
  if (!scenes.length) {
    els.mediaPlanResults.className = "results empty";
    els.mediaPlanResults.textContent = "Generate a script plan first.";
    return;
  }
  if (!sceneMedia.length && Array.isArray(state.visualDirectorReport) && state.visualDirectorReport.length) {
    els.mediaPlanResults.className = "results";
  }
  els.mediaPlanResults.className = "results";
  els.mediaPlanResults.innerHTML = scenes.map((scene, index) => {
    const media = sceneMedia.find((item) => item.sceneIndex === index);
    const decision = state.visualDirectorReport.find((item) => item.sceneIndex === index);
    const manualOverride = state.sceneMediaOverrides.find((item) => item.sceneIndex === index);
    const assetRecord = state.assets.find((item) => item.id === (manualOverride?.assetId || media?.assetId));
    const selectedAssetId = manualOverride?.assetId || media?.assetId || "";
    const selectedPlacement = manualOverride?.placement || media?.placement || "center-card";
    const isVideo = (media?.mediaType || "").startsWith("video/");
    const previewVideoUrl = assetRecord?.url || "";
    const thumbUrl = media?.thumbUrl || assetRecord?.previewImageUrl || (!isVideo ? assetRecord?.url || "" : "");
    const directorStrategy = String(decision?.directive?.strategy || media?.directorStrategy || "").trim();
    const directorStatus = String(decision?.status || "").trim();
    const executionDebug = decision?.executionDebug || null;
    const isDirectorUnassigned = ["empty", "pending", "unresolved"].includes(directorStatus) || directorStrategy === "reference-none" || directorStrategy === "skip";
    const directiveSummary = decision?.directive
      ? `${escapeHtml(decision.directive.sceneType || "scene")} · ${escapeHtml(decision.directive.strategy || "pending")}`
      : "";
    const assignedLabel = media
      ? escapeHtml(media.label || media.path || "assigned")
      : (isDirectorUnassigned ? "Director did not auto-assign media" : "none");
    const directorLabel = decision
      ? `${escapeHtml(decision.directive?.strategy || "auto")} · ${escapeHtml(directorStatus || "no-status")} · ${escapeHtml(decision.judge || decision.reason || "")}`
      : "";
    const scoreMarkup = executionDebug
      ? `<div class="subtle scene-director-note"><strong>Execution match:</strong> ${escapeHtml(String(executionDebug.score || ""))}/10 · ${escapeHtml(executionDebug.headline || "")}</div>`
      : "";
    const notesMarkup = executionDebug?.notes?.length
      ? `<div class="subtle scene-director-note"><strong>Execution notes:</strong> ${escapeHtml(executionDebug.notes.join(" "))}</div>`
      : "";
    const rewriteMarkup = executionDebug?.executionRewriteReason
      ? `<div class="subtle scene-director-note"><strong>Execution rewrite:</strong> ${escapeHtml(executionDebug.executionRewriteReason)}</div>`
      : "";
    const toolFitMarkup = executionDebug?.executionToolFit
      ? `<div class="subtle scene-director-note"><strong>Tool fit:</strong> ${escapeHtml(executionDebug.executionToolFit)}</div>`
      : "";
    const plannerMarkup = decision
      ? `
        <div class="subtle scene-director-note"><strong>Director type:</strong> ${escapeHtml(decision.directive?.sceneType || "")}</div>
        <div class="subtle scene-director-note"><strong>Director strategy:</strong> ${escapeHtml(decision.directive?.strategy || "")}</div>
        <div class="subtle scene-director-note"><strong>Director query:</strong> ${escapeHtml(decision.directive?.query || "")}</div>
        <div class="subtle scene-director-note"><strong>Director intent:</strong> ${escapeHtml(executionDebug?.targetVisual || decision.directive?.visualIntent || decision.directive?.visual || "")}</div>
        <div class="subtle scene-director-note"><strong>Director reason:</strong> ${escapeHtml(decision.directive?.reason || "")}</div>
        ${rewriteMarkup}
        ${toolFitMarkup}
      `
      : "";
    const previewMarkup = media
      ? (
          isVideo && previewVideoUrl
            ? `<video class="scene-thumb" src="${escapeHtml(previewVideoUrl)}" muted playsinline loop></video>`
            : (thumbUrl
                ? `<img class="scene-thumb" src="${escapeHtml(thumbUrl)}" alt="${escapeHtml(media.label || "scene media")}">`
                : `<div class="scene-thumb scene-thumb-empty">No media</div>`)
        )
      : `<div class="scene-thumb scene-thumb-empty">${directiveSummary || (isDirectorUnassigned ? "No auto-assigned media" : "No media")}</div>`;
    const optionsHtml = assetOptions.map((asset) => (
      `<option value="${escapeHtml(asset.id || "")}" ${selectedAssetId === asset.id ? "selected" : ""}>${escapeHtml(asset.filename || "None")}</option>`
    )).join("");
    const placementHtml = placementOptions.map((item) => (
      `<option value="${escapeHtml(item.id)}" ${selectedPlacement === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`
    )).join("");
    return `
      <div class="result-card scene-card">
        <div class="scene-head">
          <strong>Scene ${index + 1}: ${escapeHtml(scene.speaker || "")} · ${escapeHtml(scene.purpose || "")}</strong>
          <span class="subtle">${escapeHtml(media?.mode || (selectedAssetId ? "manual-pending" : (isDirectorUnassigned ? "director-unassigned" : "auto")))}</span>
        </div>
        <div class="scene-editor-grid">
          <div class="scene-preview-col">
            ${previewMarkup}
            <div class="subtle scene-media-label">Assigned media: ${assignedLabel}</div>
            ${decision ? `<div class="subtle scene-director-note">Director: ${directorLabel}</div>` : ""}
            ${scoreMarkup}
            ${notesMarkup}
            ${plannerMarkup}
            ${isDirectorUnassigned ? `<div class="subtle scene-director-note">This scene was not auto-filled. You can leave it character-only or assign media manually.</div>` : ""}
            ${panelError ? `<div class="subtle scene-director-note">Media plan warning: ${escapeHtml(panelError)}</div>` : ""}
          </div>
          <div class="scene-fields-col">
            <label class="scene-select-wrap">
              <span class="subtle">Script</span>
              <textarea data-scene-line="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.line || "")}</textarea>
            </label>
            <label class="scene-select-wrap">
              <span class="subtle">Visual</span>
              <textarea data-scene-visual="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.visual || "")}</textarea>
            </label>
            <div class="scene-voice-row">
              <div class="scene-speed-group" role="group" aria-label="TTS speed for scene ${index + 1}">
                ${speedOptions.map((speed) => `
                  <button
                    type="button"
                    class="ghost ${Math.abs(getSceneTtsSpeed(index, scene) - speed) < 0.01 ? "active" : ""}"
                    data-scene-speed="${index}"
                    data-speed="${speed}"
                  >${speed}x</button>
                `).join("")}
              </div>
              <div class="actions scene-actions-row">
                <button type="button" class="ghost" data-scene-preview="${index}">Preview TTS</button>
              </div>
            </div>
            <div class="scene-controls-row">
              <label class="scene-select-wrap">
                <span class="subtle">Asset</span>
                <select data-scene-media="${index}" class="scene-select">${optionsHtml}</select>
              </label>
              <label class="scene-select-wrap">
                <span class="subtle">Placement</span>
                <select data-scene-placement="${index}" class="scene-select">${placementHtml}</select>
              </label>
            </div>
            <div class="actions scene-actions-row">
              <label class="upload scene-upload-button">
                <input data-scene-upload="${index}" type="file" accept="image/*,video/*,.pdf" />
                Upload
              </label>
              <button type="button" class="ghost" data-scene-search="${index}">Search</button>
              <button type="button" class="ghost" data-scene-capture="${index}">Capture</button>
              <button type="button" class="ghost" data-scene-clip="${index}">Clip</button>
              <button type="button" class="ghost" data-scene-library="${index}">Use Library</button>
              <button type="button" class="ghost" data-scene-clear="${index}">Clear</button>
            </div>
            <div class="subtle scene-inline-status" data-scene-status="${index}"></div>
          </div>
        </div>
      </div>
    `;
  }).join("");
  scenes.forEach((_, index) => {
    const select = els.mediaPlanResults.querySelector(`[data-scene-media="${index}"]`);
    const placementSelect = els.mediaPlanResults.querySelector(`[data-scene-placement="${index}"]`);
    const lineInput = els.mediaPlanResults.querySelector(`[data-scene-line="${index}"]`);
    const visualInput = els.mediaPlanResults.querySelector(`[data-scene-visual="${index}"]`);
    const uploadInput = els.mediaPlanResults.querySelector(`[data-scene-upload="${index}"]`);
    const searchBtn = els.mediaPlanResults.querySelector(`[data-scene-search="${index}"]`);
    const captureBtn = els.mediaPlanResults.querySelector(`[data-scene-capture="${index}"]`);
    const clipBtn = els.mediaPlanResults.querySelector(`[data-scene-clip="${index}"]`);
    const clearBtn = els.mediaPlanResults.querySelector(`[data-scene-clear="${index}"]`);
    const libraryBtn = els.mediaPlanResults.querySelector(`[data-scene-library="${index}"]`);
    const previewBtn = els.mediaPlanResults.querySelector(`[data-scene-preview="${index}"]`);
    const speedButtons = els.mediaPlanResults.querySelectorAll(`[data-scene-speed="${index}"]`);
    if (select) {
      select.addEventListener("change", async (event) => {
        setSceneMediaOverride(index, event.target.value);
        if (!event.target.value) setScenePlacementOverride(index, "center-card");
        await refreshMediaPlan();
      });
    }
    if (placementSelect) {
      placementSelect.addEventListener("change", async (event) => {
        setScenePlacementOverride(index, event.target.value);
        await refreshMediaPlan();
      });
    }
    if (lineInput) {
      lineInput.addEventListener("change", async (event) => {
        upsertSceneEdit(index, { line: event.target.value });
        await refreshMediaPlan();
      });
    }
    if (visualInput) {
      visualInput.addEventListener("change", async (event) => {
        upsertSceneEdit(index, { visual: event.target.value });
        await refreshMediaPlan();
      });
    }
    if (uploadInput) {
      uploadInput.addEventListener("change", async (event) => {
        const [file] = Array.from(event.target.files || []);
        if (!file) return;
        setSceneStatus(index, "Uploading asset...");
        const [asset] = await uploadAssets([file]);
        if (asset?.id) {
          setSceneMediaOverride(index, asset.id);
          await refreshMediaPlan();
        }
        setSceneStatus(index, asset?.id ? "Uploaded and assigned." : "");
        event.target.value = "";
      });
    }
    if (searchBtn) {
      searchBtn.addEventListener("click", async () => {
        await autoImportSceneAsset(index, "image");
      });
    }
    if (captureBtn) {
      captureBtn.addEventListener("click", async () => {
        await importSceneUrlAsset(index, "image");
      });
    }
    if (clipBtn) {
      clipBtn.addEventListener("click", async () => {
        await importSceneUrlAsset(index, "clip");
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        setSceneMediaOverride(index, "");
        setSceneStatus(index, "Cleared.");
        await refreshMediaPlan();
      });
    }
    if (libraryBtn) {
      libraryBtn.addEventListener("click", () => {
        select?.focus();
      });
    }
    speedButtons.forEach((button) => {
      button.addEventListener("click", () => {
        const speed = Number(button.getAttribute("data-speed") || "1");
        upsertSceneEdit(index, { ttsSpeed: speed });
        renderMediaPlan(mediaPlan);
      });
    });
    if (previewBtn) {
      previewBtn.addEventListener("click", () => {
        previewSceneTts(index);
      });
    }
  });
}

function mergeAssets(newAssets = []) {
  const existingByKey = new Map(
    state.assets.map((asset) => [
      `${asset.url || ""}|${asset.filename || ""}`,
      asset,
    ])
  );
  const merged = [];
  newAssets.forEach((asset) => {
    const key = `${asset.url || ""}|${asset.filename || ""}`;
    const existing = existingByKey.get(key);
    if (existing) {
      Object.assign(existing, asset);
      merged.push(existing);
      return;
    }
    state.assets.push(asset);
    existingByKey.set(key, asset);
    merged.push(asset);
  });
  persistWorkspaceState();
  return merged;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function importUrlAsset(url, mode = "image") {
  els.searchStatus.textContent = mode === "clip" ? "Importing page clip..." : "Importing page capture...";
  try {
    const payload = await request("/api/assets/import-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, mode, device: "desktop" }),
    });
    mergeAssets([payload]);
    renderAssets();
    if (state.latestPlan) await refreshMediaPlan();
    els.searchStatus.textContent = `${mode === "clip" ? "Clip" : "Capture"} imported into assets.`;
  } catch (error) {
    els.searchStatus.textContent = error.message;
  }
}

function buildSceneQuery(sceneIndex) {
  const workingPlan = getWorkingPlan();
  const scene = workingPlan?.scenes?.[sceneIndex];
  if (!scene) return "";
  return [
    (els.topicInput.value || "").trim(),
    (scene.purpose || "").trim(),
    (scene.line || "").trim(),
    (scene.visual || "").trim(),
  ].filter(Boolean).join(" ");
}

async function autoImportSceneAsset(sceneIndex, importMode = "image") {
  const query = buildSceneQuery(sceneIndex);
  if (!query) {
    setSceneStatus(sceneIndex, "Scene query is empty.");
    return;
  }
  setSceneStatus(sceneIndex, "Searching and importing...");
  try {
    const payload = await request("/api/assets/search-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        provider: state.searchProvider || "gpt_search",
        importMode,
        count: 4,
        autoImportCount: 1,
        searchMode: state.searchMode || "mixed",
      }),
    });
    const asset = (payload.importedAssets || [])[0];
    if (!asset) {
      setSceneStatus(sceneIndex, "No usable asset found.");
      return;
    }
    mergeAssets([asset]);
    renderAssets();
    setSceneMediaOverride(sceneIndex, asset.id, importMode === "clip" ? "feature-full" : "center-card");
    await refreshMediaPlan();
    setSceneStatus(sceneIndex, "Imported and assigned.");
  } catch (error) {
    setSceneStatus(sceneIndex, error.message);
  }
}

async function importSceneUrlAsset(sceneIndex, mode = "image") {
  const seed = els.captureUrl.value || "";
  const label = mode === "clip" ? "Enter a page URL for this scene clip:" : "Enter a page or image URL for this scene:";
  const url = window.prompt(label, seed);
  if (!url) return;
  els.captureUrl.value = url;
  setSceneStatus(sceneIndex, mode === "clip" ? "Importing clip..." : "Importing capture...");
  try {
    const payload = await request("/api/assets/import-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, mode, device: "desktop" }),
    });
    mergeAssets([payload]);
    renderAssets();
    setSceneMediaOverride(sceneIndex, payload.id, mode === "clip" ? "feature-full" : "center-card");
    await refreshMediaPlan();
    setSceneStatus(sceneIndex, "Imported and assigned.");
  } catch (error) {
    setSceneStatus(sceneIndex, error.message);
  }
}

function renderSearchResults(results = []) {
  if (!results.length) {
    els.searchResults.className = "results empty";
    els.searchResults.textContent = "No search results yet.";
    return;
  }
  els.searchResults.className = "results";
  els.searchResults.innerHTML = results.map((item, index) => `
    <div class="result-card">
      <strong>${escapeHtml(item.title || "Untitled result")}</strong>
      <div>${escapeHtml(item.rationale || "")}</div>
      <div class="subtle">${escapeHtml(item.asset_type || "")} · ${escapeHtml(item.source_type || "")}</div>
      <div class="subtle">${escapeHtml(item.suggested_scene || "")}</div>
      <div class="actions">
        ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank">Open source</a>` : ""}
        ${item.url ? `<button type="button" data-import-image="${index}">Capture</button>` : ""}
        ${item.url ? `<button type="button" class="ghost" data-import-clip="${index}">Clip</button>` : ""}
      </div>
    </div>
  `).join("");
  results.forEach((item, index) => {
    const imageBtn = els.searchResults.querySelector(`[data-import-image="${index}"]`);
    const clipBtn = els.searchResults.querySelector(`[data-import-clip="${index}"]`);
    if (imageBtn) imageBtn.addEventListener("click", () => importUrlAsset(item.url, "image"));
    if (clipBtn) clipBtn.addEventListener("click", () => importUrlAsset(item.url, "clip"));
  });
}

async function uploadAssets(files) {
  logAction("upload_assets", {
    fileCount: files.length,
    files: files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
  });
  const uploaded = [];
  for (const file of files) {
    const formData = new FormData();
    formData.append("file", file);
    const payload = await request("/api/assets/upload", { method: "POST", body: formData });
    mergeAssets([payload]);
    uploaded.push(payload);
  }
  renderAssets();
  if (state.latestPlan) await refreshMediaPlan();
  return uploaded;
}

async function capturePage(device) {
  logAction("capture_page", { device, url: els.captureUrl.value });
  els.captureStatus.textContent = "Capturing page...";
  try {
    const payload = await request("/api/page/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: els.captureUrl.value,
        device,
      }),
    });
    mergeAssets([payload]);
    renderAssets();
    if (state.latestPlan) await refreshMediaPlan();
    els.captureStatus.innerHTML = `Capture ready: <a href="${payload.url}" target="_blank">open image</a>`;
    logAction("capture_page_success", { device, assetUrl: payload.url });
  } catch (error) {
    els.captureStatus.textContent = error.message;
    logAction("capture_page_failed", { device, error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function captureClip(device) {
  logAction("capture_clip", { device, url: els.captureUrl.value });
  els.captureStatus.textContent = "Rendering page clip...";
  try {
    const payload = await request("/api/page/clip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: els.captureUrl.value,
        device,
      }),
    });
    mergeAssets([payload]);
    renderAssets();
    if (state.latestPlan) await refreshMediaPlan();
    els.captureStatus.innerHTML = `Clip ready: <a href="${payload.url}" target="_blank">open video</a>`;
    logAction("capture_clip_success", { device, assetUrl: payload.url });
  } catch (error) {
    els.captureStatus.textContent = error.message;
    logAction("capture_clip_failed", { device, error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function searchAssets() {
  logAction("search_assets", { query: els.searchQuery.value, provider: state.searchProvider, searchMode: state.searchMode });
  els.searchStatus.textContent = "Searching assets...";
  renderSearchResults([]);
  try {
    const payload = await request("/api/assets/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: els.searchQuery.value,
        provider: state.searchProvider || "gpt_search",
        count: 6,
        searchMode: state.searchMode || "mixed",
      }),
    });
    els.searchStatus.textContent = `${payload.model} returned ${payload.payload.results?.length || 0} leads.`;
    renderSearchResults(payload.payload.results || []);
    logAction("search_assets_success", {
      query: els.searchQuery.value,
      resultCount: payload.payload.results?.length || 0,
      model: payload.model,
    });
  } catch (error) {
    els.searchStatus.textContent = error.message;
    logAction("search_assets_failed", { error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function searchAndImportAssets() {
  logAction("search_and_import_assets", { query: els.searchQuery.value, provider: state.searchProvider, searchMode: state.searchMode });
  els.searchStatus.textContent = "Searching and importing top results...";
  renderSearchResults([]);
  try {
    const payload = await request("/api/assets/search-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: els.searchQuery.value,
        provider: state.searchProvider || "gpt_search",
        importMode: "image",
        count: 6,
        autoImportCount: 2,
        searchMode: state.searchMode || "mixed",
      }),
    });
    renderSearchResults(payload.payload.results || []);
    mergeAssets(payload.importedAssets || []);
    renderAssets();
    if (state.latestPlan) await refreshMediaPlan();
    els.searchStatus.textContent = `Imported ${payload.importedAssets?.length || 0} assets from search results.`;
    logAction("search_and_import_assets_success", {
      resultCount: payload.payload.results?.length || 0,
      importedAssetCount: payload.importedAssets?.length || 0,
    });
  } catch (error) {
    els.searchStatus.textContent = error.message;
    logAction("search_and_import_assets_failed", { error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function autoSourceAssets() {
  await runVisualDirector(true);
}

async function runVisualDirector(activateStep = false) {
  const topic = (els.topicInput.value || els.searchQuery.value || "").trim();
  logAction("run_visual_director", { activateStep, topic });
  if (!topic && !state.latestPlan) {
    els.searchStatus.textContent = "Enter a topic or generate a plan first.";
    logAction("run_visual_director_blocked", { reason: "missing topic and plan" }, "warn");
    return;
  }
  if (state.visualDirectorRunning || state.directorPolling) return;
  state.visualDirectorRunning = true;
  state.visualDirectorStartedForPlan = true;
  state.visualDirectorReport = [];
  state.visualDirectorQa = null;
  state.activeDirectorJobId = "";
  state.assets = state.assets.filter((asset) => {
    if (!asset || typeof asset !== "object") return false;
    return !asset.directorStrategy && asset.suggestedSceneIndex == null;
  });
  state.sceneMediaOverrides = [];
  renderUiState();
  if (activateStep) await setActiveStep("mediaStep");
  els.searchStatus.textContent = "Visual director is sourcing and judging scene assets...";
  if (els.directorStatus) els.directorStatus.textContent = "Visual director is reviewing the full script and sourcing scene media...";
  setDirectorProgress({ stage: "queued", message: "Scene sourcing request created." }, { visible: true });
  renderSearchResults([]);
  renderAssets();
  if (state.latestPlan) await refreshMediaPlan();
  const workingPlan = getWorkingPlan() || state.latestPlan;
  const sceneBudgetCount = (workingPlan?.scenes || []).length;
  const autoImportCount = state.projectMode === "ad"
    ? Math.min(20, Math.max(6, sceneBudgetCount || 6))
    : Math.min(20, Math.max(4, sceneBudgetCount || 4));
  try {
    const payload = await request("/api/assets/auto-source/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic,
        plan: workingPlan,
        provider: state.searchProvider || "gpt_search",
        searchMode: state.searchMode || "mixed",
        sceneEngineMode: state.sceneEngineMode || "fast",
        inputMode: state.inputMode || "topic",
        styleId: state.styleId || "educational",
        durationId: state.durationId || "30",
        backgroundIndex: state.backgroundIndex || 0,
        characterId: state.characterId || "peter",
        referenceAudioMode: state.referenceAudioMode || "paced",
        soundEffectsEnabled: state.soundEffectsEnabled !== false,
        autoImportCount,
        assets: state.assets,
        projectMode: state.projectMode,
        adBrief: adBriefPayload(),
      }),
    });
    state.activeDirectorJobId = payload.jobId || "";
    persistWorkspaceState();
    setDirectorProgress({ stage: "queued", message: "Scene sourcing queued." }, { visible: true });
    logAction("run_visual_director_queued", {
      jobId: state.activeDirectorJobId,
      sceneCount: sceneBudgetCount,
    });
  } catch (error) {
    els.searchStatus.textContent = error.message;
    if (els.directorStatus) els.directorStatus.textContent = error.message;
    setDirectorProgress({ stage: "failed", message: error.message }, { visible: false });
    logAction("run_visual_director_failed", { error: error.message, requestId: error.requestId || "" }, "error");
    persistWorkspaceState();
  } finally {
    state.visualDirectorRunning = false;
    renderUiState();
  }
  if (state.activeDirectorJobId) {
    await pollDirectorJob();
  }
}

async function pollDirectorJob() {
  if (!state.activeDirectorJobId || state.directorPolling) return;
  state.directorPolling = true;
  state.visualDirectorRunning = true;
  renderUiState();
  try {
    while (state.activeDirectorJobId) {
      const payload = await request(`/api/assets/auto-source/jobs/${state.activeDirectorJobId}`);
      const progress = payload.progress || {};
      setDirectorProgress(progress, { visible: payload.status !== "completed" && payload.status !== "failed" });
      if (payload.status === "queued" || payload.status === "running") {
        const progressText = formatDirectorProgress(progress);
        els.searchStatus.textContent = progressText;
        if (els.directorStatus) els.directorStatus.textContent = progressText;
        persistWorkspaceState();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      if (payload.status === "completed") {
        const result = payload.result || {};
        state.visualDirectorReport = result.sceneDecisions || [];
        state.visualDirectorQa = result.qaSummary || null;
        mergeAssets(result.importedAssets || []);
        renderAssets();
        if (state.latestPlan) await refreshMediaPlan();
        const decisions = result.sceneDecisions || [];
        const approvedCount = decisions.filter((item) => item.status === "approved").length;
        const cleanBeatCount = decisions.filter((item) => item.cleanBeat).length;
        const assetApprovedCount = Math.max(0, approvedCount - cleanBeatCount);
        const emptyCount = decisions.filter((item) => item.status === "empty").length;
        const pendingCount = decisions.filter((item) => item.status === "pending").length;
        const sceneCount = (getWorkingPlan()?.scenes || []).length;
        const qa = result.qaSummary || {};
        const minimumUsefulCoverage = Math.min(4, Math.ceil(Math.max(1, sceneCount) * 0.35));
        const lowCoverage = qa.readiness === "weak" || approvedCount < minimumUsefulCoverage;
        const summary = `Visual director approved ${approvedCount}/${sceneCount} scenes (${assetApprovedCount} visual assets, ${cleanBeatCount} clean beats)${emptyCount ? ` and left ${emptyCount} empty` : ""}${pendingCount ? ` with ${pendingCount} pending` : ""}.`;
        els.searchStatus.textContent = lowCoverage
          ? `${summary} This is not enough coverage; click Generate Scenes again to retry/fill gaps before rendering.`
          : summary;
        if (els.directorStatus) {
          els.directorStatus.textContent = lowCoverage
            ? `${summary} Needs another sourcing pass before render.`
            : summary;
        }
        state.visualDirectorStartedForPlan = true;
        state.activeDirectorJobId = "";
        setDirectorProgress({ stage: "completed", message: "Scene sourcing finished." }, { visible: false });
        logAction("run_visual_director_success", {
          approvedCount,
          emptyCount,
          sceneCount,
          readiness: qa.readiness || "",
          lowCoverage,
          importedAssetCount: result.importedAssets?.length || 0,
        }, lowCoverage ? "warn" : "info");
        persistWorkspaceState();
        return;
      }
      state.activeDirectorJobId = "";
      const errorMessage = [payload.error || "Scene sourcing failed.", formatDirectorProgress(progress)]
        .filter(Boolean)
        .join(" ");
      els.searchStatus.textContent = errorMessage;
      if (els.directorStatus) els.directorStatus.textContent = errorMessage;
      setDirectorProgress({ stage: "failed", message: errorMessage }, { visible: false });
      logAction("run_visual_director_failed", { error: errorMessage, jobId: payload.id || "" }, "error");
      persistWorkspaceState();
      return;
    }
  } finally {
    state.directorPolling = false;
    state.visualDirectorRunning = false;
    renderUiState();
  }
}

async function regenerateHooks() {
  if (!state.latestPlan && !els.topicInput.value.trim()) {
    els.scriptStatus.textContent = "Generate a script first.";
    logAction("regenerate_hooks_blocked", { reason: "missing plan and topic" }, "warn");
    return;
  }
  logAction("regenerate_hooks", { currentSceneCount: getWorkingPlan()?.scenes?.length || state.latestPlan?.scenes?.length || 0 });
  setEmptyState(els.hookResults, "Regenerating hooks...");
  if (els.regenerateHooks) els.regenerateHooks.disabled = true;
  try {
    const currentScenes = getWorkingPlan()?.scenes || state.latestPlan?.scenes || [];
    const payload = await request("/api/script/hooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: els.topicInput.value,
        scriptText: els.scriptInput.value,
        inputMode: state.inputMode,
        styleId: state.styleId,
        durationId: state.durationId,
        currentScenes,
      }),
    });
    // Inject new hooks into the current plan without regenerating scenes
    if (state.latestPlan) state.latestPlan.hooks = payload.hooks || [];
    renderScriptPlan(getWorkingPlan() || state.latestPlan || {}, "");
    els.scriptStatus.textContent = `Generated ${payload.hooks?.length || 0} new hooks.`;
    logAction("regenerate_hooks_success", { hookCount: payload.hooks?.length || 0 });
  } catch (error) {
    setEmptyState(els.hookResults, error.message);
    els.scriptStatus.textContent = error.message;
    logAction("regenerate_hooks_failed", { error: error.message, requestId: error.requestId || "" }, "error");
  } finally {
    if (els.regenerateHooks) els.regenerateHooks.disabled = false;
  }
}

async function regenerateScript() {
  // Full regeneration — same as generatePlan but stays on scriptStep
  await generatePlan();
}

async function handleGeneratePlanClick() {
  if (state.activeStep === "scriptStep" && state.latestPlan) {
    els.scriptStatus.textContent = "Script approved. Regenerating scene visuals...";
    logAction("script_approved_start_scenes", {
      sceneCount: getWorkingPlan()?.scenes?.length || state.latestPlan?.scenes?.length || 0,
    });
    state.visualDirectorStartedForPlan = false;
    await runVisualDirector(true);
    return;
  }
  await generatePlan();
}

async function previewCharacter(characterId) {
  logAction("preview_character", { characterId, text: els.previewText.value });
  els.previewStatus.textContent = "Rendering preview...";
  try {
    const payload = await request("/api/tts/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ characterId, text: els.previewText.value }),
    });
    els.previewAudio.src = payload.audioUrl;
    els.previewStatus.textContent = "Preview ready.";
    els.previewAudio.play().catch(() => {});
    logAction("preview_character_success", { characterId, audioUrl: payload.audioUrl });
  } catch (error) {
    els.previewStatus.textContent = error.message;
    logAction("preview_character_failed", { characterId, error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function generatePlan() {
  await setActiveStep("scriptStep");
  const isReferenceMode = state.inputMode === "reference";
  logAction("generate_plan", {
    isReferenceMode,
    inputMode: state.inputMode,
    topic: els.topicInput.value,
    hasScriptText: Boolean(els.scriptInput.value.trim()),
    referenceUrl: els.referenceUrl.value,
  });
  els.scriptStatus.textContent = isReferenceMode ? "Reading the reference video and extracting timed scenes..." : "Analyzing your topic and building scenes...";
  setEmptyState(els.results, isReferenceMode ? "Extracting timed scenes from the reference video..." : "Generating scenes...");
  setEmptyState(els.hookResults, "Generating hooks...");
  setEmptyState(els.planMeta, "Preparing bridge and notes...");
  try {
    const payload = isReferenceMode
      ? await request("/api/reference/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceUrl: els.referenceUrl.value,
            referenceAssetId: state.referenceAssetId,
            assets: state.assets,
            projectMode: state.projectMode,
            styleId: state.styleId,
            durationId: state.durationId,
            adBrief: adBriefPayload(),
          }),
        })
      : await request("/api/script/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMode: state.inputMode,
            topic: els.topicInput.value,
            scriptText: els.scriptInput.value,
            projectMode: state.projectMode,
            styleId: state.styleId,
            durationId: state.durationId,
            adBrief: adBriefPayload(),
          }),
        });
    state.latestPlan = payload.plan || null;
    state.projectCleared = false;
    state.sceneEdits = [];
    state.bridgeEdit = null;
    state.sceneMediaOverrides = [];
    state.visualDirectorRunning = false;
    state.visualDirectorStartedForPlan = false;
    state.activeDirectorJobId = "";
    state.directorPolling = false;
    state.visualDirectorReport = payload.sceneDecisions || [];
    // Clear stale assets from previous project — fresh plan = fresh assets
    state.assets = [];
    mergeAssets(payload.importedAssets || []);
    renderScriptPlan(payload.plan || {}, payload.raw || "");
    renderAssets();
    if (!isReferenceMode) {
      els.scriptStatus.textContent = `Generated ${payload.plan?.scenes?.length || 0} scenes and ${payload.plan?.hooks?.length || 0} hooks. Click Next to open Scenes and start visual generation.`;
      if (els.directorStatus) els.directorStatus.textContent = "Visual director has not run yet. Click Next to enter Scenes.";
    }
    if (isReferenceMode) {
      await refreshMediaPlan();
    }
    if (isReferenceMode) {
      const sceneCount = payload.plan?.scenes?.length || 0;
      const approvedCount = (payload.sceneDecisions || []).filter((item) => item.status === "approved").length;
      const emptyCount = (payload.sceneDecisions || []).filter((item) => item.status === "empty").length;
      els.scriptStatus.textContent = `Extracted ${sceneCount} timed scenes from the reference video and prepared Step 4 with source clips.`;
      if (els.directorStatus) els.directorStatus.textContent = `Reference mode approved ${approvedCount}/${sceneCount} source-material beats${emptyCount ? ` and left ${emptyCount} empty` : ""}.`;
      await setActiveStep("mediaStep");
    } else {
      els.scriptStatus.textContent = `Generated ${payload.plan?.scenes?.length || 0} scenes. Review the script or click Next to generate visuals in Scenes.`;
    }
    logAction("generate_plan_success", {
      isReferenceMode,
      sceneCount: payload.plan?.scenes?.length || 0,
      hookCount: payload.plan?.hooks?.length || 0,
      importedAssetCount: payload.importedAssets?.length || 0,
    });
    persistWorkspaceState();
  } catch (error) {
    state.latestPlan = null;
    state.visualDirectorRunning = false;
    state.visualDirectorStartedForPlan = false;
    state.activeDirectorJobId = "";
    state.directorPolling = false;
    els.scriptStatus.textContent = error.message;
    setEmptyState(els.results, error.message);
    setEmptyState(els.hookResults, error.message);
    setEmptyState(els.planMeta, error.message);
    logAction("generate_plan_failed", {
      isReferenceMode,
      error: error.message,
      requestId: error.requestId || "",
    }, "error");
    persistWorkspaceState();
  }
}

async function refreshMediaPlan() {
  const workingPlan = getWorkingPlan();
  if (!workingPlan) {
    renderMediaPlan(null);
    logAction("refresh_media_plan_skipped", { reason: "missing working plan" }, "warn");
    return;
  }
  logAction("refresh_media_plan", {
    sceneCount: workingPlan?.scenes?.length || 0,
    assetCount: state.assets.length,
    overrideCount: state.sceneMediaOverrides.length,
  });
  if (!els.mediaPlanResults.innerHTML.trim()) {
    els.mediaPlanResults.className = "results empty";
    els.mediaPlanResults.textContent = "Planning scene media...";
  }
  if (els.directorStatus) els.directorStatus.textContent = "Updating scene media assignments...";
  try {
    const mediaPayload = buildRenderableMediaPayload(workingPlan);
    const payload = await request("/api/media/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan: workingPlan,
        assets: mediaPayload.assets,
        adBrief: adBriefPayload(),
        sceneMedia: mediaPayload.sceneMedia,
      }),
    });
    renderMediaPlan(payload.mediaPlan);
    logAction("refresh_media_plan_success", {
      sceneMediaCount: payload.mediaPlan?.sceneMedia?.length || 0,
      resolvedAssetCount: payload.mediaPlan?.resolvedAssets?.length || 0,
    });
  } catch (error) {
    renderMediaPlan({ sceneMedia: [] }, { errorMessage: error.message });
    logAction("refresh_media_plan_failed", { error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function renderMvp() {
  const payloadBody = buildRenderPayload();
  if (!payloadBody) {
    els.renderStatus.textContent = "Generate a script plan first.";
    logAction("render_mvp_blocked", { reason: "missing payload" }, "warn");
    return;
  }
  const qa = state.visualDirectorQa || {};
  const retryCount = Array.isArray(qa.retrySuggestions) ? qa.retrySuggestions.length : 0;
  const qaScore = Number(qa.score || 0);
  if (qa && (qa.readiness === "weak" || (qaScore > 0 && qaScore < 60) || retryCount > 0)) {
    const firstIssue = Array.isArray(qa.issues) && qa.issues.length ? qa.issues[0] : "Visual director marked this cut as weak.";
    els.renderStatus.textContent = `Rendering in force mode: scene quality is ${qa.readiness || "unknown"} (${qa.score || "no score"}). ${firstIssue}`;
    if (els.directorStatus) els.directorStatus.textContent = els.renderStatus.textContent;
    logAction("render_mvp_force_weak", { score: qa.score || 0, readiness: qa.readiness || "", retryCount }, "warn");
  }
  logAction("render_mvp", {
    sceneCount: payloadBody.plan?.scenes?.length || 0,
    assetCount: payloadBody.assets?.length || 0,
    overrideCount: payloadBody.sceneMedia?.length || 0,
    referenceAudioMode: payloadBody.referenceAudioMode,
  });
  setActiveStep("previewStep");
  els.renderStatus.textContent = "Submitting render job...";
  try {
    const payload = await request("/api/render/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadBody),
    });
    state.activeRenderJobId = payload.jobId || "";
    state.activeRenderStartedAt = Date.now();
    persistWorkspaceState();
    logAction("render_mvp_queued", { jobId: state.activeRenderJobId });
    await pollRenderJob();
  } catch (error) {
    els.renderStatus.textContent = error.message;
    logAction("render_mvp_failed", { error: error.message, requestId: error.requestId || "" }, "error");
  }
}

async function pollRenderJob() {
  if (!state.activeRenderJobId || state.renderPolling) return;
  state.renderPolling = true;
  const started = state.activeRenderStartedAt || Date.now();
  try {
    while (state.activeRenderJobId) {
      const payload = await request(`/api/render/jobs/${state.activeRenderJobId}`);
      if (payload.status === "queued") {
        els.renderStatus.textContent = "Render queued...";
      } else if (payload.status === "running") {
        const elapsed = Math.max(1, Math.round((Date.now() - started) / 1000));
        const sp = payload.sceneProgress;
        const sceneLabel = sp ? ` · Scene ${sp.current}/${sp.total}` : "";
        els.renderStatus.textContent = `Rendering video... ${elapsed}s${sceneLabel}`;
      } else if (payload.status === "completed") {
        const result = payload.result || {};
        const elapsed = Math.max(1, Math.round((Date.now() - started) / 1000));
        els.renderStatus.textContent = `Render ready in ${elapsed}s.`;
        state.activeRenderJobId = "";
        state.activeRenderStartedAt = 0;
        if (els.renderPreview && result.downloadUrl) {
          els.renderPreview.src = result.downloadUrl;
          els.renderPreview.load();
        }
        if (els.renderLink && result.downloadUrl) {
          els.renderLink.href = result.downloadUrl;
          els.renderLink.hidden = false;
          els.renderLink.textContent = "Open rendered video";
        }
        persistWorkspaceState();
        logAction("render_job_completed", {
          jobId: payload.id || state.activeRenderJobId,
          downloadUrl: result.downloadUrl || "",
          duration: result.duration || 0,
        });
        return;
      } else if (payload.status === "failed") {
        state.activeRenderJobId = "";
        state.activeRenderStartedAt = 0;
        els.renderStatus.textContent = payload.error || "Render failed.";
        persistWorkspaceState();
        logAction("render_job_failed", {
          jobId: payload.id || "",
          error: payload.error || "Render failed.",
        }, "error");
        return;
      }
      persistWorkspaceState();
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  } finally {
    state.renderPolling = false;
  }
}

function renderBootstrap(payload) {
  els.modelBadge.innerHTML = `
    <strong>Script: ${escapeHtml(payload.models.script || "")}</strong>
    <div>Search: ${escapeHtml(payload.models.search || "")}</div>
    <div>Fallback: ${escapeHtml(payload.models.imageFallback || "")}</div>
  `;
  renderSegmented(els.inputModes, payload.inputModes, state.inputMode, (id) => { state.inputMode = id; init(); });
  renderChoiceList(els.projectModes, payload.projectModes, state.projectMode, (id) => { state.projectMode = id; init(); });
  const availableSceneModes = payload.sceneEngineModes || [];
  const validSceneModeIds = new Set(availableSceneModes.map((item) => String(item.id || "")));
  if (!validSceneModeIds.has(state.sceneEngineMode)) {
    state.sceneEngineMode = "fast";
  }
  renderChoiceList(els.sceneEngineModes, availableSceneModes, state.sceneEngineMode, (id) => { state.sceneEngineMode = id || "fast"; init(); });
  renderChoiceList(els.styles, payload.styles, state.styleId, (id) => { state.styleId = id; init(); });
  renderSegmented(els.durations, payload.durations, state.durationId, (id) => { state.durationId = id; init(); });
  renderSegmented(
    els.backgrounds,
    payload.backgroundVideos,
    String(state.backgroundIndex),
    (id) => { state.backgroundIndex = Number(id); init(); }
  );
  renderChoiceList(els.subtitleTemplates, payload.subtitleTemplates, state.subtitleTemplateId, (id) => {
    state.subtitleTemplateId = id;
    init();
  });
  renderSegmented(els.subtitlePositions, payload.subtitlePositions, state.subtitlePosition, (id) => {
    state.subtitlePosition = id;
    init();
  });
  const audioModeOptions = [
    { id: "free", name: "Free TTS" },
    { id: "paced", name: "Paced TTS" },
    { id: "original", name: "Original Voice" },
  ];
  renderSegmented(els.referenceAudioModes, audioModeOptions, state.referenceAudioMode, (id) => {
    state.referenceAudioMode = id;
    persistWorkspaceState();
  });
  const soundEffectOptions = [
    { id: "on", name: "SFX On" },
    { id: "off", name: "SFX Off" },
  ];
  renderSegmented(els.soundEffectModes, soundEffectOptions, state.soundEffectsEnabled !== false ? "on" : "off", (id) => {
    state.soundEffectsEnabled = id !== "off";
    persistWorkspaceState();
  });
  renderSegmented(
    els.searchProviders,
    payload.searchProviders,
    state.searchProvider || "gpt_search",
    (id) => { state.searchProvider = id; init(); }
  );
  renderSegmented(
    els.searchModes,
    payload.searchModes,
    state.searchMode || "mixed",
    (id) => { state.searchMode = id; init(); }
  );
  renderCharacters(payload.characters);
  renderAssets();
  renderSearchResults();
  if (state.latestPlan) {
    renderScriptPlan(getWorkingPlan() || state.latestPlan, "");
  } else {
    renderMediaPlan(null);
  }
  if (els.directorStatus && !state.visualDirectorReport.length) {
    els.directorStatus.textContent = state.latestPlan
      ? "Visual director has not run yet. Open Scenes to start visual generation."
      : "Visual director has not run yet.";
  }
  renderUiState();
  window.__projectXDebug = {
    state,
    getLogs: () => [...(state.debugLog || [])],
    clearLogs: () => clearDebugLog(),
    exportLogs: () => JSON.stringify(state.debugLog || [], null, 2),
    buildRenderPayload,
    renderMvp,
  };
}

async function init(force = false) {
  if (!state.bootstrap && !force) {
    restoreWorkspaceState();
    restoreDebugLog();
  }
  // If user reset, always land on Step 1 regardless of saved activeStep
  if (state.projectCleared) {
    state.activeStep = "setupStep";
  }
  if (!state.bootstrap || force) {
    state.bootstrap = await request("/api/bootstrap");
  }
  if (!state.projectCleared && (!state.latestPlan || !state.activeRenderJobId)) {
    try {
      const recent = await request("/api/render/jobs?limit=5");
      const jobs = recent.jobs || [];
      const runningJob = jobs.find((job) => job.status === "running" || job.status === "queued");
      const latestJob = runningJob || jobs.find((job) => job.status === "completed") || jobs[0];
      const req = latestJob?.request || {};
      if (latestJob && !state.latestPlan && req.plan) {
        state.latestPlan = req.plan;
        state.assets = Array.isArray(req.assets) ? req.assets : state.assets;
        state.backgroundIndex = Number.isFinite(req.backgroundIndex) ? req.backgroundIndex : state.backgroundIndex;
        state.subtitleTemplateId = req.subtitleTemplateId || state.subtitleTemplateId;
        state.subtitlePosition = req.subtitlePosition || state.subtitlePosition;
      }
      if (runningJob && !state.activeRenderJobId) {
        state.activeRenderJobId = runningJob.id || "";
        state.activeRenderStartedAt = Number(runningJob.createdAt || 0) * 1000 || Date.now();
      }
      if (!state.activeRenderJobId && latestJob?.status === "completed" && latestJob?.result?.downloadUrl) {
        if (els.renderPreview) {
          els.renderPreview.src = latestJob.result.downloadUrl;
          els.renderPreview.load();
        }
        if (els.renderLink) {
          els.renderLink.href = latestJob.result.downloadUrl;
          els.renderLink.hidden = false;
          els.renderLink.textContent = "Open rendered video";
        }
      }
    } catch (error) {
      console.warn("Failed to recover recent render jobs", error);
      addDebugLog("warn", "init:recover_recent_jobs_failed", { error: error.message });
    }
  }
  if (!state.projectCleared && (!state.latestPlan || !state.activeDirectorJobId)) {
    try {
      const recent = await request("/api/assets/auto-source/jobs?limit=5");
      const jobs = Array.isArray(recent.jobs) ? recent.jobs : [];
      if (!state.latestPlan) {
        const latestDirectorJob = jobs.find((job) => {
          const reqPlan = job?.request?.plan || null;
          return reqPlan && ["running", "queued", "completed"].includes(String(job.status || ""));
        });
        if (latestDirectorJob?.request?.plan) {
          state.latestPlan = latestDirectorJob.request.plan;
        }
      }
      if (!state.latestPlan) {
        const completedDirectorJob = jobs.find((job) => job?.status === "completed" && job?.request?.plan);
        if (completedDirectorJob?.request?.plan) {
          state.latestPlan = completedDirectorJob.request.plan;
        }
      }
      if (!state.latestPlan) {
        throw new Error("No recent auto-source plan available for recovery.");
      }
      if (!state.activeDirectorJobId) {
      const matchingJob = jobs.find((job) => {
        const req = job?.request || {};
        const reqPlan = req.plan || null;
        if (!reqPlan || !samePlanShape(reqPlan, state.latestPlan)) return false;
        return ["running", "queued", "completed"].includes(String(job.status || ""));
      });
      if (matchingJob) {
        state.activeDirectorJobId = matchingJob.id || "";
        if (matchingJob.status === "completed" && matchingJob.result) {
          const result = matchingJob.result || {};
          state.visualDirectorReport = Array.isArray(result.sceneDecisions) ? result.sceneDecisions : [];
          state.visualDirectorQa = result.qaSummary || null;
          mergeAssets(result.importedAssets || []);
        }
      }
      }
    } catch (error) {
      console.warn("Failed to recover recent auto-source jobs", error);
      addDebugLog("warn", "init:recover_recent_auto_source_failed", { error: error.message });
    }
  }
  addDebugLog("info", "init:render_bootstrap", { force, state: stateSummary() });
  renderBootstrap(state.bootstrap);
  if (state.latestPlan) {
    await refreshMediaPlan();
  }
  if (state.activeDirectorJobId) {
    state.activeStep = "mediaStep";
    renderStepState();
    const message = "Recovered scene sourcing task. Checking progress...";
    els.searchStatus.textContent = message;
    if (els.directorStatus) els.directorStatus.textContent = message;
    setDirectorProgress({ stage: "running", message }, { visible: true });
    persistWorkspaceState();
    void pollDirectorJob();
  }
  if (state.activeRenderJobId) {
    const recoveredStep = state.activeStep === "previewStep" ? "previewStep" : "previewStep";
    state.activeStep = recoveredStep;
    renderStepState();
    els.renderStatus.textContent = "Recovered render task. Checking status...";
    persistWorkspaceState();
    void pollRenderJob();
  }
}

window.addEventListener("error", (event) => {
  addDebugLog("error", "window:error", {
    message: event.message,
    source: event.filename,
    line: event.lineno,
    column: event.colno,
  });
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  addDebugLog("error", "window:unhandledrejection", {
    message: reason?.message || String(reason || "Unhandled promise rejection"),
  });
});

els.assetUpload.addEventListener("change", (event) => uploadAssets(Array.from(event.target.files || [])));
if (els.fixSceneAssets) {
  els.fixSceneAssets.addEventListener("click", async () => {
    const directorAssetIds = new Set(
      state.visualDirectorReport.map((d) => d.selectedAssetId).filter(Boolean)
    );
    state.assets = state.assets.filter((a) => directorAssetIds.has(a.id));
    state.sceneMediaOverrides = [];
    renderAssets();
    persistWorkspaceState();
    await refreshMediaPlan();
    if (els.directorStatus) els.directorStatus.textContent = "Scene assignments fixed — showing director picks only.";
  });
}
if (els.clearAssets) {
  els.clearAssets.addEventListener("click", () => {
    if (!confirm("Clear all assets and reset visual director? This cannot be undone.")) return;
    state.assets = [];
    state.visualDirectorReport = [];
    state.visualDirectorStartedForPlan = false;
    state.visualDirectorRunning = false;
    state.activeDirectorJobId = "";
    state.directorPolling = false;
    renderAssets();
    renderMediaPlan(null);
    if (els.directorStatus) els.directorStatus.textContent = "Assets cleared. Run Visual Director to re-source scene media.";
    persistWorkspaceState();
  });
}
if (els.resetProject) {
  els.resetProject.addEventListener("click", () => {
    if (!confirm("Reset everything and start a new project? All script, scenes, and assets will be cleared.")) return;
    // Wipe localStorage entirely so refresh starts clean — no state recovery possible
    try { window.localStorage.removeItem(WORKSPACE_STORAGE_KEY); } catch (_) {}
    // Clear all in-memory state
    state.projectCleared = true;
    state.latestPlan = null;
    state.sceneEdits = [];
    state.bridgeEdit = null;
    state.sceneMediaOverrides = [];
    state.assets = [];
    state.visualDirectorReport = [];
    state.visualDirectorRunning = false;
    state.visualDirectorStartedForPlan = false;
    state.activeDirectorJobId = "";
    state.directorPolling = false;
    state.activeStep = "setupStep";
    // Clear input fields
    if (els.topicInput) els.topicInput.value = "";
    if (els.scriptInput) els.scriptInput.value = "";
    if (els.referenceUrl) els.referenceUrl.value = "";
    // Reset render preview
    if (els.renderPreview) { els.renderPreview.src = ""; els.renderPreview.load(); }
    if (els.renderStatus) els.renderStatus.textContent = "No render yet.";
    if (els.renderLink) els.renderLink.hidden = true;
    // Re-render everything
    renderScriptPlan({}, "");
    renderAssets();
    renderMediaPlan(null);
    renderMediaPlan(null);
    if (els.scriptStatus) els.scriptStatus.textContent = "No script generated yet.";
    if (els.directorStatus) els.directorStatus.textContent = "Visual director has not run yet.";
    if (els.directorProgress) els.directorProgress.hidden = true;
    setActiveStep("setupStep");
  });
}
if (els.referenceVideoUpload) {
  els.referenceVideoUpload.addEventListener("change", async (event) => {
    const [file] = Array.from(event.target.files || []);
    if (!file) return;
    if (els.referenceStatus) els.referenceStatus.textContent = "Uploading reference video...";
    try {
      const [asset] = await uploadAssets([file]);
      if (asset?.id) {
        state.referenceAssetId = asset.id;
        renderReferenceAssetOptions();
      }
    } catch (error) {
      if (els.referenceStatus) els.referenceStatus.textContent = error.message;
    }
    event.target.value = "";
  });
}
if (els.referenceAssetSelect) {
  els.referenceAssetSelect.addEventListener("change", () => {
    state.referenceAssetId = els.referenceAssetSelect.value || "";
    renderReferenceAssetOptions();
  });
}
if (els.referenceUrl) {
  els.referenceUrl.addEventListener("input", () => {
    renderReferenceAssetOptions();
  });
}
els.captureDesktop.addEventListener("click", () => capturePage("desktop"));
els.captureMobile.addEventListener("click", () => capturePage("mobile"));
els.captureClip.addEventListener("click", () => captureClip("desktop"));
els.searchAssets.addEventListener("click", searchAssets);
els.searchAndImport.addEventListener("click", searchAndImportAssets);
els.autoSourceAssets.addEventListener("click", autoSourceAssets);
els.previewStewie.addEventListener("click", () => previewCharacter("stewie"));
els.previewPeter.addEventListener("click", () => previewCharacter("peter"));
els.generatePlan.addEventListener("click", handleGeneratePlanClick);
if (els.regenerateScript) els.regenerateScript.addEventListener("click", regenerateScript);
if (els.regenerateHooks) els.regenerateHooks.addEventListener("click", regenerateHooks);
if (els.addScene) els.addScene.addEventListener("click", addManualScene);
els.renderMvp.addEventListener("click", renderMvp);
els.refreshMediaPlan.addEventListener("click", async () => {
  await setActiveStep("mediaStep");
  await refreshMediaPlan();
});
els.prevStep.addEventListener("click", async () => shiftStep(-1));
els.nextStep.addEventListener("click", async () => shiftStep(1));
els.stepLinks.forEach((button) => {
  button.addEventListener("click", async () => {
    const targetId = button.getAttribute("data-step-link");
    // Block jumping to mediaStep or previewStep without a plan
    if (["mediaStep", "previewStep"].includes(targetId) && !state.latestPlan) {
      els.scriptStatus.textContent = "Generate a script first before proceeding to Scenes.";
      await setActiveStep("scriptStep");
      return;
    }
    await setActiveStep(targetId);
  });
});
[
  els.topicInput,
  els.scriptInput,
  els.referenceUrl,
  els.productName,
  els.productSummary,
  els.productUrl,
  els.targetAudience,
  els.ctaText,
  els.captureUrl,
  els.searchQuery,
].filter(Boolean).forEach((node) => {
  node.addEventListener("input", () => {
    persistWorkspaceState();
  });
  node.addEventListener("change", () => {
    persistWorkspaceState();
  });
});
window.addEventListener("beforeunload", () => {
  persistWorkspaceState();
});
init().catch((error) => {
  setEmptyState(els.results, error.message);
});
