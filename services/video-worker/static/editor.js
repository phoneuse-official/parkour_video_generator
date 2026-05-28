const params = new URLSearchParams(window.location.search);
const jobId = params.get("job");

const state = {
  job: null,
  editorState: null,
  mediaLibrary: [],
  dirty: false,
  audioPreview: {},
  videoPreview: {},
  activeSceneIndex: 0,
};

const els = {
  pageTitle: document.getElementById("pageTitle"),
  pageMeta: document.getElementById("pageMeta"),
  jobStatus: document.getElementById("jobStatus"),
  jobFacts: document.getElementById("jobFacts"),
  openOutputLink: document.getElementById("openOutputLink"),
  productUrlLabel: document.getElementById("productUrlLabel"),
  sceneAssetRail: document.getElementById("sceneAssetRail"),
  assetsList: document.getElementById("assetsList"),
  bridgeCard: document.getElementById("bridgeCard"),
  scenesList: document.getElementById("scenesList"),
  editorStatus: document.getElementById("editorStatus"),
  refreshJobBtn: document.getElementById("refreshJobBtn"),
  saveDraftBtn: document.getElementById("saveDraftBtn"),
  renderDraftBtn: document.getElementById("renderDraftBtn"),
  saveDraftBtnBottom: document.getElementById("saveDraftBtnBottom"),
  renderDraftBtnBottom: document.getElementById("renderDraftBtnBottom"),
  seedDraftBtn: document.getElementById("seedDraftBtn"),
  captureUrlBtn: document.getElementById("captureUrlBtn"),
  clipUrlBtn: document.getElementById("clipUrlBtn"),
  previewTailBtn: document.getElementById("previewTailBtn"),
  addSceneBtn: document.getElementById("addSceneBtn"),
  addSceneBtnBottom: document.getElementById("addSceneBtnBottom"),
  uploadLibraryBtn: document.getElementById("uploadLibraryBtn"),
  mediaLibraryUploadInput: document.getElementById("mediaLibraryUploadInput"),
  sceneFocusLabel: document.getElementById("sceneFocusLabel"),
  sceneFocusMeta: document.getElementById("sceneFocusMeta"),
  prevSceneBtn: document.getElementById("prevSceneBtn"),
  nextSceneBtn: document.getElementById("nextSceneBtn"),
};

const TTS_SPEED_OPTIONS = [1.0, 1.2, 1.5, 1.7];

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

function createEmptyEditorState() {
  return {
    plan: { scenes: [] },
    bridge: null,
    sceneMedia: [],
    assets: [],
    ttsSettings: { speedMultiplier: 1.0 },
  };
}

function normalizeEditorState(raw) {
  const next = createEmptyEditorState();
  if (raw && typeof raw === "object") {
    next.plan = raw.plan && typeof raw.plan === "object" ? raw.plan : next.plan;
    next.bridge = raw.bridge && typeof raw.bridge === "object" ? raw.bridge : raw.bridge === null ? null : next.bridge;
    next.sceneMedia = Array.isArray(raw.sceneMedia) ? raw.sceneMedia : [];
    next.assets = Array.isArray(raw.assets) ? raw.assets : [];
    next.ttsSettings = raw.ttsSettings && typeof raw.ttsSettings === "object" ? raw.ttsSettings : { speedMultiplier: 1.0 };
  }
  if (!Array.isArray(next.plan.scenes)) next.plan.scenes = [];
  next.plan.scenes = next.plan.scenes.map((scene) => ({
    ttsSpeed: 1.0,
    ...scene,
    ttsSpeed: Number(scene?.ttsSpeed || 1.0),
  }));
  next.assets = next.assets.filter((asset) => {
    const url = String(asset?.url || "").trim();
    const preview = String(asset?.previewImageUrl || "").trim();
    return url.length > 0 && !url.endsWith("/api/reference/clips/") && (preview.length === 0 || !preview.endsWith("/api/reference/clips/"));
  });
  return next;
}

function mergeAssets(primary = [], secondary = []) {
  const merged = [];
  const seen = new Set();
  [...primary, ...secondary].forEach((asset) => {
    if (!asset || typeof asset !== "object") return;
    const id = String(asset.id || "").trim();
    const url = String(asset.url || "").trim();
    if (!id || !url) return;
    if (seen.has(id)) return;
    seen.add(id);
    merged.push(asset);
  });
  return merged;
}

