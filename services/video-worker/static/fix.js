/* fix.js — Fix Segments interactive page */
"use strict";

// ── State ────────────────────────────────────────────────────────────────────
const state = {
  jobId: null,
  job: null,
  downloadUrl: null,
  duration: 0,
  markedSegments: [],   // [{start, end, issue_type, regions_norm}]
  artifactBinding: null,
  repairMode: "qa",
  coverage: null,
  maxEditableEndSec: null,
  activeSegmentIndex: null,
  drawingRegion: false,
  fixStatus: null,      // null | "processing" | "completed" | "failed"
  pollTimer: null,
};

// ── DOM refs ─────────────────────────────────────────────────────────────────
const video        = document.getElementById("fixVideo");
const canvas       = document.getElementById("timelineCanvas");
const ctx          = canvas.getContext("2d");
const regionCanvas = document.getElementById("regionCanvas");
const regionCtx    = regionCanvas.getContext("2d");
const tooltip      = document.getElementById("timelineTooltip");
const segsList     = document.getElementById("segmentsList");
const noSegsHint   = document.getElementById("noSegmentsHint");
const submitBtn    = document.getElementById("submitBtn");
const addBtn       = document.getElementById("addSegmentBtn");
const statusPanel  = document.getElementById("fixStatusPanel");
const statusBody   = document.getElementById("fixStatusBody");
const pageTitle    = document.getElementById("pageTitle");
const pageMeta     = document.getElementById("pageMeta");
const currentLbl   = document.getElementById("currentTimeLabel");
const durationLbl  = document.getElementById("durationLabel");
const manualRangeDialog = document.getElementById("manualRangeDialog");
const manualRangeStart = document.getElementById("manualRangeStart");
const manualRangeEnd = document.getElementById("manualRangeEnd");
const manualRangeError = document.getElementById("manualRangeError");
const manualRangeSave = document.getElementById("manualRangeSave");
const variantCountDialog = document.getElementById("variantCountDialog");
const variantCountInput = document.getElementById("variantCountInput");
const variantCountError = document.getElementById("variantCountError");
const variantCountSave = document.getElementById("variantCountSave");

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmt(sec) {
  const s = Number(sec) || 0;
  return s.toFixed(2) + "s";
}

function escHtml(str) {
  return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json;
}

async function refreshSignedDownloadUrl() {
  const payload = await api("/api/library/remix-links", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobIds: [state.jobId] }),
  });
  const href = payload.links && payload.links[state.jobId];
  if (!href) throw new Error("Signed video link is unavailable");
  state.downloadUrl = href;
  return href;
}

function downloadDispositionUrl(href) {
  const url = new URL(href, location.origin);
  url.searchParams.set("download", "1");
  return url.toString();
}

