const state = {
  user: null,
  jobs: [],
  sourceVideos: [],
  sourceInput: "",
  inputType: null,
  selectedCharacterIds: ["stewie_clean", "peter_clean"],
  subtitleTemplateId: "signal-yellow",
  subtitlePosition: "safe",
  projectMode: "growth",
  videoStyleId: "educational",
  scriptInputMode: "topic",
  productName: "",
  productSummary: "",
  productUrl: "",
  targetAudience: "",
  ctaText: "",
  characters: [],
  subtitleTemplates: [],
  subtitlePositions: [],
  projectModes: [],
  videoStyles: [],
  scriptInputOptions: [],
  artifactMap: {},
  sourceVisibleCount: 12,
  queueVisibleCount: 5,
  panelState: {},
  expandedJobIds: {},
  queueFilter: "attention",
  activeEditorJobId: null,
  editorState: null,
  editorDirty: false,
};

const STORAGE_KEY = "parkourforge-worker-state";
const LEGACY_STORAGE_KEY = "codex-video-state";

const els = {
  workspaceCard: document.getElementById("workspaceCard"),
  intakeForm: document.getElementById("intakeForm"),
  sourceInput: document.getElementById("sourceInput"),
  uploadInput: document.getElementById("uploadInput"),
  sourceMeta: document.getElementById("sourceMeta"),
  projectModeList: document.getElementById("projectModeList"),
  adBriefPanel: document.getElementById("adBriefPanel"),
  productNameInput: document.getElementById("productNameInput"),
  productUrlInput: document.getElementById("productUrlInput"),
  targetAudienceInput: document.getElementById("targetAudienceInput"),
  ctaTextInput: document.getElementById("ctaTextInput"),
  productSummaryInput: document.getElementById("productSummaryInput"),
  characterList: document.getElementById("characterList"),
  subtitleTemplateList: document.getElementById("subtitleTemplateList"),
  subtitlePositionList: document.getElementById("subtitlePositionList"),
  videoGrid: document.getElementById("videoGrid"),
  selectionSummary: document.getElementById("selectionSummary"),
  visibleCountLabel: document.getElementById("visibleCountLabel"),
  generateBtn: document.getElementById("generateBtn"),
  selectionMoreRow: document.getElementById("selectionMoreRow"),
  selectionFooterRow: document.getElementById("selectionFooterRow"),
  jobsList: document.getElementById("jobsList"),
  queueFilterList: document.getElementById("queueFilterList"),
  queueSummary: document.getElementById("queueSummary"),
  queueLoadMoreBtn: document.getElementById("queueLoadMoreBtn"),
  packsList: document.getElementById("packsList"),
  editorPanel: document.getElementById("editorPanel"),
  editorTitle: document.getElementById("editorTitle"),
  editorMeta: document.getElementById("editorMeta"),
  editorStatus: document.getElementById("editorStatus"),
  editorSeedBtn: document.getElementById("editorSeedBtn"),
  editorAddSceneBtn: document.getElementById("editorAddSceneBtn"),
  editorSaveBtn: document.getElementById("editorSaveBtn"),
  editorRenderBtn: document.getElementById("editorRenderBtn"),
  captureProductUrlBtn: document.getElementById("captureProductUrlBtn"),
  clipProductUrlBtn: document.getElementById("clipProductUrlBtn"),
  editorBridgeCard: document.getElementById("editorBridgeCard"),
  editorAssetsList: document.getElementById("editorAssetsList"),
  editorScenesList: document.getElementById("editorScenesList"),
  refreshBtn: document.getElementById("refreshBtn"),
  selectAllBtn: document.getElementById("selectAllBtn"),
  clearAllBtn: document.getElementById("clearAllBtn"),
  loadMoreBtn: document.getElementById("loadMoreBtn"),
  showAllBtn: document.getElementById("showAllBtn"),
  resetWorkspaceBtn: document.getElementById("resetWorkspaceBtn"),
  videoCardTemplate: document.getElementById("videoCardTemplate"),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || payload.detail || "Request failed");
  }
  return payload;
}

function actionButton(label, onClick, className = "action-btn") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function parseIsoDate(value) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatElapsedMs(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function jobElapsedLabel(job) {
  const created = parseIsoDate(job.createdAt);
  if (created == null) return "";
  const updated = parseIsoDate(job.updatedAt);
  const end = job.status === "PROCESSING" || job.status === "QUEUED" ? Date.now() : updated ?? Date.now();
  const elapsed = Math.max(0, end - created);
  const prefix = job.status === "PROCESSING" || job.status === "QUEUED" ? "Generating" : "Generated";
  return `${prefix} ${formatElapsedMs(elapsed)}`;
}

function saveLocalState() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      projectMode: state.projectMode,
      videoStyleId: state.videoStyleId,
      scriptInputMode: state.scriptInputMode,
      productName: state.productName,
      productSummary: state.productSummary,
      productUrl: state.productUrl,
      targetAudience: state.targetAudience,
      ctaText: state.ctaText,
      selectedCharacterIds: state.selectedCharacterIds,
      subtitleTemplateId: state.subtitleTemplateId,
      subtitlePosition: state.subtitlePosition,
      panelState: state.panelState,
      queueFilter: state.queueFilter,
      queueVisibleCount: state.queueVisibleCount,
    })
  );
}

function restoreLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.projectMode = parsed.projectMode || state.projectMode;
    state.videoStyleId = parsed.videoStyleId || state.videoStyleId;
    state.scriptInputMode = parsed.scriptInputMode || state.scriptInputMode;
    state.productName = parsed.productName || state.productName;
    state.productSummary = parsed.productSummary || state.productSummary;
    state.productUrl = parsed.productUrl || state.productUrl;
    state.targetAudience = parsed.targetAudience || state.targetAudience;
    state.ctaText = parsed.ctaText || state.ctaText;
    state.selectedCharacterIds = Array.isArray(parsed.selectedCharacterIds) ? parsed.selectedCharacterIds : state.selectedCharacterIds;
    state.subtitleTemplateId = parsed.subtitleTemplateId || state.subtitleTemplateId;
    state.subtitlePosition = parsed.subtitlePosition || state.subtitlePosition;
    state.panelState = parsed.panelState && typeof parsed.panelState === "object" ? parsed.panelState : state.panelState;
    state.queueFilter = parsed.queueFilter || state.queueFilter;
    state.queueVisibleCount = Number(parsed.queueVisibleCount) || state.queueVisibleCount;
  } catch {}
}