function mediaPreviewMarkup(asset, className = "asset-thumb", variant = "thumb") {
  const preview = String(asset?.previewImageUrl || "").trim();
  const url = String(asset?.url || "").trim();
  const mediaType = String(asset?.type || asset?.mediaType || "").toLowerCase();
  const candidate = url || preview;
  if (!candidate) return `<div class="${className} asset-thumb-empty">No preview</div>`;
  const isVideo = mediaType.includes("video") || candidate.match(/\.(mp4|webm|mov)(\?|$)/i);
  if (isVideo && variant === "selected") {
    return `<video class="${className}" src="${escapeHtml(url || candidate)}" poster="${escapeHtml(preview || "")}" muted loop playsinline controls preload="metadata"></video>`;
  }
  if (preview) {
    return `<img class="${className}" src="${escapeHtml(preview)}" alt="${escapeHtml(assetDisplayLabel(asset, 0))}" />`;
  }
  if (isVideo) {
    return `<video class="${className}" src="${escapeHtml(url || candidate)}" muted loop playsinline preload="metadata"></video>`;
  }
  return `<img class="${className}" src="${escapeHtml(preview || url)}" alt="${escapeHtml(assetDisplayLabel(asset, 0))}" />`;
}

function assetShortLabel(asset, index) {
  const raw = assetDisplayLabel(asset, index);
  if (raw.length <= 26) return raw;
  return `${raw.slice(0, 23)}...`;
}

function recommendedAssetsForScene(scene, sceneIndex) {
  const assets = state.editorState?.assets || [];
  const currentMedia = sceneMediaOverride(sceneIndex);
  const selectedAssetId = String(currentMedia?.assetId || "");
  const purpose = String(scene?.purpose || "").toLowerCase();
  const isTailScene = sceneIndex >= Math.max(0, getScenes().length - 3);
  const scored = assets.map((asset, assetIndex) => {
    let score = 0;
    const suggested = Number(asset?.suggestedSceneIndex);
    const strategy = String(asset?.directorStrategy || "").toLowerCase();
    const type = String(asset?.type || asset?.mediaType || "").toLowerCase();
    if (selectedAssetId && String(asset.id || "") === selectedAssetId) score += 1000;
    if (Number.isFinite(suggested)) {
      const delta = Math.abs(suggested - sceneIndex);
      if (delta === 0) score += 300;
      else if (delta === 1) score += 180;
      else if (delta === 2) score += 80;
    }
    if (type.includes("page-capture") || type.includes("page-clip")) score += isTailScene ? 260 : 40;
    if (strategy.includes("soft-ad-product-visual")) score += isTailScene ? 240 : 20;
    if (strategy.includes("reference")) score += !isTailScene ? 120 : 20;
    if (purpose.includes("cta") || purpose.includes("bridge") || purpose.includes("ad")) {
      if (type.includes("page-capture") || type.includes("page-clip") || strategy.includes("soft-ad-product-visual")) score += 120;
    }
    return { asset, assetIndex, score };
  });
  return scored
    .filter((item) => item.score > 0 || item.assetIndex < 4)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((item) => item.asset);
}

function sceneMediaOverride(sceneIndex) {
  return (state.editorState?.sceneMedia || []).find((item) => Number(item.sceneIndex) === Number(sceneIndex)) || null;
}

function assetById(assetId) {
  return (state.editorState?.assets || []).find((item) => String(item.id || "") === String(assetId || "")) || null;
}

function speedLabel(value) {
  return Number(value).toFixed(1).replace(".0", "") + "x";
}

function sceneAudioMode(scene) {
  const value = String(scene?.audioMode || "").trim().toLowerCase();
  if (value) return value;
  return Array.isArray(scene?.sourceSegments) && scene.sourceSegments.length ? "original" : "cloned_tts";
}

function audioModeLabel(value) {
  return {
    original: "Original",
    cloned_tts: "Cloned TTS",
    plain_tts: "Plain TTS",
  }[String(value || "").toLowerCase()] || "Audio";
}

function sceneTtsSpeed(scene) {
  const parsed = Number(scene?.ttsSpeed || 1.0);
  return TTS_SPEED_OPTIONS.includes(parsed) ? parsed : 1.0;
}

function assetDisplayLabel(asset, index) {
  const filename = String(asset?.filename || "").trim();
  if (filename) return filename;
  const raw = String(asset?.label || asset?.id || `Asset ${index + 1}`).trim();
  return raw.replaceAll("_", " ");
}

function getScenes() {
  return state.editorState?.plan?.scenes || [];
}

function clampActiveScene() {
  const scenes = getScenes();
  if (!scenes.length) {
    state.activeSceneIndex = 0;
    return;
  }
  state.activeSceneIndex = Math.max(0, Math.min(state.activeSceneIndex, scenes.length - 1));
}