// ── Init ──────────────────────────────────────────────────────────────────────
(async function init() {
  const params = new URLSearchParams(location.search);
  state.jobId = params.get("job");
  if (!state.jobId) {
    pageTitle.textContent = "No job specified";
    return;
  }
  try {
    const [payload, context] = await Promise.all([
      api(`/api/jobs/${state.jobId}/fix-status`),
      api(`/api/jobs/${state.jobId}/fix-context`),
    ]);
    state.artifactBinding = context.artifactBinding;
    state.repairMode = context.repairMode || "qa";
    state.coverage = context.coverage || null;
    state.maxEditableEndSec = Number(context.maxEditableEndSec) || null;
    pageTitle.textContent = context.title || state.jobId;
    if (state.repairMode === "coverage" && state.coverage) {
      pageMeta.textContent =
        `The automatic plan retained ${fmt(state.coverage.retainedSec)} of ` +
        `${fmt(state.coverage.requiredSec)} clean B-roll. Mark at least ` +
        `${fmt(state.coverage.deficitSec)} of additional clean source time and draw ` +
        "the exact B-roll rectangle in every marked range.";
      noSegsHint.textContent =
        "No added B-roll yet. Mark clean source ranges the automatic plan missed, then draw the exact content box in each range.";
    }
    video.src = context.sourceUrl;
    const qaIssues = Array.isArray(context.qaIssues) ? context.qaIssues : [];
    // Coverage repair asks the operator to identify additional *clean* source
    // regions. The prior QA findings describe rejected/dirty regions, so
    // preloading them would invite admitting exactly what caused the failure.
    if (state.repairMode !== "coverage" && !payload.fixState && qaIssues.length) {
      qaIssues.slice(0, 20).forEach(issue => addSegment(
        Number(issue.start) || 0,
        Math.max(Number(issue.end) || 0, (Number(issue.start) || 0) + 0.25),
        issue.issue_type || "wrong_region",
        false,
      ));
      renderSegments();
      drawTimeline();
      updateSubmitBtn();
    }

    // If already fixing, resume polling; if completed/failed, show result but don't lock UI
    if (payload.fixState && payload.fixState.status === "processing") {
      enterProcessingMode(payload.fixState);
      startPolling();
    } else if (payload.fixState && (payload.fixState.status === "completed" || payload.fixState.status === "failed")) {
      statusPanel.classList.remove("hidden");
      renderStatusBody(payload.fixState);
    }
  } catch (e) {
    pageTitle.textContent = "Error loading job";
    console.error(e);
  }
})();

// ── Video events ──────────────────────────────────────────────────────────────
video.addEventListener("loadedmetadata", () => {
  state.duration = video.duration || 0;
  durationLbl.textContent = fmt(state.duration);
  resizeCanvas();
  resizeRegionCanvas();
  drawTimeline();
  drawRegions();
});

video.addEventListener("timeupdate", () => {
  currentLbl.textContent = fmt(video.currentTime);
  drawTimeline();
  drawRegions();
});

window.addEventListener("resize", () => {
  resizeCanvas();
  resizeRegionCanvas();
  drawTimeline();
  drawRegions();
});