function getDefaultPanelState(key) {
  return {
    source: true,
    cast: false,
    delivery: false,
    selection: false,
    queue: true,
    workspace: false,
  }[key] ?? true;
}

function isPanelExpanded(key) {
  return state.panelState[key] ?? getDefaultPanelState(key);
}

function renderPanels() {
  document.querySelectorAll(".collapsible-panel").forEach((panel) => {
    const key = panel.dataset.panelKey;
    const expanded = isPanelExpanded(key);
    panel.classList.toggle("collapsed", !expanded);
    const button = panel.querySelector("[data-toggle-panel]");
    if (button) {
      button.textContent = expanded ? "Collapse" : "Expand";
      button.setAttribute("aria-expanded", String(expanded));
    }
  });
}

function resetSourceState() {
  state.sourceVideos = [];
  state.sourceInput = "";
  state.inputType = null;
  state.sourceVisibleCount = 12;
  state.panelState.selection = false;
  saveLocalState();
  renderPanels();
  renderSourceVideos();
  renderWorkspaceNotes();
}

function setAdBriefVisibility() {
  els.adBriefPanel.classList.toggle("hidden", state.projectMode !== "ad");
}

function createEmptyEditorState() {
  return {
    plan: { scenes: [] },
    bridge: null,
    sceneMedia: [],
    assets: [],
    ttsSettings: { speedMultiplier: 1.0 },
  };
}

function normalizeEditorState(raw, job = null) {
  const next = createEmptyEditorState();
  if (raw && typeof raw === "object") {
    next.plan = raw.plan && typeof raw.plan === "object" ? raw.plan : next.plan;
    next.bridge = raw.bridge && typeof raw.bridge === "object" ? raw.bridge : raw.bridge === null ? null : next.bridge;
    next.sceneMedia = Array.isArray(raw.sceneMedia) ? raw.sceneMedia : [];
    next.assets = Array.isArray(raw.assets) ? raw.assets : [];
    next.ttsSettings = raw.ttsSettings && typeof raw.ttsSettings === "object" ? raw.ttsSettings : { speedMultiplier: 1.0 };
  }
  if (!Array.isArray(next.plan.scenes)) {
    next.plan.scenes = [];
  }
  if (!next.bridge && job?.projectMode === "ad") {
    next.bridge = {
      enabled: true,
      text: job.productName ? `Bridge into ${job.productName}.` : "Bridge into the product.",
      cta: job.ctaText || "",
    };
  }
  return next;
}

function getActiveEditorJob() {
  return state.jobs.find((job) => job.id === state.activeEditorJobId) || null;
}

function markEditorDirty(message = "") {
  state.editorDirty = true;
  els.editorStatus.textContent = message || "Draft changed. Save when ready.";
}

function getEditorScenes() {
  return state.editorState?.plan?.scenes || [];
}

function sceneAudioMode(scene) {
  const value = String(scene?.audioMode || "").trim().toLowerCase();
  if (value) return value;
  return Array.isArray(scene?.sourceSegments) && scene.sourceSegments.length ? "original" : "cloned_tts";
}

function upsertEditorScene(index, patch) {
  if (!state.editorState) return;
  const scenes = [...getEditorScenes()];
  const current = scenes[index] || { speaker: "Stewie", line: "", visual: "", purpose: "manual insert" };
  scenes[index] = { ...current, ...patch, manualEdit: true, draftSource: "editor" };
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  markEditorDirty();
  renderWorkspaceNotes();
}

function removeEditorScene(index) {
  if (!state.editorState) return;
  const scenes = [...getEditorScenes()];
  scenes.splice(index, 1);
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  state.editorState.sceneMedia = (state.editorState.sceneMedia || [])
    .filter((item) => Number(item.sceneIndex) !== index)
    .map((item) => ({
      ...item,
      sceneIndex: Number(item.sceneIndex) > index ? Number(item.sceneIndex) - 1 : Number(item.sceneIndex),
    }));
  markEditorDirty("Scene removed. Save when ready.");
  renderWorkspaceNotes();
}

function addEditorScene() {
  if (!state.editorState) {
    state.editorState = createEmptyEditorState();
  }
  const scenes = [...getEditorScenes()];
  scenes.push({
    speaker: "Stewie",
    line: "",
    visual: "",
    purpose: "manual insert",
    manualEdit: true,
    draftSource: "editor",
  });
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  markEditorDirty(`Added Scene ${scenes.length}.`);
  renderWorkspaceNotes();
}

function setSceneMediaOverride(sceneIndex, assetId, placement = "center-card") {
  if (!state.editorState) return;
  const next = (state.editorState.sceneMedia || []).filter((item) => Number(item.sceneIndex) !== sceneIndex);
  if (assetId) {
    next.push({ sceneIndex, assetId, placement });
  }
  state.editorState.sceneMedia = next.sort((a, b) => Number(a.sceneIndex) - Number(b.sceneIndex));
  markEditorDirty();
  renderWorkspaceNotes();
}

function setScenePlacementOverride(sceneIndex, placement) {
  if (!state.editorState) return;
  const existing = (state.editorState.sceneMedia || []).find((item) => Number(item.sceneIndex) === sceneIndex);
  if (!existing) return;
  setSceneMediaOverride(sceneIndex, existing.assetId, placement || "center-card");
}

async function loadEditorState(jobId) {
  const payload = await request(`/api/jobs/${jobId}/editor-state`);
  const job = state.jobs.find((item) => item.id === jobId) || null;
  state.activeEditorJobId = jobId;
  state.editorState = normalizeEditorState(payload.editorState, job);
  state.editorDirty = false;
  els.editorStatus.textContent = "Draft loaded.";
  state.panelState.workspace = true;
  saveLocalState();
  renderPanels();
  renderWorkspaceNotes();
}