function setActiveScene(index) {
  state.activeSceneIndex = Number(index || 0);
  clampActiveScene();
  renderScenes();
}

function markDirty(message = "Draft changed. Save when ready.") {
  state.dirty = true;
  els.editorStatus.textContent = message;
}

function updateScene(index, patch) {
  const scenes = [...getScenes()];
  const current = scenes[index] || { speaker: "Stewie", line: "", visual: "", purpose: "manual insert" };
  scenes[index] = { ...current, ...patch, manualEdit: true, draftSource: "editor" };
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  markDirty();
  renderScenes();
}

function removeScene(index) {
  const scenes = [...getScenes()];
  scenes.splice(index, 1);
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  state.editorState.sceneMedia = (state.editorState.sceneMedia || [])
    .filter((item) => Number(item.sceneIndex) !== index)
    .map((item) => ({
      ...item,
      sceneIndex: Number(item.sceneIndex) > index ? Number(item.sceneIndex) - 1 : Number(item.sceneIndex),
    }));
  markDirty("Scene removed. Save when ready.");
  renderScenes();
}

function addScene() {
  const scenes = [...getScenes()];
  scenes.push({
    speaker: "Stewie",
    line: "",
    visual: "",
    purpose: "manual insert",
    ttsSpeed: 1.0,
    manualEdit: true,
    draftSource: "editor",
  });
  state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
  state.activeSceneIndex = scenes.length - 1;
  markDirty(`Added Scene ${scenes.length}.`);
  renderScenes();
}

function setSceneMedia(sceneIndex, assetId, placement = "center-card") {
  const next = (state.editorState.sceneMedia || []).filter((item) => Number(item.sceneIndex) !== sceneIndex);
  if (assetId) next.push({ sceneIndex, assetId, placement });
  state.editorState.sceneMedia = next.sort((a, b) => Number(a.sceneIndex) - Number(b.sceneIndex));
  markDirty();
  renderScenes();
}

function renderJobFacts() {
  if (!state.job) return;
  els.pageTitle.textContent = state.job.title || "Soft Ad Draft";
  els.pageMeta.textContent = `${state.job.projectMode} · ${state.job.status} · ${state.job.phase}`;
  els.jobStatus.textContent = `${state.job.status} · ${state.job.phase}`;
  els.productUrlLabel.textContent = state.job.productUrl || "No product URL on this job.";
  els.jobFacts.innerHTML = `
    <div class="editor-fact"><strong>Mode</strong><span>${escapeHtml(state.job.projectMode === "ad" ? "Soft ad" : state.job.projectMode || "")}</span></div>
    <div class="editor-fact"><strong>Subtitles</strong><span>${escapeHtml(`${state.job.subtitleTemplateId || ""} · ${state.job.subtitlePosition || ""}`)}</span></div>
    <div class="editor-fact"><strong>Source</strong><span>${escapeHtml(state.job.title || state.job.sourceLabel || "")}</span></div>
    <div class="editor-fact"><strong>Current output</strong><span>${escapeHtml(state.job.outputLabel || "")}</span></div>
  `;
  if (state.job.finalPath) {
    els.openOutputLink.classList.remove("hidden");
    els.openOutputLink.href = `/api/jobs/${encodeURIComponent(state.job.id)}/download?download=1`;
    els.openOutputLink.textContent = state.job.phase === "Draft ready to edit" ? "Open draft video" : "Open output";
  } else {
    els.openOutputLink.classList.add("hidden");
  }
}