function resizeRegionCanvas() {
  const rect = video.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  regionCanvas.width = Math.max(1, Math.round(rect.width * ratio));
  regionCanvas.height = Math.max(1, Math.round(rect.height * ratio));
  regionCanvas.style.width = `${rect.width}px`;
  regionCanvas.style.height = `${rect.height}px`;
  regionCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function drawRegions(preview = null) {
  const width = regionCanvas.clientWidth;
  const height = regionCanvas.clientHeight;
  regionCtx.clearRect(0, 0, width, height);
  const segment = Number.isInteger(state.activeSegmentIndex)
    ? state.markedSegments[state.activeSegmentIndex]
    : null;
  const regions = [...(segment?.regions_norm || [])];
  if (preview) regions.push(preview);
  regions.forEach((region, index) => {
    regionCtx.fillStyle = "rgba(42, 220, 145, 0.14)";
    regionCtx.strokeStyle = "#61d5a1";
    regionCtx.lineWidth = 3;
    regionCtx.fillRect(region.x * width, region.y * height, region.w * width, region.h * height);
    regionCtx.strokeRect(region.x * width, region.y * height, region.w * width, region.h * height);
    regionCtx.fillStyle = "#06150f";
    regionCtx.fillRect(region.x * width, region.y * height, 26, 20);
    regionCtx.fillStyle = "#61d5a1";
    regionCtx.font = "bold 12px sans-serif";
    regionCtx.fillText(String(index + 1), region.x * width + 8, region.y * height + 14);
  });
}

// ── Canvas timeline ───────────────────────────────────────────────────────────
function resizeCanvas() {
  const wrap = canvas.parentElement;
  const w = wrap.clientWidth - 24;
  canvas.width  = w * window.devicePixelRatio;
  canvas.height = 64 * window.devicePixelRatio;
  canvas.style.width  = w + "px";
  canvas.style.height = "64px";
  ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
}

function xToTime(x) {
  const w = canvas.offsetWidth;
  return Math.max(0, Math.min(state.duration, (x / w) * state.duration));
}

function timeToX(t) {
  if (!state.duration) return 0;
  return (t / state.duration) * canvas.offsetWidth;
}

function drawTimeline() {
  const W = canvas.offsetWidth;
  const H = 64;
  if (!W) return;

  ctx.clearRect(0, 0, W, H);

  // Background track
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.roundRect(0, 20, W, 24, 4);
  ctx.fill();

  // Marked segments (red)
  state.markedSegments.forEach(seg => {
    const x1 = timeToX(seg.start);
    const x2 = timeToX(seg.end);
    ctx.fillStyle = "rgba(255, 60, 60, 0.55)";
    ctx.beginPath();
    ctx.roundRect(x1, 20, Math.max(2, x2 - x1), 24, 3);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,80,80,0.9)";
    ctx.lineWidth = 1;
    ctx.stroke();
  });

  // Drag selection (orange)
  if (drag.active) {
    const x1 = timeToX(Math.min(drag.startTime, drag.endTime));
    const x2 = timeToX(Math.max(drag.startTime, drag.endTime));
    ctx.fillStyle = "rgba(255,165,0,0.45)";
    ctx.beginPath();
    ctx.roundRect(x1, 20, Math.max(2, x2 - x1), 24, 3);
    ctx.fill();
  }

  // Playhead
  if (state.duration > 0) {
    const px = timeToX(video.currentTime);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 14);
    ctx.lineTo(px, 52);
    ctx.stroke();
    // Triangle
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(px - 5, 14);
    ctx.lineTo(px + 5, 14);
    ctx.lineTo(px, 22);
    ctx.closePath();
    ctx.fill();
  }

  // Tick marks
  ctx.fillStyle = "#444";
  ctx.font = "10px monospace";
  ctx.textAlign = "center";
  const tickStep = state.duration > 60 ? 10 : state.duration > 20 ? 5 : 2;
  for (let t = 0; t <= state.duration; t += tickStep) {
    const x = timeToX(t);
    ctx.fillStyle = "#444";
    ctx.fillRect(x - 0.5, 48, 1, 8);
    ctx.fillStyle = "#666";
    ctx.fillText(t + "s", x, 63);
  }
}

// ── Drag interaction ──────────────────────────────────────────────────────────
const drag = { active: false, startTime: 0, endTime: 0 };

canvas.addEventListener("mousedown", e => {
  if (state.fixStatus === "processing") return;
  const rect = canvas.getBoundingClientRect();
  drag.startTime = xToTime(e.clientX - rect.left);
  drag.endTime = drag.startTime;
  drag.active = true;
});

canvas.addEventListener("mousemove", e => {
  const rect = canvas.getBoundingClientRect();
  const t = xToTime(e.clientX - rect.left);

  // Show tooltip
  tooltip.textContent = fmt(t);
  tooltip.style.left = (e.clientX - rect.left) + "px";
  tooltip.classList.remove("hidden");

  if (drag.active) {
    drag.endTime = t;
    drawTimeline();
  }
});

canvas.addEventListener("mouseleave", () => {
  tooltip.classList.add("hidden");
  if (drag.active) { drag.active = false; drawTimeline(); }
});

canvas.addEventListener("mouseup", e => {
  if (!drag.active) return;
  drag.active = false;
  const rect = canvas.getBoundingClientRect();
  drag.endTime = xToTime(e.clientX - rect.left);
  const start = Math.min(drag.startTime, drag.endTime);
  const end   = Math.max(drag.startTime, drag.endTime);

  if (end - start > 0.2) {
    addSegment(parseFloat(start.toFixed(2)), parseFloat(end.toFixed(2)));
  } else if (end - start < 0.1) {
    // Single click → seek video
    video.currentTime = start;
  }
  drawTimeline();
});