async function saveEditorState() {
  const job = getActiveEditorJob();
  if (!job || !state.editorState) return;
  const payload = {
    plan: state.editorState.plan || { scenes: [] },
    bridge: state.editorState.bridge || null,
    sceneMedia: state.editorState.sceneMedia || [],
    assets: state.editorState.assets || [],
  };
  await request(`/api/jobs/${job.id}/editor-state`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  state.editorDirty = false;
  els.editorStatus.textContent = "Draft saved.";
}

async function renderEditorJob() {
  const job = getActiveEditorJob();
  if (!job) return;
  if (state.editorDirty) {
    await saveEditorState();
  }
  els.editorStatus.textContent = "Queuing soft ad render...";
  await request(`/api/jobs/${job.id}/render-ad`, {
    method: "POST",
  });
  await loadBootstrap();
}

async function seedEditorState() {
  const job = getActiveEditorJob();
  if (!job) return;
  els.editorStatus.textContent = "Seeding ad draft...";
  const payload = await request(`/api/jobs/${job.id}/editor-state/seed`, {
    method: "POST",
  });
  state.editorState = normalizeEditorState(payload.editorState, job);
  state.editorDirty = false;
  els.editorStatus.textContent = "Ad draft seeded.";
  renderWorkspaceNotes();
}

async function importProductUrlAsset(mode = "capture") {
  const job = getActiveEditorJob();
  const targetUrl = String(job?.productUrl || state.productUrl || "").trim();
  if (!targetUrl) {
    els.editorStatus.textContent = "Add a product URL first.";
    return;
  }
  els.editorStatus.textContent = mode === "clip" ? "Generating product clip..." : "Capturing product page...";
  const payload = await request(mode === "clip" ? "/api/page/clip" : "/api/page/capture", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: targetUrl, device: "Desktop Chrome", waitMs: 1200 }),
  });
  if (!state.editorState) {
    state.editorState = createEmptyEditorState();
  }
  const asset = {
    id: payload.id,
    label: mode === "clip" ? "Product URL clip" : "Product URL capture",
    url: payload.url,
    previewImageUrl: payload.previewImageUrl,
    type: mode === "clip" ? "page-clip" : "page-capture",
  };
  state.editorState.assets = [...(state.editorState.assets || []), asset];
  markEditorDirty(mode === "clip" ? "Product clip added." : "Product capture added.");
  renderWorkspaceNotes();
}