function renderBridge() {
  const bridge = state.editorState?.bridge;
  if (!bridge || bridge.enabled === false) {
    els.bridgeCard.classList.add("hidden");
    els.bridgeCard.innerHTML = "";
    return;
  }
  els.bridgeCard.classList.remove("hidden");
  const notes = Array.isArray(bridge.editNotes) ? bridge.editNotes : [];
  els.bridgeCard.innerHTML = `
    <article class="note-card editor-form-card">
      ${notes.length ? `<div class="bridge-guidance"><strong>Editor guidance</strong><ul class="subtle">${notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul></div>` : ""}
      <label class="scene-select-wrap">
        <span class="subtle">Bridge copy</span>
        <textarea id="bridgeText" class="scene-textarea" rows="3">${escapeHtml(bridge.text || "")}</textarea>
      </label>
      <label class="scene-select-wrap">
        <span class="subtle">CTA</span>
        <textarea id="bridgeCta" class="scene-textarea" rows="2">${escapeHtml(bridge.cta || "")}</textarea>
      </label>
    </article>
  `;
  document.getElementById("bridgeText")?.addEventListener("change", (event) => {
    state.editorState.bridge = { ...(state.editorState.bridge || {}), enabled: true, text: event.target.value, draftSource: "editor" };
    markDirty();
  });
  document.getElementById("bridgeCta")?.addEventListener("change", (event) => {
    state.editorState.bridge = { ...(state.editorState.bridge || {}), enabled: true, cta: event.target.value, draftSource: "editor" };
    markDirty();
  });
}

function renderSceneFocus() {
  const scenes = getScenes();
  clampActiveScene();
  if (!scenes.length) {
    els.sceneFocusLabel.textContent = "Editing scenes";
    els.sceneFocusMeta.textContent = "Open a scene to edit script, media, and voice.";
    els.prevSceneBtn.disabled = true;
    els.nextSceneBtn.disabled = true;
    return;
  }
  const activeScene = scenes[state.activeSceneIndex] || {};
  els.sceneFocusLabel.textContent = `Scene ${state.activeSceneIndex + 1} of ${scenes.length}`;
  els.sceneFocusMeta.textContent = String(activeScene.line || "Edit this scene's line, media, and audio speed.").slice(0, 120);
  els.prevSceneBtn.disabled = state.activeSceneIndex <= 0;
  els.nextSceneBtn.disabled = state.activeSceneIndex >= scenes.length - 1;
}

function renderAssets() {
  const assets = state.editorState?.assets || [];
  if (!assets.length) {
    els.assetsList.className = "editor-assets empty-state";
    els.assetsList.innerHTML = "<p>No usable assets yet. Upload reusable media or capture the product URL first.</p>";
    return;
  }
  els.assetsList.className = "editor-assets";
  els.assetsList.innerHTML = assets
    .map(
      (asset, index) => `
        <article class="note-card editor-asset-card">
          ${mediaPreviewMarkup(asset, "asset-library-preview", "library")}
          <strong>${escapeHtml(assetDisplayLabel(asset, index))}</strong>
          <p class="subtle">${escapeHtml(asset.type || asset.mediaType || "asset")}</p>
          <div class="artifact-list compact-links">
            ${asset.previewImageUrl ? `<a class="artifact-link" href="${escapeHtml(asset.previewImageUrl)}" target="_blank" rel="noreferrer"><strong>Preview</strong><span>Open preview</span></a>` : ""}
            ${asset.url ? `<a class="artifact-link" href="${escapeHtml(asset.url)}" target="_blank" rel="noreferrer"><strong>Source</strong><span>Open media</span></a>` : ""}
          </div>
        </article>
      `
    )
    .join("");
}

function renderSceneAssetRail() {
  const scenes = getScenes();
  const scene = scenes[state.activeSceneIndex];
  if (!scene) {
    els.sceneAssetRail.className = "editor-assets empty-state";
    els.sceneAssetRail.innerHTML = "<p>No scene selected yet.</p>";
    return;
  }
  const recommendedAssets = recommendedAssetsForScene(scene, state.activeSceneIndex);
  if (!recommendedAssets.length) {
    els.sceneAssetRail.className = "editor-assets empty-state";
    els.sceneAssetRail.innerHTML = "<p>No recommended media for this scene yet.</p>";
    return;
  }
  const currentMedia = sceneMediaOverride(state.activeSceneIndex);
  els.sceneAssetRail.className = "editor-assets editor-assets-rail";
  els.sceneAssetRail.innerHTML = recommendedAssets
    .map((asset, index) => {
      const active = currentMedia?.assetId === asset.id;
      return `
        <button type="button" class="${active ? "asset-choice active" : "asset-choice"}" data-rail-asset-pick="${escapeHtml(asset.id)}">
          ${mediaPreviewMarkup(asset, "asset-choice-thumb", "thumb")}
          <span>${escapeHtml(assetShortLabel(asset, index))}</span>
        </button>
      `;
    })
    .join("");
  els.sceneAssetRail.querySelectorAll("[data-rail-asset-pick]").forEach((button) => {
    button.addEventListener("click", () => {
      const assetId = button.getAttribute("data-rail-asset-pick") || "";
      const placement = els.scenesList.querySelector(`[data-placement="${state.activeSceneIndex}"]`)?.value || "center-card";
      setSceneMedia(state.activeSceneIndex, assetId, placement);
    });
  });
}

function renderScenes() {
  const scenes = getScenes();
  const assets = state.editorState?.assets || [];
  clampActiveScene();
  renderSceneFocus();
  if (!scenes.length) {
    els.scenesList.className = "editor-scenes empty-state";
    els.scenesList.innerHTML = "<p>No scenes yet.</p>";
    renderSceneAssetRail();
    return;
  }
  els.scenesList.className = "editor-scenes";
  els.scenesList.innerHTML = scenes
    .map((scene, index) => {
      const isActive = index === state.activeSceneIndex;
      const currentMedia = sceneMediaOverride(index);
      const selectedAsset = currentMedia ? assetById(currentMedia.assetId) : null;
      const currentAudio = state.audioPreview[index] || {};
      const currentVideo = state.videoPreview[index] || {};
      const hasOriginal = Number(scene.duration || 0) > 0;
      const activeAudioMode = sceneAudioMode(scene);
      const recommendedAssets = recommendedAssetsForScene(scene, index);
      const activeSpeed = sceneTtsSpeed(scene);
      const summaryLine = String(scene.line || "").trim();
      return `
        <article class="note-card scene-card ${isActive ? "active" : "collapsed"}">
          <div class="scene-head">
            <div class="scene-head-main">
              <button type="button" class="scene-open-btn" data-open-scene="${index}">
                <div class="scene-title-wrap">
                  <strong>Scene ${index + 1}</strong>
                  <span class="scene-purpose">${escapeHtml(scene.purpose || "custom")}</span>
                </div>
                <p class="scene-summary-line">${escapeHtml(summaryLine || "No script yet.")}</p>
              </button>
            </div>
            <div class="actions-inline">
              <button type="button" class="ghost tiny" data-open-scene="${index}">${isActive ? "Current" : "Open"}</button>
              <button type="button" class="ghost tiny" data-remove="${index}">Remove</button>
            </div>
          </div>
          <div class="scene-card-body">
          <div class="editor-scene-grid">
            <label class="scene-select-wrap">
              <span class="subtle">Speaker</span>
              <select data-speaker="${index}">
                <option value="Stewie" ${String(scene.speaker || "") === "Stewie" ? "selected" : ""}>Stewie</option>
                <option value="Peter" ${String(scene.speaker || "") === "Peter" ? "selected" : ""}>Peter</option>
              </select>
            </label>
            <label class="scene-select-wrap">
              <span class="subtle">Placement</span>
              <select data-placement="${index}">
                <option value="center-card" ${String(currentMedia?.placement || "") === "center-card" ? "selected" : ""}>Center card</option>
                <option value="feature-full" ${String(currentMedia?.placement || "") === "feature-full" ? "selected" : ""}>Feature full</option>
                <option value="top-card" ${String(currentMedia?.placement || "") === "top-card" ? "selected" : ""}>Top card</option>
              </select>
            </label>
            <label class="scene-select-wrap">
              <span class="subtle">Audio mode</span>
              <select data-audio-mode="${index}">
                <option value="original" ${activeAudioMode === "original" ? "selected" : ""}>Original</option>
                <option value="cloned_tts" ${activeAudioMode === "cloned_tts" ? "selected" : ""}>Cloned TTS</option>
                <option value="plain_tts" ${activeAudioMode === "plain_tts" ? "selected" : ""}>Plain TTS</option>
              </select>
            </label>
          </div>
          <div class="scene-audio-tools">
            <div class="actions-inline">
              <button type="button" class="ghost tiny" data-preview-current="${index}">Preview ${escapeHtml(audioModeLabel(activeAudioMode))}</button>
              ${hasOriginal && activeAudioMode !== "original" ? `<button type="button" class="ghost tiny" data-preview-original="${index}">Preview original</button>` : ""}
              <button type="button" class="ghost tiny" data-preview-video="${index}">Preview scene video</button>
            </div>
            <div class="scene-speed-row">
              <span class="subtle">TTS speed</span>
              <div class="scene-speed-options">
                ${TTS_SPEED_OPTIONS.map(
                  (value) => `
                    <button
                      type="button"
                      class="${Math.abs(activeSpeed - value) < 0.01 ? "speed-pill active" : "speed-pill"}"
                      data-scene-speed="${index}"
                      data-speed-value="${value}"
                    >${speedLabel(value)}</button>
                  `
                ).join("")}
              </div>
            </div>
            ${currentAudio.url ? `<audio class="scene-audio-player" controls src="${escapeHtml(currentAudio.url)}"></audio>` : `<p class="subtle tiny-copy">Preview the current audio mode before you render.</p>`}
            ${currentVideo.url ? `<p class="subtle tiny-copy"><a href="${escapeHtml(currentVideo.url)}" target="_blank" rel="noreferrer">Open latest scene video preview</a></p>` : ""}
          </div>
          <label class="scene-select-wrap">
            <span class="subtle">Script</span>
            <textarea data-line="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.line || "")}</textarea>
          </label>
          <label class="scene-select-wrap">
            <span class="subtle">Visual</span>
            <textarea data-visual="${index}" class="scene-textarea" rows="3">${escapeHtml(scene.visual || "")}</textarea>
          </label>
          <div class="scene-media-picker">
            <div class="scene-media-current">
              <div class="scene-media-current-head">
                <span class="subtle">Selected media</span>
                ${selectedAsset ? `<button type="button" class="ghost tiny" data-clear-current-media="${index}">Clear selection</button>` : ""}
              </div>
              <div class="scene-media-current-body">
                ${selectedAsset ? mediaPreviewMarkup(selectedAsset, "scene-selected-preview", "selected") : '<div class="scene-selected-empty">No media selected yet.</div>'}
                <div class="scene-media-current-copy">
                  <strong>${escapeHtml(selectedAsset ? assetDisplayLabel(selectedAsset, 0) : "Choose one below")}</strong>
                  <p class="subtle">${escapeHtml(selectedAsset ? String(selectedAsset.type || selectedAsset.mediaType || "asset") : "This scene has no media right now. Pick another option below.")}</p>
                  ${
                    selectedAsset
                      ? `<div class="scene-media-current-actions">
                           ${selectedAsset.previewImageUrl ? `<a class="ghost tiny" href="${escapeHtml(selectedAsset.previewImageUrl)}" target="_blank" rel="noreferrer">Preview</a>` : ""}
                           ${selectedAsset.url ? `<a class="ghost tiny" href="${escapeHtml(selectedAsset.url)}" target="_blank" rel="noreferrer">Open media</a>` : ""}
                         </div>`
                      : ""
                  }
                </div>
              </div>
            </div>
            <div class="scene-media-options">
              <button type="button" class="${currentMedia ? "asset-choice-clear" : "asset-choice-clear active"}" data-clear-media="${index}">No media</button>
              ${recommendedAssets
                .map(
                  (asset, assetIndex) => `
                    <button type="button" class="${currentMedia?.assetId === asset.id ? "asset-choice active" : "asset-choice"}" data-asset-pick="${index}" data-asset-id="${escapeHtml(asset.id)}">
                      ${mediaPreviewMarkup(asset, "asset-choice-thumb", "thumb")}
                      <span>${escapeHtml(assetShortLabel(asset, assetIndex))}</span>
                    </button>
                  `
                )
                .join("")}
            </div>
          </div>
          </div>
        </article>
      `;
    })
    .join("");

  scenes.forEach((_, index) => {
    els.scenesList.querySelector(`[data-speaker="${index}"]`)?.addEventListener("change", (event) => updateScene(index, { speaker: event.target.value }));
    els.scenesList.querySelector(`[data-line="${index}"]`)?.addEventListener("change", (event) => updateScene(index, { line: event.target.value }));
    els.scenesList.querySelector(`[data-visual="${index}"]`)?.addEventListener("change", (event) => updateScene(index, { visual: event.target.value }));
    els.scenesList.querySelector(`[data-audio-mode="${index}"]`)?.addEventListener("change", (event) => updateScene(index, { audioMode: event.target.value }));
    els.scenesList.querySelector(`[data-remove="${index}"]`)?.addEventListener("click", () => removeScene(index));
    els.scenesList.querySelector(`[data-placement="${index}"]`)?.addEventListener("change", (event) => {
      const existing = (state.editorState.sceneMedia || []).find((item) => Number(item.sceneIndex) === index);
      if (existing) setSceneMedia(index, existing.assetId, event.target.value);
    });
    els.scenesList.querySelector(`[data-preview-current="${index}"]`)?.addEventListener("click", () => void previewSceneAudio(index).catch(showError));
    els.scenesList.querySelector(`[data-preview-original="${index}"]`)?.addEventListener("click", () => void previewSceneAudio(index, "original").catch(showError));
    els.scenesList.querySelector(`[data-preview-video="${index}"]`)?.addEventListener("click", () => void previewSceneVideo(index).catch(showError));
  });
  els.scenesList.querySelectorAll("[data-open-scene]").forEach((button) => {
    button.addEventListener("click", () => {
      const sceneIndex = Number(button.getAttribute("data-open-scene"));
      if (state.activeSceneIndex === sceneIndex) {
        state.activeSceneIndex = sceneIndex;
      } else {
        state.activeSceneIndex = sceneIndex;
      }
      renderScenes();
    });
  });
  els.scenesList.querySelectorAll("[data-scene-speed]").forEach((button) => {
    button.addEventListener("click", () => {
      const sceneIndex = Number(button.getAttribute("data-scene-speed"));
      const value = Number(button.getAttribute("data-speed-value") || 1.0);
      const scenes = [...getScenes()];
      const current = scenes[sceneIndex] || {};
      scenes[sceneIndex] = { ...current, ttsSpeed: value, manualEdit: true, draftSource: "editor" };
      state.editorState.plan = { ...(state.editorState.plan || {}), scenes };
      markDirty(`Scene ${sceneIndex + 1} TTS speed set to ${speedLabel(value)}.`);
      renderScenes();
    });
  });
  els.scenesList.querySelectorAll("[data-asset-pick]").forEach((button) => {
    button.addEventListener("click", () => {
      const sceneIndex = Number(button.getAttribute("data-asset-pick"));
      const assetId = button.getAttribute("data-asset-id") || "";
      const placement = els.scenesList.querySelector(`[data-placement="${sceneIndex}"]`)?.value || "center-card";
      setSceneMedia(sceneIndex, assetId, placement);
    });
  });
  els.scenesList.querySelectorAll("[data-clear-media]").forEach((button) => {
    button.addEventListener("click", () => {
      const sceneIndex = Number(button.getAttribute("data-clear-media"));
      setSceneMedia(sceneIndex, "", "center-card");
    });
  });
  els.scenesList.querySelectorAll("[data-clear-current-media]").forEach((button) => {
    button.addEventListener("click", () => {
      const sceneIndex = Number(button.getAttribute("data-clear-current-media"));
      setSceneMedia(sceneIndex, "", "center-card");
    });
  });
  renderSceneAssetRail();
}

async function loadJob() {
  if (!jobId) throw new Error("Missing job id.");
  const bootstrap = await request("/api/bootstrap");
  const job = (bootstrap.jobs || []).find((item) => item.id === jobId);
  if (!job) throw new Error("Job not found.");
  state.job = job;
  const payload = await request(`/api/jobs/${jobId}/editor-state`);
  state.editorState = normalizeEditorState(payload.editorState);
  const libraryPayload = await request("/api/media-library");
  state.mediaLibrary = Array.isArray(libraryPayload.assets) ? libraryPayload.assets : [];
  state.editorState.assets = mergeAssets(state.editorState.assets || [], state.mediaLibrary);
  clampActiveScene();
  state.dirty = false;
  els.editorStatus.textContent = "Draft loaded.";
  renderJobFacts();
  renderBridge();
  renderAssets();
  renderScenes();
}

async function saveDraft() {
  if (!state.job || !state.editorState) return;
  const payload = {
    plan: state.editorState.plan || { scenes: [] },
    bridge: state.editorState.bridge || null,
    sceneMedia: state.editorState.sceneMedia || [],
    assets: state.editorState.assets || [],
    ttsSettings: state.editorState.ttsSettings || { speedMultiplier: 1.0 },
  };
  await request(`/api/jobs/${state.job.id}/editor-state`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  state.dirty = false;
  els.editorStatus.textContent = "Draft saved.";
}

async function seedDraft() {
  els.editorStatus.textContent = "Seeding ad draft…";
  const payload = await request(`/api/jobs/${jobId}/editor-state/seed`, { method: "POST" });
  state.editorState = normalizeEditorState(payload.editorState);
  clampActiveScene();
  state.dirty = false;
  els.editorStatus.textContent = "Ad draft seeded.";
  renderBridge();
  renderAssets();
  renderScenes();
}

async function renderDraft() {
  if (state.dirty) await saveDraft();
  els.editorStatus.textContent = "Queuing soft ad render…";
  await request(`/api/jobs/${jobId}/render-ad`, { method: "POST" });
  await loadJob();
}

async function importProductUrl(mode = "capture") {
  const targetUrl = String(state.job?.productUrl || "").trim();
  if (!targetUrl) {
    els.editorStatus.textContent = "No product URL on this job.";
    return;
  }
  els.editorStatus.textContent = mode === "clip" ? "Generating product clip…" : "Capturing product page…";
  const payload = await request(mode === "clip" ? "/api/page/clip" : "/api/page/capture", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: targetUrl, device: "Desktop Chrome", waitMs: 1200 }),
  });
  const asset = {
    id: payload.id,
    label: mode === "clip" ? "Product URL clip" : "Product URL capture",
    url: payload.url,
    previewImageUrl: payload.previewImageUrl,
    type: mode === "clip" ? "page-clip" : "page-capture",
  };
  state.editorState.assets = mergeAssets([...(state.editorState.assets || []), asset], state.mediaLibrary);
  markDirty(mode === "clip" ? "Product clip added." : "Product capture added.");
  renderAssets();
  renderScenes();
}