// Touch support
canvas.addEventListener("touchstart", e => {
  e.preventDefault();
  const touch = e.touches[0];
  const rect = canvas.getBoundingClientRect();
  drag.startTime = xToTime(touch.clientX - rect.left);
  drag.endTime = drag.startTime;
  drag.active = true;
}, { passive: false });

canvas.addEventListener("touchmove", e => {
  e.preventDefault();
  const touch = e.touches[0];
  const rect = canvas.getBoundingClientRect();
  drag.endTime = xToTime(touch.clientX - rect.left);
  drawTimeline();
}, { passive: false });

canvas.addEventListener("touchend", e => {
  e.preventDefault();
  if (!drag.active) return;
  drag.active = false;
  const start = Math.min(drag.startTime, drag.endTime);
  const end   = Math.max(drag.startTime, drag.endTime);
  if (end - start > 0.2) addSegment(parseFloat(start.toFixed(2)), parseFloat(end.toFixed(2)));
  drawTimeline();
}, { passive: false });

// ── Exact B-roll rectangle drawing ──────────────────────────────────────────
const regionDrag = { active: false, x0: 0, y0: 0, x1: 0, y1: 0 };

function regionPoint(event) {
  const rect = regionCanvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
    y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    width: rect.width,
    height: rect.height,
  };
}

function previewRegion() {
  const width = regionCanvas.clientWidth || 1;
  const height = regionCanvas.clientHeight || 1;
  const left = Math.min(regionDrag.x0, regionDrag.x1);
  const top = Math.min(regionDrag.y0, regionDrag.y1);
  return {
    shape: "rect",
    x: left / width,
    y: top / height,
    w: Math.abs(regionDrag.x1 - regionDrag.x0) / width,
    h: Math.abs(regionDrag.y1 - regionDrag.y0) / height,
  };
}

regionCanvas.addEventListener("pointerdown", event => {
  if (!state.drawingRegion || !Number.isInteger(state.activeSegmentIndex)) return;
  event.preventDefault();
  regionCanvas.setPointerCapture(event.pointerId);
  const point = regionPoint(event);
  Object.assign(regionDrag, { active: true, x0: point.x, y0: point.y, x1: point.x, y1: point.y });
});

regionCanvas.addEventListener("pointermove", event => {
  if (!regionDrag.active) return;
  const point = regionPoint(event);
  regionDrag.x1 = point.x;
  regionDrag.y1 = point.y;
  drawRegions(previewRegion());
});

regionCanvas.addEventListener("pointerup", event => {
  if (!regionDrag.active) return;
  const point = regionPoint(event);
  regionDrag.x1 = point.x;
  regionDrag.y1 = point.y;
  regionDrag.active = false;
  const region = previewRegion();
  if (region.w >= 0.01 && region.h >= 0.01 && region.w * region.h >= 0.0004) {
    const segment = state.markedSegments[state.activeSegmentIndex];
    segment.regions_norm = segment.regions_norm || [];
    if (segment.regions_norm.length < 8) {
      segment.regions_norm.push(Object.fromEntries(
        Object.entries(region).map(([key, value]) => [key, typeof value === "number" ? Number(value.toFixed(6)) : value]),
      ));
    }
  }
  state.drawingRegion = false;
  regionCanvas.classList.remove("drawing");
  renderSegments();
  drawRegions();
  updateSubmitBtn();
});

// ── Segment management ────────────────────────────────────────────────────────
function addSegment(start, end, issue_type = "", rerender = true) {
  const editableEnd = state.maxEditableEndSec || state.duration;
  if (end > editableEnd + 0.001) {
    alert(`B-roll marks must end before ${fmt(editableEnd)}; the remaining timeline is the protected hard ad.`);
    return;
  }
  state.markedSegments.push({
    start,
    end,
    issue_type: issue_type || (state.repairMode === "coverage" ? "missing_material" : ""),
    regions_norm: [],
  });
  if (rerender) {
    renderSegments();
    drawTimeline();
    updateSubmitBtn();
  }
}