function renderEditorBridge() {
  const bridge = state.editorState?.bridge;
  if (!bridge || bridge.enabled === false) {
    els.editorBridgeCard.classList.add("hidden");
    els.editorBridgeCard.innerHTML = "";
    return;
  }
  els.editorBridgeCard.classList.remove("hidden");
  const notes = Array.isArray(bridge.editNotes) ? bridge.editNotes : [];
  els.editorBridgeCard.innerHTML = `
    <article class="note-card">
      ${notes.length ? `<div class="bridge-guidance"><strong>Editor guidance</strong><ul class="subtle">${notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul></div>` : ""}
      <strong>Bridge</strong>
      <label class="scene-select-wrap">
        <span class="subtle">Bridge copy</span>
        <textarea data-editor-bridge-text class="scene-textarea" rows="3">${escapeHtml(bridge.text || "")}</textarea>
      </label>
      <label class="scene-select-wrap">
        <span class="subtle">CTA</span>
        <textarea data-editor-bridge-cta class="scene-textarea" rows="2">${escapeHtml(bridge.cta || "")}</textarea>
      </label>
    </article>
  `;
  const textInput = els.editorBridgeCard.querySelector("[data-editor-bridge-text]");
  const ctaInput = els.editorBridgeCard.querySelector("[data-editor-bridge-cta]");
  if (textInput) {
    textInput.addEventListener("change", (event) => {
      state.editorState.bridge = { ...(state.editorState.bridge || {}), enabled: true, text: event.target.value, draftSource: "editor" };
      markEditorDirty();
    });
  }
  if (ctaInput) {
    ctaInput.addEventListener("change", (event) => {
      state.editorState.bridge = { ...(state.editorState.bridge || {}), enabled: true, cta: event.target.value, draftSource: "editor" };
      markEditorDirty();
    });
  }
}

function renderEditorAssets() {
  const assets = state.editorState?.assets || [];
  if (!assets.length) {
    els.editorAssetsList.className = "editor-assets empty-state";
    els.editorAssetsList.innerHTML = "<p>No editor assets yet.</p>";
    return;
  }
  els.editorAssetsList.className = "editor-assets";
  els.editorAssetsList.innerHTML = assets
    .map(
      (asset) => `
        <article class="note-card">
          <strong>${escapeHtml(asset.label || asset.id || "Asset")}</strong>
          <p class="subtle">${escapeHtml(asset.type || "manual asset")}</p>
          <div class="artifact-list">
            ${asset.previewImageUrl ? `<a class="artifact-link" href="${escapeHtml(asset.previewImageUrl)}" target="_blank" rel="noreferrer"><strong>Preview</strong><span>${escapeHtml(asset.previewImageUrl)}</span></a>` : ""}
            ${asset.url ? `<a class="artifact-link" href="${escapeHtml(asset.url)}" target="_blank" rel="noreferrer"><strong>Use asset</strong><span>${escapeHtml(asset.url)}</span></a>` : ""}
          </div>
        </article>
      `
    )
    .join("");
}

function renderEditorScenes() {
  const scenes = getEditorScenes();
  const assets = state.editorState?.assets || [];
  const mediaOverrides = state.editorState?.sceneMedia || [];
  if (!scenes.length) {
    els.editorScenesList.className = "editor-scenes empty-state";
    els.editorScenesList.innerHTML = "<p>No scenes yet. Add one to start editing.</p>";
    return;
  }
  els.editorScenesList.className = "editor-scenes";
  els.editorScenesList.innerHTML = scenes
    .map((scene, index) => {
      const currentMedia = mediaOverrides.find((item) => Number(item.sceneIndex) === index) || null;
      const activeAudioMode = sceneAudioMode(scene);
      const assetOptions = [`<option value=\"\">No media</option>`]
        .concat(
          assets.map((asset) => `<option value="${escapeHtml(asset.id)}" ${currentMedia?.assetId === asset.id ? "selected" : ""}>${escapeHtml(asset.label || asset.id)}</option>`)
        )
        .join("");
      return `
        <article class="note-card scene-card">
          <div class="scene-head">
            <strong>Scene ${index + 1}</strong>
            <button type="button" class="ghost" data-editor-scene-remove="${index}">Remove</button>
          </div>
          <div class="editor-scene-grid">
            <label class="scene-select-wrap">
              <span class="subtle">Speaker</span>
              <select data-editor-scene-speaker="${index}">
                <option value="Stewie" ${String(scene.speaker || "") === "Stewie" ? "selected" : ""}>Stewie</option>
                <option value="Peter" ${String(scene.speaker || "") === "Peter" ? "selected" : ""}>Peter</option>
              </select>
            </label>
            <label class="scene-select-wrap">
              <span class="subtle">Placement</span>
              <select data-editor-scene-placement="${index}">
                <option value="center-card" ${String(currentMedia?.placement || "") === "center-card" ? "selected" : ""}>Center card</option>
                <option value="feature-full" ${String(currentMedia?.placement || "") === "feature-full" ? "selected" : ""}>Feature full</option>
                <option value="top-card" ${String(currentMedia?.placement || "") === "top-card" ? "selected" : ""}>Top card</option>
              </select>
            </label>
            <label class="scene-select-wrap">
              <span class="subtle">Audio mode</span>
              <select data-editor-scene-audio-mode="${index}">
                <option value="original" ${activeAudioMode === "original" ? "selected" : ""}>Original</option>
                <option value="cloned_tts" ${activeAudioMode === "cloned_tts" ? "selected" : ""}>Cloned TTS</option>
                <option value="plain_tts" ${activeAudioMode === "plain_tts" ? "selected" : ""}>Plain TTS</option>
              </select>
            </label>
          </div>
          <label class="scene-select-wrap">
            <span class="subtle">Script</span>
            <textarea data-editor-scene-line="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.line || "")}</textarea>
          </label>
          <label class="scene-select-wrap">
            <span class="subtle">Visual</span>
            <textarea data-editor-scene-visual="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.visual || "")}</textarea>
          </label>
          <label class="scene-select-wrap">
            <span class="subtle">Scene media</span>
            <select data-editor-scene-media="${index}">${assetOptions}</select>
          </label>
        </article>
      `;
    })
    .join("");

  scenes.forEach((_, index) => {
    const speakerInput = els.editorScenesList.querySelector(`[data-editor-scene-speaker="${index}"]`);
    const placementInput = els.editorScenesList.querySelector(`[data-editor-scene-placement="${index}"]`);
    const audioModeInput = els.editorScenesList.querySelector(`[data-editor-scene-audio-mode="${index}"]`);
    const lineInput = els.editorScenesList.querySelector(`[data-editor-scene-line="${index}"]`);
    const visualInput = els.editorScenesList.querySelector(`[data-editor-scene-visual="${index}"]`);
    const mediaInput = els.editorScenesList.querySelector(`[data-editor-scene-media="${index}"]`);
    const removeBtn = els.editorScenesList.querySelector(`[data-editor-scene-remove="${index}"]`);
    if (speakerInput) {
      speakerInput.addEventListener("change", (event) => upsertEditorScene(index, { speaker: event.target.value }));
    }
    if (placementInput) {
      placementInput.addEventListener("change", (event) => setScenePlacementOverride(index, event.target.value));
    }
    if (audioModeInput) {
      audioModeInput.addEventListener("change", (event) => upsertEditorScene(index, { audioMode: event.target.value }));
    }
    if (lineInput) {
      lineInput.addEventListener("change", (event) => upsertEditorScene(index, { line: event.target.value }));
    }
    if (visualInput) {
      visualInput.addEventListener("change", (event) => upsertEditorScene(index, { visual: event.target.value }));
    }
    if (mediaInput) {
      mediaInput.addEventListener("change", (event) => {
        const placement = els.editorScenesList.querySelector(`[data-editor-scene-placement="${index}"]`)?.value || "center-card";
        setSceneMediaOverride(index, event.target.value, placement);
      });
    }
    if (removeBtn) {
      removeBtn.addEventListener("click", () => removeEditorScene(index));
    }
  });
}

function renderEditorPanel() {
  const job = getActiveEditorJob();
  if (!job || !state.editorState) {
    els.editorPanel.classList.add("hidden");
    els.editorTitle.textContent = "No job selected";
    els.editorMeta.textContent = "Choose a job from Queue to edit bridge copy and scenes.";
    els.editorStatus.textContent = "No draft loaded.";
    els.editorBridgeCard.innerHTML = "";
    els.editorAssetsList.className = "editor-assets empty-state";
    els.editorAssetsList.innerHTML = "<p>No editor assets yet.</p>";
    els.editorScenesList.className = "editor-scenes empty-state";
    els.editorScenesList.innerHTML = "<p>No scenes yet. Add one to start editing.</p>";
    return;
  }
  els.editorPanel.classList.remove("hidden");
  els.editorTitle.textContent = job.title;
  els.editorMeta.textContent = `${job.projectMode} · ${job.videoStyleId} · ${job.status}`;
  els.editorSeedBtn.hidden = job.projectMode !== "ad";
  els.editorRenderBtn.hidden = job.projectMode !== "ad";
  if (!state.editorDirty && els.editorStatus.textContent === "No draft loaded.") {
    els.editorStatus.textContent = "Draft loaded.";
  }
  renderEditorBridge();
  renderEditorAssets();
  renderEditorScenes();
}

function renderWorkspaceStatus() {
  if (!state.user) {
    els.workspaceCard.innerHTML = "";
    return;
  }
  const queued = state.jobs.filter((job) => job.status === "QUEUED").length;
  const processing = state.jobs.filter((job) => job.status === "PROCESSING").length;
  const failed = state.jobs.filter((job) => job.status === "FAILED").length;
  els.workspaceCard.innerHTML = `
    <p class="eyebrow">Workspace</p>
    <h2>${state.jobs.length} tracked runs</h2>
    <p class="subtle">${processing} processing · ${queued} queued · ${failed} failed</p>
    <p class="subtle">${escapeHtml(state.user.planName)}</p>
  `;
}

function toggleCharacter(id) {
  const target = state.characters.find((item) => item.id === id);
  if (!target) return;
  const next = state.selectedCharacterIds.filter((itemId) => {
    const item = state.characters.find((candidate) => candidate.id === itemId);
    return item && item.slot !== target.slot;
  });
  next.push(id);
  state.selectedCharacterIds = next.slice(0, 2);
  saveLocalState();
  renderCharacters();
  renderWorkspaceNotes();
}

function renderCharacters() {
  els.characterList.innerHTML = "";
  state.characters.forEach((item) => {
    const active = state.selectedCharacterIds.includes(item.id);
    const button = document.createElement("label");
    button.className = `choice ${active ? "active" : ""}`;
    button.innerHTML = `
      <input type="checkbox" ${active ? "checked" : ""} />
      <strong>${escapeHtml(item.name)}</strong>
      <p class="subtle">${escapeHtml(item.description)}</p>
    `;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      toggleCharacter(item.id);
    });
    els.characterList.appendChild(button);
  });
}

function renderSubtitleTemplates() {
  els.subtitleTemplateList.innerHTML = "";
  state.subtitleTemplates.forEach((item) => {
    const active = state.subtitleTemplateId === item.id;
    const node = document.createElement("label");
    node.className = `choice ${active ? "active" : ""}`;
    node.innerHTML = `
      <input type="radio" ${active ? "checked" : ""} />
      <strong>${escapeHtml(item.name)}</strong>
      <p class="subtle">${escapeHtml(item.description)}</p>
    `;
    node.addEventListener("click", (event) => {
      event.preventDefault();
      state.subtitleTemplateId = item.id;
      saveLocalState();
      renderSubtitleTemplates();
      renderWorkspaceNotes();
    });
    els.subtitleTemplateList.appendChild(node);
  });
}