async function uploadMediaLibraryFile(file) {
  const form = new FormData();
  form.append("file", file);
  els.editorStatus.textContent = "Uploading media to library…";
  const response = await fetch("/api/media-library/upload", {
    method: "POST",
    body: form,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || payload.detail || "Upload failed");
  }
  const asset = payload.asset || null;
  if (asset) {
    state.mediaLibrary = mergeAssets([asset], state.mediaLibrary);
    state.editorState.assets = mergeAssets([asset], state.editorState.assets || []);
    markDirty("Media uploaded to library and added to this draft.");
    renderAssets();
    renderScenes();
  } else {
    els.editorStatus.textContent = "Upload finished, but no asset was returned.";
  }
}

async function previewSceneAudio(sceneIndex, mode = "tts") {
  const scene = getScenes()[sceneIndex] || {};
  const resolvedMode = mode === "tts" ? sceneAudioMode(scene) : mode;
  const speed = sceneTtsSpeed(scene);
  els.editorStatus.textContent = resolvedMode === "original" ? "Preparing original audio preview…" : `Preparing ${audioModeLabel(resolvedMode)} preview…`;
  const payload = await request(`/api/jobs/${jobId}/scene-audio-preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sceneIndex, mode: resolvedMode, speed }),
  });
  state.audioPreview[sceneIndex] = { url: payload.url, mode: resolvedMode, speed: payload.speed };
  els.editorStatus.textContent = resolvedMode === "original" ? "Original preview ready." : `${audioModeLabel(resolvedMode)} preview ready at ${speedLabel(speed)}.`;
  renderScenes();
}

async function previewSceneVideo(sceneIndex) {
  els.editorStatus.textContent = "Rendering scene video preview…";
  const payload = await request(`/api/jobs/${jobId}/scene-video-preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sceneIndex }),
  });
  state.videoPreview[sceneIndex] = { url: payload.url, duration: payload.duration };
  els.editorStatus.textContent = "Scene video preview ready.";
  renderScenes();
  window.open(payload.url, "_blank", "noopener,noreferrer");
}