function removeSegment(idx) {
  state.markedSegments.splice(idx, 1);
  if (state.activeSegmentIndex === idx) state.activeSegmentIndex = null;
  if (Number.isInteger(state.activeSegmentIndex) && state.activeSegmentIndex > idx) state.activeSegmentIndex -= 1;
  renderSegments();
  drawTimeline();
  drawRegions();
  updateSubmitBtn();
}

function renderSegments() {
  noSegsHint.style.display = state.markedSegments.length ? "none" : "";
  // Remove existing items (keep hint)
  segsList.querySelectorAll(".fix-segment-item").forEach(el => el.remove());

  state.markedSegments.forEach((seg, i) => {
    const div = document.createElement("div");
    const regionCount = (seg.regions_norm || []).length;
    div.className = `fix-segment-item ${regionCount ? "has-regions" : ""}`;
    div.innerHTML = `
      <span class="fix-segment-time">${escHtml(fmt(seg.start))} → ${escHtml(fmt(seg.end))}</span>
      <select class="fix-segment-type" data-idx="${i}">
        <option value="">Issue type</option>
        <option value="background_leak"   ${seg.issue_type==="background_leak"?"selected":""}>Background leak</option>
        <option value="overtrimmed"       ${seg.issue_type==="overtrimmed"?"selected":""}>Source over-trimmed</option>
        <option value="subtitle_leak"     ${seg.issue_type==="subtitle_leak"?"selected":""}>Old subtitle remains</option>
        <option value="character_leak"    ${seg.issue_type==="character_leak"?"selected":""}>Character remains</option>
        <option value="missing_material"  ${seg.issue_type==="missing_material"?"selected":""}>B-roll missing</option>
        <option value="wrong_region"      ${seg.issue_type==="wrong_region"?"selected":""}>Wrong crop region</option>
        <option value="other"             ${seg.issue_type==="other"?"selected":""}>Other issue</option>
      </select>
      <span class="fix-region-count">${regionCount ? `${regionCount} box${regionCount === 1 ? "" : "es"}` : "No box"}</span>
      <button class="fix-region-draw ${state.activeSegmentIndex === i && state.drawingRegion ? "active" : ""}" data-idx="${i}" title="Draw exact intended B-roll">${regionCount ? "+ Box" : "Draw B-roll"}</button>
      <button class="fix-region-clear" data-idx="${i}" title="Clear B-roll rectangles" ${regionCount ? "" : "disabled"}>Clear</button>
      <button class="fix-segment-seek" data-idx="${i}" title="Jump to this range">▶</button>
      <button class="fix-segment-del"  data-idx="${i}" title="Delete range">×</button>
    `;
    div.querySelector(".fix-segment-type").addEventListener("change", e => {
      state.markedSegments[i].issue_type = e.target.value;
    });
    div.querySelector(".fix-segment-seek").addEventListener("click", () => {
      video.currentTime = seg.start;
      video.play();
    });
    div.querySelector(".fix-region-draw").addEventListener("click", () => {
      state.activeSegmentIndex = i;
      state.drawingRegion = true;
      video.pause();
      video.currentTime = Math.min(seg.end, seg.start + Math.max(0.01, (seg.end - seg.start) / 2));
      regionCanvas.classList.add("drawing");
      renderSegments();
      drawRegions();
    });
    div.querySelector(".fix-region-clear").addEventListener("click", () => {
      seg.regions_norm = [];
      if (state.activeSegmentIndex === i) {
        state.drawingRegion = false;
        regionCanvas.classList.remove("drawing");
      }
      renderSegments();
      drawRegions();
      updateSubmitBtn();
    });
    div.querySelector(".fix-segment-del").addEventListener("click", () => removeSegment(i));
    segsList.appendChild(div);
  });
}

function updateSubmitBtn() {
  const coverageReady = state.repairMode !== "coverage" || (
    state.markedSegments.every(segment => (segment.regions_norm || []).length > 0) &&
    markedTimelineCoverageSec(state.markedSegments) + 0.001 >= Number(state.coverage?.deficitSec || 0)
  );
  submitBtn.disabled = state.markedSegments.length === 0 || !coverageReady || state.fixStatus === "processing";
}