function renderSubtitlePositions() {
  els.subtitlePositionList.innerHTML = "";
  state.subtitlePositions.forEach((item) => {
    const button = document.createElement("button");
    button.textContent = item.name;
    button.className = state.subtitlePosition === item.id ? "active" : "";
    button.addEventListener("click", () => {
      state.subtitlePosition = item.id;
      saveLocalState();
      renderSubtitlePositions();
      renderWorkspaceNotes();
    });
    els.subtitlePositionList.appendChild(button);
  });
}

function renderOptionChoices(target, items, activeId, onSelect) {
  target.innerHTML = "";
  items.forEach((item) => {
    const active = activeId === item.id;
    const node = document.createElement("label");
    node.className = `choice ${active ? "active" : ""}`;
    node.innerHTML = `
      <input type="radio" ${active ? "checked" : ""} />
      <strong>${escapeHtml(item.name)}</strong>
      ${item.description ? `<p class="subtle">${escapeHtml(item.description)}</p>` : ""}
    `;
    node.addEventListener("click", (event) => {
      event.preventDefault();
      onSelect(item.id);
    });
    target.appendChild(node);
  });
}

function renderProjectModes() {
  renderOptionChoices(els.projectModeList, state.projectModes, state.projectMode, (id) => {
    state.projectMode = id;
    saveLocalState();
    setAdBriefVisibility();
    renderProjectModes();
    renderWorkspaceNotes();
  });
}

function renderVideoStyles() {
  if (!els.videoStyleList) return;
  renderOptionChoices(els.videoStyleList, state.videoStyles, state.videoStyleId, (id) => {
    state.videoStyleId = id;
    saveLocalState();
    renderVideoStyles();
    renderWorkspaceNotes();
  });
}

function renderScriptInputOptions() {
  if (!els.scriptInputModeList) return;
  renderOptionChoices(els.scriptInputModeList, state.scriptInputOptions, state.scriptInputMode, (id) => {
    state.scriptInputMode = id;
    saveLocalState();
    renderScriptInputOptions();
    renderWorkspaceNotes();
  });
}

function syncAdBriefInputs() {
  els.productNameInput.value = state.productName;
  els.productUrlInput.value = state.productUrl;
  els.targetAudienceInput.value = state.targetAudience;
  els.ctaTextInput.value = state.ctaText;
  els.productSummaryInput.value = state.productSummary;
}

function renderSourceMeta() {
  const selectedCount = state.sourceVideos.filter((item) => item.selected).length;
  const visible = Math.min(state.sourceVisibleCount, state.sourceVideos.length);
  els.selectionSummary.textContent = `${selectedCount} videos selected`;
  els.sourceMeta.textContent = state.inputType ? `${state.inputType} source loaded` : "";
  els.visibleCountLabel.textContent = state.sourceVideos.length ? `Showing ${visible} of ${state.sourceVideos.length}` : "";
  els.sourceInput.value = state.sourceInput;
  els.generateBtn.disabled = !selectedCount;
  syncAdBriefInputs();
  setAdBriefVisibility();
}

function renderSourceVideos() {
  if (!state.sourceVideos.length) {
    if (isPanelExpanded("selection")) {
      state.panelState.selection = false;
      saveLocalState();
      renderPanels();
    }
    els.videoGrid.className = "video-grid empty-state";
    els.videoGrid.innerHTML = "<p>Load a profile, reel, or local file to populate this panel.</p>";
    els.loadMoreBtn.hidden = true;
    els.showAllBtn.hidden = true;
    els.selectionMoreRow.hidden = true;
    els.selectionFooterRow.hidden = true;
    renderSourceMeta();
    return;
  }

  els.videoGrid.className = "video-grid";
  els.videoGrid.innerHTML = "";
  els.selectionMoreRow.hidden = false;
  els.selectionFooterRow.hidden = false;
  state.sourceVideos.slice(0, state.sourceVisibleCount).forEach((video) => {
    const fragment = els.videoCardTemplate.content.cloneNode(true);
    const input = fragment.querySelector("input");
    const title = fragment.querySelector(".video-title");
    const subline = fragment.querySelector(".video-subline");
    const badges = fragment.querySelector(".video-badges");
    const actions = fragment.querySelector(".video-card-actions");

    input.checked = Boolean(video.selected);
    input.addEventListener("change", () => {
      video.selected = input.checked;
      renderSourceMeta();
      renderWorkspaceNotes();
    });

    title.textContent = video.title;
    subline.textContent = `${video.durationLabel} · ${video.publishedAt} · ${video.sourceLabel}`;
    badges.innerHTML = `
      <span class="video-badge">${escapeHtml(video.durationLabel)}</span>
      <span class="video-badge">${escapeHtml(video.publishedAt)}</span>
    `;

    if (video.previewUrl) {
      actions.appendChild(actionButton("Open preview", () => window.open(video.previewUrl, "_blank")));
    }
    if (video.sourceRef) {
      const sourceTarget = String(video.sourceRef).startsWith("http") ? video.sourceRef : video.previewUrl;
      if (sourceTarget) {
        actions.appendChild(actionButton("Open source", () => window.open(sourceTarget, "_blank")));
      }
    }

    els.videoGrid.appendChild(fragment);
  });
  els.loadMoreBtn.hidden = state.sourceVisibleCount >= state.sourceVideos.length;
  els.showAllBtn.hidden = state.sourceVisibleCount >= state.sourceVideos.length;
  renderSourceMeta();
}

function getFilteredJobs() {
  if (state.queueFilter === "completed") {
    return state.jobs.filter((job) => job.status === "COMPLETED");
  }
  if (state.queueFilter === "all") {
    return state.jobs;
  }
  return state.jobs.filter((job) => job.status !== "COMPLETED");
}

function renderQueueFilters() {
  const counts = {
    attention: state.jobs.filter((job) => job.status !== "COMPLETED").length,
    completed: state.jobs.filter((job) => job.status === "COMPLETED").length,
    all: state.jobs.length,
  };
  const labels = {
    attention: "Needs attention",
    completed: "Completed",
    all: "All",
  };
  els.queueFilterList.innerHTML = "";
  ["attention", "completed", "all"].forEach((key) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = state.queueFilter === key ? "active" : "";
    button.textContent = `${labels[key]} (${counts[key]})`;
    button.addEventListener("click", () => {
      state.queueFilter = key;
      state.queueVisibleCount = 5;
      saveLocalState();
      renderQueueFilters();
      renderJobs();
    });
    els.queueFilterList.appendChild(button);
  });
}