async function previewAdTail() {
  els.editorStatus.textContent = "Rendering ad tail preview…";
  const payload = await request(`/api/jobs/${jobId}/tail-video-preview`, {
    method: "POST",
  });
  els.editorStatus.textContent = `Ad tail preview ready${payload.sceneCount ? ` (${payload.sceneCount} scenes)` : ""}.`;
  window.open(payload.url, "_blank", "noopener,noreferrer");
}

function bind() {
  els.refreshJobBtn.addEventListener("click", () => void loadJob().catch(showError));
  els.saveDraftBtn.addEventListener("click", () => void saveDraft().catch(showError));
  els.renderDraftBtn.addEventListener("click", () => void renderDraft().catch(showError));
  els.saveDraftBtnBottom?.addEventListener("click", () => void saveDraft().catch(showError));
  els.renderDraftBtnBottom?.addEventListener("click", () => void renderDraft().catch(showError));
  els.seedDraftBtn.addEventListener("click", () => void seedDraft().catch(showError));
  els.captureUrlBtn.addEventListener("click", () => void importProductUrl("capture").catch(showError));
  els.clipUrlBtn.addEventListener("click", () => void importProductUrl("clip").catch(showError));
  els.previewTailBtn?.addEventListener("click", () => void previewAdTail().catch(showError));
  els.uploadLibraryBtn?.addEventListener("click", () => els.mediaLibraryUploadInput?.click());
  els.mediaLibraryUploadInput?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void uploadMediaLibraryFile(file).catch(showError).finally(() => {
      event.target.value = "";
    });
  });
  els.addSceneBtn.addEventListener("click", () => addScene());
  els.addSceneBtnBottom?.addEventListener("click", () => addScene());
  els.prevSceneBtn?.addEventListener("click", () => {
    state.activeSceneIndex = Math.max(0, state.activeSceneIndex - 1);
    renderScenes();
  });
  els.nextSceneBtn?.addEventListener("click", () => {
    state.activeSceneIndex = Math.min(getScenes().length - 1, state.activeSceneIndex + 1);
    renderScenes();
  });
}

function showError(error) {
  els.editorStatus.textContent = error.message || "Request failed.";
}

bind();
loadJob().catch(showError);