function markedTimelineCoverageSec(segments) {
  const ordered = segments
    .map(segment => [Number(segment.start) || 0, Number(segment.end) || 0])
    .filter(([start, end]) => end > start)
    .sort((left, right) => left[0] - right[0]);
  const merged = [];
  ordered.forEach(([start, end]) => {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  });
  return merged.reduce((total, [start, end]) => total + end - start, 0);
}

// Manual add button
addBtn.addEventListener("click", () => {
  const suggestedStart = Math.min(video.currentTime || 0, state.maxEditableEndSec || state.duration || 0);
  manualRangeStart.value = suggestedStart.toFixed(2);
  manualRangeEnd.value = Math.min(suggestedStart + 3, state.maxEditableEndSec || state.duration || suggestedStart + 3).toFixed(2);
  manualRangeError.textContent = "";
  manualRangeDialog.showModal();
});

manualRangeSave.addEventListener("click", () => {
  const start = parseFloat(manualRangeStart.value);
  const end = parseFloat(manualRangeEnd.value);
  const maxEnd = state.maxEditableEndSec || state.duration || Infinity;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > maxEnd + 0.001) {
    manualRangeError.textContent = `Enter a valid range${Number.isFinite(maxEnd) ? ` ending by ${maxEnd.toFixed(2)}s` : ""}.`;
    return;
  }
  addSegment(parseFloat(start.toFixed(2)), parseFloat(end.toFixed(2)));
  manualRangeDialog.close();
});