async function loadArtifacts(jobId) {
  try {
    const payload = await request(`/api/jobs/${jobId}/artifacts`);
    state.artifactMap[jobId] = payload.artifacts || [];
    renderJobs();
  } catch {}
}

function renderJobs() {
  const filteredJobs = getFilteredJobs();
  const jobs = filteredJobs.slice(0, state.queueVisibleCount);
  els.queueSummary.textContent = `${jobs.length} visible of ${filteredJobs.length} in this view`;
  els.queueLoadMoreBtn.hidden = filteredJobs.length <= state.queueVisibleCount;
  if (!filteredJobs.length) {
    els.jobsList.className = "job-list empty-state";
    els.jobsList.innerHTML = "<p>No jobs in this view.</p>";
    return;
  }
  els.jobsList.className = "job-list";
  els.jobsList.innerHTML = "";
  jobs.forEach((job) => {
    const expanded = Boolean(state.expandedJobIds[job.id]);
    const statusClass =
      job.status === "COMPLETED" ? "completed" : job.status === "FAILED" ? "failed" : job.status === "PROCESSING" ? "processing" : "";
    const card = document.createElement("article");
    card.className = `job-card ${job.status === "COMPLETED" ? "completed" : job.status === "FAILED" ? "failed" : ""}`;
    const artifacts = state.artifactMap[job.id] || [];
    const actionSpecs = [
      { key: "details", label: expanded ? "Hide details" : "Details", className: "action-btn" },
    ];
    const isAdDraft = job.projectMode === "ad" && job.phase === "Draft ready to edit";
    const isVariant = Boolean(job.parentJobId);
    const isFixableBrollFailure = job.status === "FAILED" &&
      job.projectMode === "growth" && !isVariant &&
      /B-roll extraction QA|background(?:_|[ -])leak(?:age|s)?|character(?:_|[ -])leak(?:s)?|subtitle(?:_|[ -])leak(?:s|age)?|missing(?:_|[ -])material|overtrimmed|undertrimmed|wrong(?:_|[ -])region/i.test(job.errorMessage || "");
    if (job.status === "COMPLETED") {
      if (job.projectMode === "ad") {
        actionSpecs.push({ key: "edit", label: "Edit", className: "action-btn" });
      }
      actionSpecs.push({ key: "review", label: isAdDraft ? "Open draft" : "Review", className: "action-btn" });
      if (!isAdDraft) {
        actionSpecs.push({ key: "download", label: "Download", className: "action-btn" });
      }
      if (job.projectMode === "growth" && !isVariant) {
        actionSpecs.push({ key: "fix", label: "Fix segments", className: "action-btn" });
        actionSpecs.push({ key: "batch", label: "Create variants", className: "action-btn primary" });
      }
    }
    if (job.status === "FAILED") {
      actionSpecs.push({ key: "retry", label: "Retry", className: "primary" });
      if (isFixableBrollFailure) {
        actionSpecs.push({ key: "fix", label: "Mark B-roll regions", className: "action-btn" });
      }
    }
    if (job.status === "PROCESSING") {
      actionSpecs.push({ key: "stop", label: "Stop", className: "danger" });
    } else {
      actionSpecs.push({ key: "remove", label: "Remove", className: "action-btn" });
    }
    card.innerHTML = `
      <div class="job-summary">
        <div class="job-row">
          <strong class="job-title">${escapeHtml(job.title)}</strong>
          <span class="status-pill ${statusClass}">${escapeHtml(job.status)}</span>
        </div>
        <p class="subtle">${escapeHtml(job.phase)}</p>
        <div class="job-meta-line">
          <span class="job-stat">${escapeHtml(String(job.progress ?? 0))}%</span>
          ${jobElapsedLabel(job) ? `<span class="job-stat">${escapeHtml(jobElapsedLabel(job))}</span>` : ""}
          <span class="job-stat">${escapeHtml(job.createdAt || "")}</span>
          ${job.sourceLabel ? `<span class="job-stat">${escapeHtml(job.sourceLabel)}</span>` : ""}
        </div>
      </div>
      <div class="job-actions visible-actions">
        ${actionSpecs
          .map(
            (action) => `<button
              type="button"
              class="${escapeHtml(action.className)}"
              data-job-action="${escapeHtml(action.key)}"
              data-job-id="${escapeHtml(job.id)}"
            >${escapeHtml(action.label)}</button>`
          )
          .join("")}
      </div>
      <div class="job-details ${expanded ? "" : "hidden"}">
        <p class="job-path"><span>Output</span><code>${escapeHtml(job.outputLabel || "")}</code></p>
        ${job.parentJobId ? `<p class="job-path"><span>Source</span><code>Variant #${job.variantIndex ?? ""} · Parent job: ${escapeHtml(job.parentJobId)}</code></p>` : ""}
        ${job.originalPath ? `<p class="job-path"><span>Original</span><code>${escapeHtml(job.originalPath)}</code></p>` : ""}
        ${job.workDir ? `<p class="job-path"><span>Work dir</span><code>${escapeHtml(job.workDir)}</code></p>` : ""}
        ${job.finalPath ? `<p class="job-path"><span>Final</span><code>${escapeHtml(job.finalPath)}</code></p>` : ""}
        ${job.errorMessage ? `<p class="job-path"><span>Error</span><code>${escapeHtml(job.errorMessage)}</code></p>` : ""}
        ${artifacts.length ? `<div class="artifact-list">${artifacts.map((artifact) => `<a class="artifact-link" href="${artifact.downloadUrl}" target="_blank" rel="noreferrer"><strong>${escapeHtml(artifact.name)}</strong><span>${escapeHtml(artifact.relativePath)}</span></a>`).join("")}</div>` : ""}
      </div>
    `;

    card.querySelectorAll("[data-job-action]").forEach((button) => {
      button.addEventListener("click", () => {
        const action = button.getAttribute("data-job-action");
        if (action === "details") {
          state.expandedJobIds[job.id] = !state.expandedJobIds[job.id];
          renderJobs();
          return;
        }
        if (action === "review") {
          window.open(job.previewUrl, "_blank");
          return;
        }
        if (action === "edit") {
          window.location.href = `/editor?job=${encodeURIComponent(job.id)}`;
          return;
        }
        if (action === "download") {
          window.open(`/api/jobs/${job.id}/download?download=1`, "_blank");
          return;
        }
        if (action === "retry") {
          void retryJob(job.id);
          return;
        }
        if (action === "stop") {
          void stopJob(job.id);
          return;
        }
        if (action === "remove") {
          void removeJob(job.id);
        }
        if (action === "batch") {
          void openBatchVariantsDialog(job.id);
        }
        if (action === "fix") {
          window.location.href = `/fix?job=${encodeURIComponent(job.id)}`;
        }
      });
    });
    els.jobsList.appendChild(card);
  });
}

function renderWorkspaceNotes() {
  const selected = state.sourceVideos.filter((item) => item.selected).length;
  const notes = [
    {
      title: "Output mode",
      detail: state.projectMode === "ad" ? "Soft Ad" : "Growth",
    },
    {
      title: "Selection",
      detail: `${selected} of ${state.sourceVideos.length || 0} videos selected`,
    },
    {
      title: "Delivery",
      detail: `${state.subtitleTemplateId} · ${state.subtitlePosition}`,
    },
    {
      title: "Cast",
      detail: state.selectedCharacterIds.join(" + "),
    },
  ];
  if (state.projectMode === "ad") {
    notes.push({
      title: "Ad brief",
      detail: [state.productName, state.targetAudience, state.ctaText].filter(Boolean).join(" · ") || "No ad brief yet",
    });
    if (state.productUrl) {
      notes.push({
        title: "Product URL",
        detail: state.productUrl,
      });
    }
  }
  els.packsList.innerHTML = notes
    .map(
      (note) => `
        <article class="note-card">
          <strong>${escapeHtml(note.title)}</strong>
          <p class="subtle">${escapeHtml(note.detail)}</p>
        </article>
      `
    )
    .join("");
  renderEditorPanel();
}

async function retryJob(jobId) {
  await request(`/api/jobs/${jobId}/retry`, { method: "POST" });
  await loadBootstrap();
}

async function removeJob(jobId) {
  await request(`/api/jobs/${jobId}`, { method: "DELETE" });
  delete state.artifactMap[jobId];
  await loadBootstrap();
}

async function stopJob(jobId) {
  await request(`/api/jobs/${jobId}/stop`, { method: "POST" });
  await loadBootstrap();
}

async function openBatchVariantsDialog(jobId) {
  // Build template options from bootstrap data
  const templates = state.subtitleTemplates || [
    { id: "signal-yellow", name: "Signal Yellow" },
    { id: "studio-white", name: "Studio White" },
    { id: "arc-blue", name: "Arc Blue" },
    { id: "karaoke-yellow", name: "Karaoke Yellow ✨" },
    { id: "karaoke-white", name: "Karaoke White ✨" },
    { id: "karaoke-green", name: "Karaoke Green ✨" },
  ];

  // Find parent job's current settings as defaults
  const parentJob = state.jobs.find((j) => j.id === jobId);
  const defaultTemplate = parentJob?.subtitleTemplateId || "signal-yellow";
  const defaultPosition = parentJob?.subtitlePosition || "safe";

  // Simple modal dialog
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:9999;display:flex;align-items:center;justify-content:center;";
  overlay.innerHTML = `
    <div style="background:#1a1a1a;border:1px solid #333;border-radius:12px;padding:28px;width:320px;color:#fff;font-family:inherit;">
      <h3 style="margin:0 0 20px;font-size:16px;">Create background variants</h3>
      <label style="display:block;margin-bottom:12px;font-size:13px;color:#aaa;">
        Number of variants
        <input id="bv-count" type="number" min="1" max="100" value="3"
          style="display:block;width:100%;margin-top:6px;padding:8px 10px;background:#2a2a2a;border:1px solid #444;border-radius:6px;color:#fff;font-size:14px;box-sizing:border-box;">
      </label>
      <label style="display:block;margin-bottom:12px;font-size:13px;color:#aaa;">
        Subtitle style
        <select id="bv-template" style="display:block;width:100%;margin-top:6px;padding:8px 10px;background:#2a2a2a;border:1px solid #444;border-radius:6px;color:#fff;font-size:14px;box-sizing:border-box;">
          ${templates.map((t) => `<option value="${t.id}"${t.id === defaultTemplate ? " selected" : ""}>${t.name}</option>`).join("")}
        </select>
      </label>
      <label style="display:block;margin-bottom:24px;font-size:13px;color:#aaa;">
        Subtitle placement
        <select id="bv-position" style="display:block;width:100%;margin-top:6px;padding:8px 10px;background:#2a2a2a;border:1px solid #444;border-radius:6px;color:#fff;font-size:14px;box-sizing:border-box;">
          <option value="safe"${defaultPosition === "safe" ? " selected" : ""}>Safe lower-middle subtitles</option>
          <option value="bottom"${defaultPosition === "bottom" ? " selected" : ""}>Bottom subtitles</option>
          <option value="center"${defaultPosition === "center" ? " selected" : ""}>Center subtitles</option>
          <option value="none"${defaultPosition === "none" ? " selected" : ""}>No subtitles</option>
        </select>
      </label>
      <div style="display:flex;gap:10px;justify-content:flex-end;">
        <button id="bv-cancel" type="button" style="padding:8px 18px;background:#2a2a2a;border:1px solid #444;border-radius:6px;color:#aaa;cursor:pointer;font-size:13px;">Cancel</button>
        <button id="bv-confirm" type="button" style="padding:8px 18px;background:#0066ff;border:none;border-radius:6px;color:#fff;cursor:pointer;font-size:13px;font-weight:600;">Create</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  await new Promise((resolve) => {
    overlay.querySelector("#bv-cancel").addEventListener("click", () => {
      overlay.remove();
      resolve(null);
    });
    overlay.querySelector("#bv-confirm").addEventListener("click", async () => {
      const count = parseInt(overlay.querySelector("#bv-count").value, 10);
      const subtitleTemplateId = overlay.querySelector("#bv-template").value;
      const subtitlePosition = overlay.querySelector("#bv-position").value;
      overlay.remove();
      if (!count || count < 1 || count > 100) {
        alert("Enter a number from 1 to 100.");
        resolve(null);
        return;
      }
      const result = await request(`/api/jobs/${jobId}/batch-variants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count, subtitleTemplateId, subtitlePosition }),
      });
      if (result && result.ok) {
        state.queueFilter = "all";
        await loadBootstrap();
      }
      resolve(null);
    });
  });
}

async function loadBootstrap() {
  const payload = await request("/api/bootstrap");
  state.user = payload.user || null;
  state.jobs = payload.jobs || [];
  state.characters = payload.characters || [];
  state.subtitleTemplates = payload.subtitleTemplates || [];
  state.subtitlePositions = payload.subtitlePositions || [];
  state.projectModes = payload.projectModes || [];
  state.videoStyles = payload.videoStyles || [];
  state.scriptInputOptions = payload.scriptInputOptions || [];
  if (state.activeEditorJobId && !state.jobs.some((job) => job.id === state.activeEditorJobId)) {
    state.activeEditorJobId = null;
    state.editorState = null;
    state.editorDirty = false;
  }

  if (state.projectModes.length && !state.projectModes.some((item) => item.id === state.projectMode)) {
    state.projectMode = state.projectModes[0].id;
  }
  if (state.videoStyles.length && !state.videoStyles.some((item) => item.id === state.videoStyleId)) {
    state.videoStyleId = state.videoStyles[0].id;
  }
  if (state.scriptInputOptions.length && !state.scriptInputOptions.some((item) => item.id === state.scriptInputMode)) {
    state.scriptInputMode = state.scriptInputOptions[0].id;
  }

  renderWorkspaceStatus();
  renderPanels();
  renderProjectModes();
  renderVideoStyles();
  renderScriptInputOptions();
  renderQueueFilters();
  renderCharacters();
  renderSubtitleTemplates();
  renderSubtitlePositions();
  renderSourceVideos();
  renderJobs();
  renderWorkspaceNotes();
  if (state.activeEditorJobId) {
    try {
      const editorPayload = await request(`/api/jobs/${state.activeEditorJobId}/editor-state`);
      const activeJob = state.jobs.find((job) => job.id === state.activeEditorJobId) || null;
      state.editorState = normalizeEditorState(editorPayload.editorState, activeJob);
      state.editorDirty = false;
      renderWorkspaceNotes();
    } catch {}
  }
  await Promise.all(state.jobs.map((job) => loadArtifacts(job.id)));
}

async function loadSource(value) {
  const payload = await request("/api/intake", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  state.inputType = payload.inputType;
  state.sourceInput = payload.inputValue || value;
  state.sourceVideos = payload.sourceVideos || [];
  state.sourceVisibleCount = 12;
  state.panelState.selection = true;
  saveLocalState();
  renderPanels();
  renderSourceVideos();
  renderWorkspaceNotes();
}

async function uploadSource(file) {
  const formData = new FormData();
  formData.append("file", file);
  const payload = await request("/api/intake/upload", {
    method: "POST",
    body: formData,
  });
  state.inputType = payload.inputType;
  state.sourceInput = payload.inputValue || "";
  state.sourceVideos = payload.sourceVideos || [];
  state.sourceVisibleCount = 12;
  state.panelState.selection = true;
  saveLocalState();
  renderPanels();
  renderSourceVideos();
  renderWorkspaceNotes();
}

async function generateJobs() {
  const payload = {
    sourceVideos: state.sourceVideos,
    selectedCharacterIds: state.selectedCharacterIds,
    subtitleTemplateId: state.subtitleTemplateId,
    subtitlePosition: state.subtitlePosition,
    projectMode: state.projectMode,
    videoStyleId: state.videoStyleId,
    scriptInputMode: state.scriptInputMode,
    productName: state.productName,
    productSummary: state.productSummary,
    productUrl: state.productUrl,
    targetAudience: state.targetAudience,
    ctaText: state.ctaText,
  };
  await request("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  resetSourceState();
  await loadBootstrap();
}

function bindEvents() {
  document.querySelectorAll("[data-toggle-panel]").forEach((button) => {
    button.addEventListener("click", () => {
      const panel = button.closest(".collapsible-panel");
      if (!panel) return;
      const key = panel.dataset.panelKey;
      state.panelState[key] = !isPanelExpanded(key);
      saveLocalState();
      renderPanels();
    });
  });

  els.intakeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = els.sourceInput.value.trim();
    if (!value) return;
    await loadSource(value);
  });

  els.uploadInput.addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    await uploadSource(file);
    event.target.value = "";
  });

  els.generateBtn.addEventListener("click", async () => {
    await generateJobs();
  });

  els.refreshBtn.addEventListener("click", async () => {
    await loadBootstrap();
  });

  els.selectAllBtn.addEventListener("click", () => {
    state.sourceVideos.forEach((item) => {
      item.selected = true;
    });
    renderSourceVideos();
    renderWorkspaceNotes();
  });

  els.clearAllBtn.addEventListener("click", () => {
    state.sourceVideos.forEach((item) => {
      item.selected = false;
    });
    renderSourceVideos();
    renderWorkspaceNotes();
  });

  els.loadMoreBtn.addEventListener("click", () => {
    state.sourceVisibleCount = Math.min(state.sourceVideos.length, state.sourceVisibleCount + 12);
    renderSourceVideos();
  });

  els.showAllBtn.addEventListener("click", () => {
    state.sourceVisibleCount = state.sourceVideos.length;
    renderSourceVideos();
  });

  els.resetWorkspaceBtn.addEventListener("click", () => {
    resetSourceState();
  });

  els.editorAddSceneBtn.addEventListener("click", () => {
    addEditorScene();
  });

  els.editorSeedBtn.addEventListener("click", async () => {
    await seedEditorState();
  });

  els.editorSaveBtn.addEventListener("click", async () => {
    await saveEditorState();
  });

  els.editorRenderBtn.addEventListener("click", async () => {
    await renderEditorJob();
  });

  els.captureProductUrlBtn.addEventListener("click", async () => {
    await importProductUrlAsset("capture");
  });

  els.clipProductUrlBtn.addEventListener("click", async () => {
    await importProductUrlAsset("clip");
  });

  [
    ["productNameInput", "productName"],
    ["productUrlInput", "productUrl"],
    ["targetAudienceInput", "targetAudience"],
    ["ctaTextInput", "ctaText"],
    ["productSummaryInput", "productSummary"],
  ].forEach(([elementKey, stateKey]) => {
    els[elementKey].addEventListener("input", (event) => {
      state[stateKey] = event.target.value;
      saveLocalState();
      renderWorkspaceNotes();
    });
  });

  els.queueLoadMoreBtn.addEventListener("click", () => {
    state.queueVisibleCount += 5;
    saveLocalState();
    renderJobs();
  });
}

restoreLocalState();
bindEvents();
renderPanels();
setInterval(() => {
  if (!state.jobs.length) return;
  renderJobs();
}, 1000);
loadBootstrap().catch((error) => {
  renderPanels();
  els.jobsList.className = "job-list empty-state";
  els.jobsList.innerHTML = `<p>${escapeHtml(error.message)}</p>`;
});