// ── Submit ────────────────────────────────────────────────────────────────────
submitBtn.addEventListener("click", async () => {
  if (!state.markedSegments.length) return;
  submitBtn.disabled = true;
  const forceRecompose = document.getElementById("forceRecomposeChk")?.checked || false;
  try {
    await api(`/api/jobs/${state.jobId}/fix-segments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        segments: state.markedSegments,
        force_recompose: forceRecompose,
        artifact_binding: state.artifactBinding,
      }),
    });
    enterProcessingMode({ status: "processing", progress: 0, segments: state.markedSegments.map(s => ({ ...s, status: "pending", issues_found: 0 })) });
    startPolling();
  } catch (e) {
    alert("Submit failed: " + e.message);
    submitBtn.disabled = false;
  }
});

// ── Processing mode ───────────────────────────────────────────────────────────
function enterProcessingMode(fixState) {
  state.fixStatus = "processing";
  statusPanel.classList.remove("hidden");
  addBtn.disabled = true;
  canvas.style.pointerEvents = "none";
  canvas.style.opacity = "0.5";
  state.drawingRegion = false;
  regionCanvas.classList.remove("drawing");
  regionCanvas.style.opacity = "0.5";
  renderStatusBody(fixState);
}

function renderStatusBody(fixState) {
  const segs = fixState.segments || [];
  const progress = fixState.progress || 0;

  let html = `
    <div class="fix-overall-progress">Overall progress: ${progress}%</div>
    <div class="fix-progress-bar"><div class="fix-progress-fill" style="width:${progress}%"></div></div>
  `;

  segs.forEach((seg, i) => {
    const active = seg.status === "auditing" || seg.status === "applying_annotation";
    const dotClass = seg.status === "done" ? "done" : active ? "auditing" : seg.status === "failed" ? "failed" : "pending";
    const label = seg.status === "done"
      ? `${seg.issues_found || 0} issue(s) found`
      : seg.status === "applying_annotation"
        ? "Applying exact B-roll rectangles..."
        : seg.status === "auditing"
          ? "Analyzing..."
          : seg.status === "failed" ? "Failed" : "Waiting";
    html += `
      <div class="fix-status-row">
        <div class="fix-status-dot ${escHtml(dotClass)}"></div>
        <span>${escHtml(fmt(seg.start))} → ${escHtml(fmt(seg.end))}</span>
        <span class="subtle" style="margin-left:auto;font-size:11px;">${escHtml(label)}</span>
      </div>
    `;
  });

  if (fixState.status === "completed") {
    const note = fixState.note || `Repair complete. Processed ${fixState.issues_found || 0} issue(s).`;
    html += `
      <p style="margin-top:12px;color:#22cc66;font-size:13px;">✓ ${escHtml(note)}</p>
      <div class="fix-result-actions">
        <a class="action-btn" href="${escHtml(downloadDispositionUrl(state.downloadUrl))}" download>Download repaired video</a>
        <button class="action-btn primary" id="batchFromFixedBtn" type="button">Create variants from this version</button>
        <button class="action-btn" id="reAnnotateBtn" type="button">Mark more ranges</button>
      </div>
    `;
  } else if (fixState.status === "failed") {
    html += `<p style="margin-top:12px;color:#ff4444;font-size:13px;">Repair failed: ${escHtml(fixState.error || "Unknown error")}</p>`;
    html += `<div class="fix-result-actions"><button class="action-btn" id="retryFixBtn" type="button">Retry</button></div>`;
  }

  statusBody.innerHTML = html;

  // Wire result buttons
  const batchBtn = document.getElementById("batchFromFixedBtn");
  if (batchBtn) {
    batchBtn.addEventListener("click", () => openBatchFromFixed());
  }
  const retryBtn = document.getElementById("retryFixBtn");
  if (retryBtn) {
    retryBtn.addEventListener("click", () => resetToAnnotateMode());
  }
  const reAnnotateBtn = document.getElementById("reAnnotateBtn");
  if (reAnnotateBtn) {
    reAnnotateBtn.addEventListener("click", () => resetToAnnotateMode());
  }
}

function resetToAnnotateMode() {
  state.fixStatus = null;
  statusPanel.classList.add("hidden");
  addBtn.disabled = false;
  canvas.style.pointerEvents = "";
  canvas.style.opacity = "";
  regionCanvas.style.opacity = "";
  updateSubmitBtn();
}

// ── Polling ───────────────────────────────────────────────────────────────────
function startPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const payload = await api(`/api/jobs/${state.jobId}/fix-status`);
      const fs = payload.fixState;
      if (!fs) return;
      if (fs.status === "completed") await refreshSignedDownloadUrl();
      renderStatusBody(fs);
      if (fs.status === "completed" || fs.status === "failed") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        state.fixStatus = fs.status;
        if (fs.status === "completed") {
          // Reload video src to show fixed version
          const signedVideoUrl = state.downloadUrl;
          const refreshed = new URL(signedVideoUrl, location.origin);
          refreshed.searchParams.set("ts", String(Date.now()));
          video.src = refreshed.toString();
          state.activeSegmentIndex = null;
          drawRegions();
        }
      }
    } catch (e) {
      console.warn("Poll error:", e);
    }
  }, 1500);
}

// ── Batch from fixed ──────────────────────────────────────────────────────────
async function openBatchFromFixed() {
  variantCountInput.value = "3";
  variantCountError.textContent = "";
  variantCountDialog.showModal();
}

variantCountSave.addEventListener("click", async () => {
  const count = parseInt(variantCountInput.value, 10);
  if (!count || count < 1 || count > 10) {
    variantCountError.textContent = "Enter a whole number from 1 to 10.";
    return;
  }
  variantCountSave.disabled = true;
  try {
    await api(`/api/jobs/${state.jobId}/batch-variants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count }),
    });
    alert(`Created ${count} variant job(s). Returning to the queue.`);
    variantCountDialog.close();
    location.href = "/";
  } catch (e) {
    variantCountError.textContent = "Create variants failed: " + e.message;
  } finally {
    variantCountSave.disabled = false;
  }
});

// ── Initial canvas setup ──────────────────────────────────────────────────────
resizeCanvas();
drawTimeline();
