// Select live cloud audio and visual assets and preview a production manifest.
"use strict";

const API = "https://lasu-animation-ne47r3hq3a-uc.a.run.app";
const token = localStorage.getItem("lasu-device-token");
const $ = (selector) => document.querySelector(selector);
const batchSelect = $("#audio-batch");
const projectSelect = $("#visual-project");
const audioContainer = $("#audio-tracks");
const visualContainer = $("#visual-assets");
const reviewButton = $("#review-manifest");
const submitButton = $("#submit-production");
let reviewedManifestJSON = null;
let activeProductionID = localStorage.getItem("lasu-active-automation") || "";
let destinationActionBusy = false;
let destinationProductionID = "";
const cleanupAttempts = new Set();
let automationStatusBusy = false;
let submissionUnconfirmed = localStorage.getItem("lasu-submission-unconfirmed") === "true";
let submissionInProgress = false;
let recoveryReady = false;
const recoveryDB = new Promise((resolve, reject) => {
  const request = indexedDB.open("lasu-composer-recovery", 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("submissions", {keyPath: "id"});
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("Publication recovery storage blocked."));
});

async function readRecoveries() {
  const db = await recoveryDB;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("submissions", "readonly");
    const request = tx.objectStore("submissions").getAll();
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error("Recovery read interrupted."));
    tx.onerror = () => reject(tx.error || request.error);
  });
}

async function storeRecovery(record) {
  const db = await recoveryDB;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("submissions", "readwrite");
    const store = tx.objectStore("submissions");
    const request = store.get(record.id);
    request.onsuccess = () => {
      const previous = request.result;
      const rank = {unconfirmed: 0, accepted: 1, completed: 2, legacy_acknowledged: 2};
      if (previous && rank[previous.state] > rank[record.state]) return;
      if (previous?.payload && record.payload &&
          JSON.stringify(previous.payload) !== JSON.stringify(record.payload)) {
        tx.abort();
        return;
      }
      store.put({...previous, ...record});
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("Recovery write interrupted or conflicting."));
    tx.onerror = () => reject(tx.error || request.error);
  });
}

function newRecoveryID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

function shortPublicationReady() {
  const title = $("#short-video-title").value.trim();
  const youtube = $("#short-destination-youtube").checked;
  const instagram = $("#short-destination-instagram").checked;
  const selection = shortAudio.selection;
  const audioReady = selection && !shortAudio.button.disabled &&
    (!selection.refinement || shortAudio.refinedBlob);
  return Boolean(audioReady && orderedVisualUnits().length &&
    title.length >= 1 && title.length <= 100 &&
    youtubeChannel.value === DEFAULT_CHANNEL && youtubePlaylist.value &&
    (youtube || instagram) &&
    (!instagram || $("#short-instagram-account").value));
}

function refreshDirectShort() {
  if (!shortMode()) return;
  reviewButton.disabled = !publicationReady();
}

async function prepareDirectShort() {
  const selection = currentComposeSelection();
  const version = compositionEditVersion;
  const soundtrack = await shortAudio.composerSoundtrack();
  const timeline = await ShortDirect.buildTimeline(selection, soundtrack, async path => {
    const asset = visualAssets.find(item => item.path === path && item.kind === "gif");
    if (!asset) throw new Error("Selected GIF is unavailable.");
    const response = await fetch(`${API}/assets/file?${visualAssetParams(asset, selection.project)}`,
      {headers: headers()});
    if (!response.ok) throw new Error(`GIF duration lookup failed: HTTP ${response.status}`);
    return response.arrayBuffer();
  });
  if (!shortMode() || version !== compositionEditVersion ||
      JSON.stringify(selection) !== JSON.stringify(currentComposeSelection()) ||
      JSON.stringify(soundtrack.selection) !== JSON.stringify(shortAudio.selection))
    throw new Error("Selection changed during preparation. Render again.");
  if ($("#short-destination-instagram").checked &&
      (soundtrack.duration < 3 || soundtrack.duration >= 60))
    throw new Error("Instagram requires a soundtrack from 3 to under 60 seconds.");
  approvedShortSoundtrack = soundtrack;
  shortCompositionDraft = {timeline, soundtrack: soundtrack.selection, canvas: "1:1"};
  $("#short-composition-summary").textContent =
    `1:1 · ${soundtrack.duration.toFixed(2)} s · ${timeline.clips.length} playback units.`;
}

async function submitShortProduction() {
  if (!publicationReady()) return;
  submissionInProgress = true;
  reviewButton.disabled = true;
  try {
    setStatus("Calculating automatic Short timeline…");
    await prepareDirectShort();
    const preferences = {
      youtube: $("#short-destination-youtube").checked,
      instagram: $("#short-destination-instagram").checked,
      account: $("#short-instagram-account").value,
      caption: $("#short-video-caption").value,
      retain_video: $("#short-retain-rendered-video").checked
    };
    const manifest = {
      destination_approval: {...preferences, approved: true},
      timeline: structuredClone(shortCompositionDraft.timeline),
      publication: {
        title: $("#short-video-title").value.trim(),
        description: preferences.caption,
        playlist_id: youtubePlaylist.value,
        visibility: "public"
      }
    };
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    form.append("soundtrack", approvedShortSoundtrack.blob, "soundtrack.wav");
    taskPanel.hidden = false;
    taskPanel.open = true;
    updateTaskReport("Preparing Short", "Saving the approved square timeline and exact soundtrack.");
    const response = await fetch(`${API}/publishing/short-productions`, {
      method: "POST", headers: headers(), body: form
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || "Short submission failed.");
    if (!/^[0-9a-f]{32}$/.test(result.submission_id)) {
      throw new Error("Invalid production identity returned.");
    }
    const id = result.submission_id;
    localStorage.setItem(`lasu-short-preferences-${id}`, JSON.stringify(preferences));
    activeProductionID = id;
    localStorage.setItem("lasu-active-automation", id);
    await storeRecovery({id, state: "unconfirmed", createdAt: new Date().toISOString()});
    await renderRecoveries();
    const render = await fetch(`${API}/publishing/productions/${id}/render`, {
      method: "POST", headers: headers()
    });
    if (!render.ok) {
      throw new Error(`Render dispatch unconfirmed. Saved production: ${id}`);
    }
    const dispatchResult = await render.json();
    const confirmed = productionDispatchConfirmed(dispatchResult, "render");
    await storeRecovery({id, state: confirmed ? "accepted" : "unconfirmed",
      createdAt: new Date().toISOString()});
    await renderRecoveries();
    reportProductionAccepted(id, confirmed);
  } catch (error) {
    setStatus(error.message);
  } finally {
    submissionInProgress = false;
    reviewButton.disabled = !publicationReady();
  }
}

function publicationReady() {
  return recoveryReady && !submissionInProgress &&
    (shortMode() ? shortPublicationReady() : audioSelectionReady());
}

async function acknowledgeProduction(id) {
  const record = (await readRecoveries()).find(item => item.id === id);
  if (record) await storeRecovery({...record, state: "completed"});
}

async function renderRecoveries() {
  const panel = $("#publication-recoveries");
  const records = (await readRecoveries()).filter(item =>
    item.state !== "completed" && item.state !== "legacy_acknowledged");
  panel.replaceChildren();
  for (const record of records) {
    const row = document.createElement("div");
    const label = document.createElement("p");
    const manifest = record.payload?.manifest || record.payload?.manifests?.[0];
    label.textContent = (manifest?.publication?.title || record.id) +
      " · " + record.state;
    row.append(label);

    if (record.payload && ["unconfirmed", "accepted"].includes(record.state)) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Resume same submission";
      retry.addEventListener("click", async () => {
        if (submissionInProgress) return;
        submissionInProgress = true;
        retry.disabled = true;
        reviewButton.disabled = true;
        try {
          const result = await acceptRecovery(record);
          reportProductionAccepted(record.id, productionDispatchConfirmed(result, "automation"));
        } catch (error) {
          setStatus(error.message + " — Original submission retained.");
        } finally {
          submissionInProgress = false;
          reviewButton.disabled = !publicationReady();
          await renderRecoveries();
        }
      });
      row.append(retry);
    }

    const monitor = document.createElement("button");
    monitor.type = "button";
    monitor.textContent = "Check cloud status";
    monitor.addEventListener("click", async () => {
      if (automationStatusBusy) return;
      activeProductionID = record.id;
      localStorage.setItem("lasu-active-automation", record.id);
      await monitorProduction();
    });
    row.append(monitor);
    panel.append(row);
  }
  if (submissionUnconfirmed) {
    const warning = document.createElement("p");
    warning.textContent = "An older browser submission has no recoverable identity. Its outcome remains unknown; new productions are independent.";
    const release = document.createElement("button");
    release.type = "button";
    release.textContent = "Acknowledge historical notice";
    release.addEventListener("click", async () => {
      if (!confirm("Have you verified the previous publication outcome? This releases only the old browser lock. It does not cancel, retry or publish anything.")) return;
      await storeRecovery({
        id: "legacy-" + newRecoveryID(),
        state: "legacy_acknowledged",
        outcome: "unknown",
        acknowledgedAt: new Date().toISOString(),
        legacy: true
      });
      localStorage.removeItem("lasu-submission-unconfirmed");
      submissionUnconfirmed = false;
      reviewButton.disabled = !publicationReady();
      await renderRecoveries();
      setStatus("Historical notice acknowledged.");
    });
    panel.append(warning, release);
  }
  $("#publication-history").hidden = !panel.childElementCount;
}

async function acceptRecovery(record) {
  const response = await fetch(`${API}/publishing/recoverable-productions`, {
    method: "POST",
    headers: {...headers(), "Content-Type": "application/json"},
    body: JSON.stringify(record.payload)
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(typeof result.detail === "string" ? result.detail :
      `Cloud request failed: ${response.status}`);
  }
  if (result.submission_id !== record.id) {
    throw new Error("Cloud submission identity could not be confirmed.");
  }
  const stage = record.payload.render_only ? "render" : "automation";
  await storeRecovery({...record, state:
    productionDispatchConfirmed(result, stage) ? "accepted" : "unconfirmed"});
  activeProductionID = record.id;
  localStorage.setItem("lasu-active-automation", record.id);
  await renderRecoveries();
  return result;
}


function invalidateReview() {
  reviewedManifestJSON = null;
  submitButton.disabled = true;
  $("#manifest-preview").textContent = "";
}

const reviewInputIds = new Set([
  "audio-batch", "visual-project", "publishing-preset",
  "jazz-refiner-preset", "video-title", "video-description",
  "youtube-channel", "youtube-playlist"
]);

for (const eventName of ["input", "change"]) {
  document.addEventListener(eventName, (event) => {
    if (reviewInputIds.has(event.target.id) ||
        event.target.classList?.contains("audio-track-selection")) {
      invalidateReview();
    }
  });
}
const taskPanel = $("#publish-task-report");
const taskStage = $("#publish-task-stage");
const taskMessage = $("#publish-task-message");
const taskProgress = $("#publish-task-progress");
const taskPercentage = $("#publish-task-percentage");
const taskError = $("#publish-task-error");
const copyErrorButton = $("#copy-publish-error");
let lastPublishError = "";

function updateTaskReport(stage, message, percent = null) {
  taskPanel.hidden = false;
  taskStage.textContent = stage;
  taskMessage.textContent = message;
  const measured = Number.isFinite(percent);
  taskProgress.hidden = !measured;
  taskPercentage.hidden = !measured;
  if (measured) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    taskProgress.value = value;
    taskPercentage.textContent = `Request upload: ${value}%`;
  }
  taskError.hidden = true;
  $("#copy-publish-feedback").textContent = "";
}

function reportSubmissionError(error, phase, httpStatus = null, detail = null) {
  const message = error instanceof Error ? error.message : String(error);
  const diagnostic = {
    operation: "POST /publishing/productions",
    stage: phase,
    http_status: httpStatus,
    error: message,
    server_detail: detail,
    timestamp: new Date().toISOString(),
    page: window.location.pathname,
    stack: error instanceof Error ? error.stack || null : null,
  };
  lastPublishError = JSON.stringify(diagnostic, null, 2);
  updateTaskReport("Error", "Cloud submission failed. Copy the error report for diagnosis.");
  taskError.hidden = false;
  taskPanel.open = true;
}

copyErrorButton.addEventListener("click", async () => {
  if (!lastPublishError) return;
  const feedback = $("#copy-publish-feedback");
  try {
    await navigator.clipboard.writeText(lastPublishError);
    feedback.textContent = "Copied.";
  } catch (_) {
    const input = document.createElement("textarea");
    input.value = lastPublishError;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.left = "-9999px";
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    feedback.textContent = copied ? "Copied." : "Copy unavailable in this browser.";
  }
});

// XMLHttpRequest reports actual request-body bytes; server-side validation has no percentage API.
function submitReviewedManifest(snapshot, onUploadProgress, onStage) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/publishing/productions`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.timeout = 120000;

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        onUploadProgress(100 * event.loaded / event.total);
      }
    });
    xhr.upload.addEventListener("load", () => {
      onStage("Verifying", "Request uploaded. Checking selected cloud assets and saving the manifest.");
    });
    xhr.addEventListener("load", () => {
      let payload;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch (_) {
        const error = new Error(`Unexpected API response (HTTP ${xhr.status}).`);
        error.httpStatus = xhr.status;
        error.serverDetail = xhr.responseText.slice(0, 1500);
        reject(error);
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const detail = payload.detail ?? payload;
        const error = new Error(
          typeof detail === "string" ? detail : `Cloud submission failed (HTTP ${xhr.status}).`
        );
        error.httpStatus = xhr.status;
        error.serverDetail = detail;
        reject(error);
        return;
      }
      resolve(payload);
    });
    for (const [eventName, message] of [
      ["error", "Network error while contacting the production API."],
      ["timeout", "The production API did not respond in time."],
      ["abort", "Cloud submission was interrupted."],
    ]) {
      xhr.addEventListener(eventName, () => reject(new Error(message)));
    }
    xhr.send(snapshot);
  });
}

const status = $("#publish-status");
let batches = [];
let visualAssets = [];
let selectedGifPaths = [];
const gifIdentityNumbers = new Map();

function gifIdentityNumber(path) {
  if (!gifIdentityNumbers.has(path)) {
    gifIdentityNumbers.set(path, Math.max(0, ...gifIdentityNumbers.values()) + 1);
  }
  return gifIdentityNumbers.get(path);
}
let gifGroups = [];
const collapsedGifGroups = new Set();
const groupCycleModes = new Map();
const groupKey = paths => JSON.stringify([...paths].sort());

function orderedVisualUnits() {
  const units = [];
  for (const path of selectedGifPaths) {
    const group = gifGroups.find(group => group.includes(path));
    if (group && group[0] !== path) continue;
    units.push({
      paths: group ? [...group] : [path],
      gif_mode: group
        ? (groupCycleModes.get(groupKey(group)) || "loop")
        : (singleCyclePaths.has(path) ? "single" : "loop")
    });
  }
  return units;
}

function applyVisualUnits(units) {
  groupCycleModes.clear();
  for (const unit of units) {
    if (unit.paths.length > 1) {
      groupCycleModes.set(groupKey(unit.paths), unit.gif_mode);
    } else if (unit.gif_mode === "single") {
      singleCyclePaths.add(unit.paths[0]);
    } else {
      singleCyclePaths.delete(unit.paths[0]);
    }
  }

  gifGroups = units.filter(unit => unit.paths.length > 1)
    .map(unit => [...unit.paths]);
  selectedGifPaths = units.flatMap(unit => unit.paths);
  updateGifSelection();
}

function groupVisualUnits(source, target) {
  const units = orderedVisualUnits();
  if (source === target || !units[source] || !units[target]) return;
  const incoming = units[source];
  const destination = units[target];
  destination.paths.push(...incoming.paths);
  units.splice(source, 1);
  applyVisualUnits(units);
}

let visualCompositionDraft = null;
let shortCompositionDraft = null;
let approvedShortSoundtrack = null;
let composerSoundtrack = null;
let compositionBusy = false;
let compositionEditVersion = 0;
const compositionSelect = $("#saved-visual-composition");
const compositionName = $("#composition-name");
let activeComposition = null;
let compositionRecords = new Map();

function syncCompositionActions() {
  const active = activeComposition?.project === projectSelect.value;
  const ready = !compositionBusy && !!projectSelect.value;
  $("#save-gif-selection").disabled = !ready || !selectedGifPaths.length;
  $("#update-composition").disabled = !ready || !active || !selectedGifPaths.length;
  $("#rename-composition").disabled = !ready || !active;
  $("#remove-composition").disabled = !ready || !active;
  compositionName.disabled = compositionBusy;
}

function editorSnapshot() {
  return {
    mode: $("#publishing-preset").value,
    audio_batch: batchSelect.value,
    jazz_refiner: $("#jazz-refiner-preset").value,
    refinement_intensities: selectedRefinerIntensities(),
    channel: youtubeChannel.value,
    playlist: youtubePlaylist.value,
    title: $("#video-title").value,
    description: $("#video-description").value,
    short_title: $("#short-video-title").value,
    short_caption: $("#short-video-caption").value,
    youtube: $("#short-destination-youtube").checked,
    instagram: $("#short-destination-instagram").checked,
    instagram_account: $("#short-instagram-account").value
  };
}

function editableDraftSnapshot() {
  if (shortMode() && shortAudio.button.disabled) {
    throw new Error("Wait for audio loading to finish.");
  }
  const audio = shortMode() ? shortAudio.selection : null;
  if (audio && (audio.end - audio.start < 0.1 || audio.end - audio.start > 90)) {
    throw new Error("Select between 0.1 and 90 seconds of audio.");
  }
  return {
    ...visualDraftSnapshot(),
    schema_version: 3,
    display_name: compositionName.value.trim(),
    editor: editorSnapshot(),
    timeline: shortMode() ? null : visualDraftSnapshot().timeline,
    short: audio ? {soundtrack_selection: structuredClone(audio)} : null
  };
}

function clearCompositionAudio() {
  shortAudio.setActive(false);
  shortAudio.setActive(shortMode());
}

function restoreEditorFields(editor) {
  const missing = [];
  function select(id, value) {
    const element = $(id);
    element.value = value;
    if (value && element.value !== value) missing.push(id.slice(1));
  }
  select("#audio-batch", editor.audio_batch);
  closeThemeResults();
  select("#jazz-refiner-preset", editor.jazz_refiner);
  refinerIntensityValues.clear();
  for (const [preset, intensity] of Object.entries(editor.refinement_intensities || {})) {
    if ([...jazzPreset.options].some(option => option.value === preset)) {
      refinerIntensityValues.set(preset, intensity);
    } else {
      missing.push("refinement:" + preset);
    }
  }
  updateRefinerIntensitySettings();
  if (!shortMode()) renderAudio();
  select("#youtube-channel", editor.channel);
  refreshPlaylistChoices(editor.playlist);
  select("#youtube-playlist", editor.playlist);
  $("#video-title").value = editor.title;
  $("#video-description").value = editor.description;
  descriptionEdited = true;
  $("#short-video-title").value = editor.short_title;
  $("#short-video-caption").value = editor.short_caption;
  $("#short-destination-youtube").checked = editor.youtube;
  $("#short-destination-instagram").checked = editor.instagram;
  select("#short-instagram-account", editor.instagram_account);
  $("#short-destination-instagram").dispatchEvent(new Event("change"));
  updateDestinationNotice();
  invalidateReview();
  refreshDirectShort();
  return missing;
}

function shortDraftSnapshot() {
  const audio = shortAudio.selection;
  if (!audio || shortAudio.button.disabled) {
    throw new Error("Select a recording and trim before saving a Short composition.");
  }
  if (audio.end - audio.start < 0.1 || audio.end - audio.start > 90) {
    throw new Error("Select between 0.1 and 90 seconds of audio.");
  }
  return {
    ...visualDraftSnapshot(),
    schema_version: 2,
    timeline: null,
    short: {
      soundtrack_selection: structuredClone(audio)
    }
  };
}

function visualDraftSnapshot(visual = null) {
  const paths = visual ? visual.gif_paths : selectedGifPaths;
  const timeline = visual ? visual.timeline : visualCompositionDraft;
  return {
    schema_version: 1,
    project: visual ? visual.project : projectSelect.value,
    gif_paths: [...paths],
    visual_units: structuredClone(visual ? visual.visual_units : orderedVisualUnits()),
    gif_identities: Object.fromEntries(paths.map(path => [path, gifIdentityNumber(path)])),
    timeline: timeline ? {
      schema_version: 1,
      project: timeline.project,
      source_paths: [...timeline.source_paths],
      clips: structuredClone(timeline.clips),
      fade_in_seconds: timeline.fade_in_seconds ?? 0,
      fade_out_seconds: timeline.fade_out_seconds ?? 0
    } : null
  };
}

function publishingTimeline(timeline) {
  return timeline ? {
    ...structuredClone(timeline),
    audio_offset_seconds: 0,
    audio_speed: 1,
    audio_volume: 0.8
  } : null;
}

async function refreshCompositionLibrary(project, version, selected = "") {
  const result = await getJSON(`/publishing/composition-library?${new URLSearchParams({project})}`);
  if (version !== visualLoadVersion || project !== projectSelect.value) return;
  if (result.project !== project || !Array.isArray(result.compositions)) {
    throw new Error("Invalid composition library response.");
  }
  compositionRecords = new Map();
  compositionSelect.replaceChildren(new Option("Start fresh", ""));
  for (const record of result.compositions) {
    if (/^composition_(?:[0-9]{2,6}|[0-9a-f]{32})\.json$/.test(record.name)) {
      compositionRecords.set(record.name, record);
      compositionSelect.add(new Option(record.display_name, record.name));
    }
  }
  compositionSelect.value = selected;
  compositionSelect.disabled = false;
  if (activeComposition?.project !== project || !compositionRecords.has(activeComposition?.name)) {
    activeComposition = null;
    compositionName.value = "";
  }
  syncCompositionActions();
}

async function mutateComposition(payload) {
  const response = await fetch(`${API}/publishing/composition-library`, {
    method: "POST",
    headers: {...headers(), "Content-Type": "application/json"},
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || "Composition operation failed.");
  return result;
}

async function persistVisualComposition(draft, firstOnly) {
  const response = await fetch(`${API}/publishing/compositions`, {
    method: "POST",
    headers: {...headers(), "Content-Type": "application/json"},
    body: JSON.stringify({draft, first_only: firstOnly})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || "Composition save failed.");
  if (!/^composition_[0-9]{2,6}\.json$/.test(result.name)) {
    throw new Error("Invalid composition save response.");
  }
  return result;
}

compositionSelect.addEventListener("change", async () => {
  const project = projectSelect.value;
  const version = visualLoadVersion;
  const editVersion = compositionEditVersion;
  const name = compositionSelect.value;
  const feedback = $("#gif-save-status");
  activeComposition = null;
  compositionName.value = "";
  if (!name) {
    gifIdentityNumbers.clear();
    singleCyclePaths.clear();
    collapsedGifGroups.clear();
    applyVisualUnits([]);
    clearCompositionAudio();
    $("#short-video-title").value = "";
    $("#short-video-caption").value = "";
    $("#video-title").value = "";
    $("#video-description").value = "";
    feedback.textContent = "Fresh composition.";
    syncCompositionActions();
    return;
  }
  compositionBusy = true;
  compositionSelect.disabled = true;
  syncCompositionActions();
  try {
    const result = await getJSON(`/publishing/composition-library/${encodeURIComponent(name)}?${new URLSearchParams({project})}`);
    if (version !== visualLoadVersion || project !== projectSelect.value) return;
    if (editVersion !== compositionEditVersion) throw new Error("Visual selection changed while loading; reopen the composition.");
    const draft = result.draft;
    const available = new Set(visualAssets.map(asset => asset.path));
    if (result.name !== name || draft?.project !== project ||
        !Array.isArray(draft.gif_paths) || !draft.gif_paths.length ||
        draft.gif_paths.some(path => !available.has(path))) {
      throw new Error("Saved composition contains unavailable GIFs; current selection retained.");
    }
    if (![1, 2, 3].includes(draft.schema_version)) {
      throw new Error("Unsupported saved composition version.");
    }

    if (draft.editor) {
      $("#publishing-preset").value = draft.editor.mode;
    } else {
      $("#publishing-preset").value = draft.schema_version === 2 ? "short" : "turbo_long_listen";
    }
    syncShortMode();
    clearCompositionAudio();

    gifIdentityNumbers.clear();
    for (const [path, number] of Object.entries(draft.gif_identities)) {
      gifIdentityNumbers.set(path, number);
    }
    singleCyclePaths.clear();
    collapsedGifGroups.clear();
    applyVisualUnits(draft.visual_units);
    visualCompositionDraft = publishingTimeline(draft.timeline);

    const missing = draft.editor ? restoreEditorFields(draft.editor) : [];
    if (!draft.editor) {
      batchSelect.value = "";
      closeThemeResults();
      jazzPreset.value = "";
      refinerIntensityValues.clear();
      updateRefinerIntensitySettings();
      if (!shortMode()) renderAudio();
      $("#short-video-title").value = "";
      $("#short-video-caption").value = "";
      $("#video-title").value = "";
      $("#video-description").value = "";
    }
    const restoredVersion = compositionEditVersion;
    let audioWarning = "";
    if (draft.short?.soundtrack_selection) {
      feedback.textContent = "Restoring saved recording and trim…";
      try {
        await shortAudio.restoreSelection(draft.short.soundtrack_selection);
      } catch (error) {
        audioWarning = "Audio not restored: " + error.message;
      }
    }
    if (version !== visualLoadVersion || project !== projectSelect.value) return;
    if (restoredVersion !== compositionEditVersion) {
      throw new Error("Selection changed while restoring; reopen the composition.");
    }
    activeComposition = {project, name, generation: result.generation};
    compositionSelect.value = name;
    compositionName.value = result.display_name;
    composerStatus.textContent = "Saved visual playback restored.";
    refreshDirectShort();
    feedback.textContent = [
      "Composition opened.",
      !draft.editor ? "Legacy record: publication settings were not saved." : "",
      draft.schema_version === 1 ? "No audio was saved in this legacy record." : "",
      audioWarning,
      missing.length ? "Unavailable settings: " + missing.join(", ") : ""
    ].filter(Boolean).join(" ");
    if (audioWarning || missing.length) activeComposition = null;
  } catch (error) {
    if (version === visualLoadVersion) {
      compositionSelect.value = "";
      feedback.textContent = error.message;
    }
  } finally {
    compositionBusy = false;
    if (version === visualLoadVersion) compositionSelect.disabled = false;
    syncCompositionActions();
  }
});
const singleCyclePaths = new Set();
let composerWindow = null;
let composerSelection = null;
const composerButton = $("#open-visual-composer");
const composerStage = $("#visual-composer-stage");

const composerStatus = $("#visual-composer-status");

function currentComposeSelection() {
  return { schema_version: 1, project: projectSelect.value,
    visual_units: orderedVisualUnits(),
    ...(shortAudio.active ? {
      mode: "short",
      canvas: "1:1",
      soundtrack_selection: shortAudio.selection
    } : {}),
    assets: selectedGifPaths.map(path => ({
      path, kind: "gif",
      gif_mode: singleCyclePaths.has(path) ? "single" : "loop"
    })) };
}
function invalidateVisualComposition() {
  compositionEditVersion += 1;
  visualCompositionDraft = null;
  shortCompositionDraft = null;
  approvedShortSoundtrack = null;
  if (shortMode()) reviewButton.disabled = true;
  $("#short-composition-summary").textContent =
    "Select audio and GIFs, then render directly.";
  composerSoundtrack = null;
  invalidateReview();
  composerStage.hidden = true;
  if (composerWindow && !composerWindow.closed) composerWindow.close();
  composerWindow = null;
  composerSelection = null;
  composerStatus.textContent = "Visual selection changed; reopen Compose to refine.";
}

function headers() {
  return { Authorization: `Bearer ${token}` };
}

function setStatus(message) {
  status.textContent = message;
}

async function getJSON(path) {
  const response = await fetch(`${API}${path}`, { headers: headers() });
  if (response.status === 401) {
    throw new Error("Device pairing expired. Pair this device in Animation Studio.");
  }
  if (!response.ok) throw new Error(`Cloud request failed (${response.status}).`);
  return response.json();
}

function themeKey(batch) {
  return batch.theme || `untitled:${batch.id}`;
}

function routeLabel(route) {
  return { turbo: "Turbo", sft_lm: "SFT+LM" }[route] || "Unknown model";
}

// Build audience-facing copy from the original story and music prompts; never invent chapter times.
function generatePublicationDescription(model = selectedModel()) {
  const matching = batches.filter(batch => themeKey(batch) === batchSelect.value);
  if (!matching.length) return "";
  const selectedRuns = selectedAudioBatches(model).map(selection => {
    const source = matching.find(batch =>
      batch.id === selection.id && batch.route === selection.route
    );
    return { ...source, tracks: selection.tracks };
  });
  const story = matching.map(batch => batch.story?.trim()).find(Boolean);
  if (model === "sft_lm") return story || "";
  const descriptions = selectedRuns.flatMap((batch) =>
    batch.tracks.map((track) => batch.music_prompts?.[track.name]?.trim()).filter(Boolean)
  );
  // Use only the shared instrumental palette; individual prompts are production data.
  const palette = descriptions.map((prompt) =>
    prompt.split(/\.\s+/)[1]?.trim()
  ).filter(Boolean);
  const sharedPalette = palette.length && palette.every((item) => item === palette[0])
    ? palette[0].replace(/[.\s]+$/, "")
    : "";
  const musicDescription = sharedPalette
    ? `Instrumental music featuring ${sharedPalette.charAt(0).toLowerCase()}${sharedPalette.slice(1)}.`
    : "";

  const lines = [
    "For a good day | Story-Based Background Music",
    "Mood Regulation • Long Listening",
    "",
    ...(story ? [story, ""] : []),
    ...(musicDescription ? [musicDescription, ""] : []),
    "Base model generation + sound programming by Mushroom House Studio.",
    "",
    "Made at Mushroom House 🍄 Studio.",
  ];
  return lines.join("\n");
}


function publicationSourceWarnings() {
  const runs = batches.filter(batch => themeKey(batch) === batchSelect.value);
  return runs.length && !runs.some(batch => batch.story?.trim())
    ? ["Original batch story unavailable from the audio API."]
    : [];
}

// Public destination options are verified metadata; uploading additionally requires matching channel OAuth.
let youtubeCatalog = null;
const youtubeChannel = $("#youtube-channel");
const youtubePlaylist = $("#youtube-playlist");
const DEFAULT_CHANNEL = "UCLgSpraIniX8rbDhGYWHIMA";
const DEFAULT_PLAYLISTS = {
  turbo: "PLM6FxJNIFPis",
  sft_lm: "PLbrELMMTlxxM",
};
function chosenPlaylist() {
  return youtubeCatalog?.channels
    .find((channel) => channel.id === youtubeChannel.value)?.playlists
    .find((playlist) => playlist.id === youtubePlaylist.value);
}
function refreshPlaylistChoices(preferred = "") {
  const channel = youtubeCatalog?.channels.find((item) => item.id === youtubeChannel.value);
  youtubePlaylist.replaceChildren(new Option("Choose a playlist", ""));
  const automationIds = new Set([
    ...Object.values(DEFAULT_PLAYLISTS),
    "PLe1fPK7uhpZ4", // Flicker in wander
  ]);
  const availablePlaylists = (channel?.playlists || [])
    .filter(playlist => channel.id === DEFAULT_CHANNEL && automationIds.has(playlist.id));
  for (const playlist of availablePlaylists) {
    youtubePlaylist.add(new Option(playlist.title, playlist.id));
  }
  const model = $("#publishing-preset").value === "sft_lm_review" ? "sft_lm" : "turbo";
  const requested = preferred || (channel?.id === DEFAULT_CHANNEL ? DEFAULT_PLAYLISTS[model] : "");
  youtubePlaylist.value = availablePlaylists.some((item) => item.id === requested) ? requested : "";
  updateDestinationNotice();
  updateSequentialSummary();
}
function updateDestinationNotice() {
  const channel = youtubeCatalog?.channels.find((item) => item.id === youtubeChannel.value);
  const playlist = chosenPlaylist();
  const supported = channel?.id === DEFAULT_CHANNEL;
  $("#youtube-destination-summary").textContent = [channel?.title, playlist?.title].filter(Boolean).join(" · ") || "Choose destination";
  $("#publication-destination").textContent = !channel
    ? "Choose a YouTube channel and playlist."
    : !supported
      ? `${channel.title}: channel verified; cloud publishing authorization not yet connected.`
      : playlist
        ? `Destination: ${channel.title} · Playlist: ${playlist.title}`
        : "Choose a playlist.";
}
async function loadYoutubeDestinations() {
  const response = await fetch("./youtube_destinations.json?v=youtube-choices-04", { cache: "no-store" });
  if (!response.ok) throw new Error("YouTube destination catalog unavailable.");
  const catalog = await response.json();
  if (catalog.schema_version !== 1 || !Array.isArray(catalog.channels)) {
    throw new Error("Invalid YouTube destination catalog.");
  }
  youtubeCatalog = catalog;
  youtubeChannel.replaceChildren(new Option("Choose a channel", ""));
  for (const channel of catalog.channels) {
    youtubeChannel.add(new Option(channel.title, channel.id));
  }
  youtubeChannel.value = DEFAULT_CHANNEL;
  refreshPlaylistChoices();
}
youtubeChannel.addEventListener("change", () => {
  refreshPlaylistChoices();
  invalidateReview();
});
youtubePlaylist.addEventListener("change", () => {
  updateDestinationNotice();
  invalidateReview();
});

let descriptionEdited = false;
function refreshPublicationDescription(force = false) {
  invalidateReview();
  if (descriptionEdited && !force) return;
  const sft = $("#publishing-preset").value === "sft_lm_review";
  updateDestinationNotice();
  $("#video-description").value = generatePublicationDescription();
  const warnings = publicationSourceWarnings();
  $("#description-note").textContent = warnings.length
    ? `Missing source data: ${warnings.join(" ")} Edit the draft before publication.`
    : sft
      ? "Description contains only the original batch story."
      : "Draft uses original batch story and music prompts. Edit before publication; verified chapter timestamps are added after composition.";
  descriptionEdited = false;
}

$("#video-description").addEventListener("input", () => { descriptionEdited = true; });
$("#regenerate-description").addEventListener("click", () => refreshPublicationDescription(true));


function bothMode() {
  return $("#publishing-preset").value === "both";
}

function selectedModel() {
  return $("#publishing-preset").value === "sft_lm_review"
    ? "sft_lm" : "turbo";
}

function selectedAudioBatches(route = bothMode() ? null : selectedModel()) {
  return batches
    .filter(batch => themeKey(batch) === batchSelect.value)
    .filter(batch => route
      ? batch.route === route
      : ["turbo", "sft_lm"].includes(batch.route))
    .map(batch => ({
      id: batch.id,
      route: batch.route,
      tracks: batch.tracks
        .filter(track => track.name !== "track_01_batch_story")
        .map(track => ({
          name: track.name,
          recordings: track.recordings.map(recording => recording.path)
        }))
        .filter(track => track.recordings.length)
    }))
    .filter(batch => batch.tracks.length);
}

function recordingCount(route) {
  return selectedAudioBatches(route).reduce(
    (sum, batch) => sum + batch.tracks.reduce(
      (total, track) => total + track.recordings.length, 0
    ), 0
  );
}

function trackCount(route) {
  return new Set(selectedAudioBatches(route)
    .flatMap(batch => batch.tracks.map(track => track.name))).size;
}

function audioSelectionReady() {
  if (shortMode()) return false;
  return bothMode()
    ? trackCount("turbo") >= 3 && trackCount("sft_lm") >= 3
    : trackCount(selectedModel()) >= 3;
}

function selectedMoodLab() {
  return /^shuffle_lab(01|02|03|04)$/.exec(jazzPreset.value)?.[1] || null;
}

const refinerIntensityValues = new Map();

function selectedRefinerOptions() {
  const lab = selectedMoodLab();
  return lab
    ? Array.from(jazzPreset.options).filter(option => option.value.startsWith(`lab${lab}_`))
    : Array.from(jazzPreset.selectedOptions).filter(option => option.value);
}

function selectedRefinerIntensities() {
  return Object.fromEntries(selectedRefinerOptions().map(option =>
    [option.value, refinerIntensityValues.get(option.value) ?? 100]));
}

function updateRefinerIntensitySettings() {
  const box = $("#refiner-intensity-settings");
  const container = $("#refiner-intensity-sliders");
  const options = selectedRefinerOptions();
  box.hidden = !options.length;
  container.replaceChildren();
  for (const option of options) {
    const row = document.createElement("label");
    row.className = "refiner-intensity-row";
    const caption = document.createElement("span");
    caption.textContent = option.textContent.trim();
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "50";
    slider.max = "200";
    slider.step = "5";
    slider.value = String(refinerIntensityValues.get(option.value) ?? 100);
    slider.setAttribute("aria-label", `${caption.textContent} intensity`);
    const value = document.createElement("output");
    value.textContent = `${slider.value}%`;
    slider.addEventListener("input", () => {
      refinerIntensityValues.set(option.value, Number(slider.value));
      value.textContent = `${slider.value}%`;
      invalidateReview();
    });
    row.append(caption, slider, value);
    container.append(row);
  }
}

function chapterRefinements(tracks) {
  const lab = selectedMoodLab();
  if (!lab) return Object.fromEntries(jazzPreset.value
    ? tracks.flatMap(track => track.recordings.map(path => [path, jazzPreset.value]))
    : []);
  const presets = Array.from(jazzPreset.options)
    .map(option => option.value)
    .filter(value => value.startsWith(`lab${lab}_`));
  if (presets.length < 2) throw new Error("Mood Lab presets unavailable.");
  const assignments = new Map();
  let pool = [];
  let previous = null;
  for (const name of [...new Set(tracks.map(track => track.name))].sort()) {
    if (!pool.length) pool = [...presets];
    const candidates = pool.filter(preset => preset !== previous);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    pool.splice(pool.indexOf(chosen), 1);
    assignments.set(name, chosen);
    previous = chosen;
  }
  return Object.fromEntries(tracks.flatMap(track =>
    track.recordings.map(path => [path, assignments.get(track.name)])));
}

function refinementTitle(base) {
  const title = base.trim();
  if (!title || !jazzPreset.value || selectedMoodLab()) return title;
  const label = jazzPreset.selectedOptions[0]?.textContent.trim();
  if (!label) throw new Error("Selected refinement name is unavailable.");
  const suffix = ` · ${label}`;
  return title.endsWith(suffix) ? title : title + suffix;
}

function batchThemeTitle() {
  const theme = batches.find(batch =>
    themeKey(batch) === batchSelect.value)?.theme || "";
  return theme.replaceAll("_", " ");
}

function defaultPlaylist(route) {
  return youtubeCatalog?.channels
    .find(channel => channel.id === DEFAULT_CHANNEL)?.playlists
    .find(playlist => playlist.id === DEFAULT_PLAYLISTS[route]);
}

function updateSequentialSummary() {
  const both = bothMode();
  const summary = $("#sequential-publication-summary");

  $("#publication-title-label").textContent = both
    ? "Turbo video title" : "Video title";
  youtubePlaylist.disabled = both;
  summary.hidden = !both;

  if (both) {
    summary.textContent =
      `1. Turbo → ${defaultPlaylist("turbo")?.title || "Default playlist unavailable"} · ` +
      `2. SFT+LM → ${defaultPlaylist("sft_lm")?.title || "Default playlist unavailable"} · ` +
      `SFT+LM title: ${refinementTitle(batchThemeTitle()) || "Choose a batch theme"}`;
  }
}

function updateAudioCount() {
  const summary = $("#selected-audio-count");
  if (!summary) return;

  summary.textContent = batchSelect.value && !audioSelectionReady()
    ? "At least three musical tracks required per publication."
    : "";
  summary.hidden = !summary.textContent;
}

function renderAudio() {
  invalidateReview();
  if (shortMode()) {
    reviewButton.disabled = true;
    return;
  }
  audioContainer.replaceChildren();

  const summary = document.createElement("p");
  summary.id = "selected-audio-count";
  audioContainer.append(summary);

  updateAudioCount();
  updateSequentialSummary();
  reviewButton.disabled = !publicationReady();
  refreshPublicationDescription();
}

// Searchable story-theme selector; retain the canonical select for existing consumers.
const themePicker = document.createElement("div");
themePicker.className = "theme-picker";
batchSelect.before(themePicker);
batchSelect.hidden = true;

const themeSearch = document.createElement("input");
themeSearch.id = "theme-search";
themeSearch.type = "search";
themeSearch.placeholder = "Story theme…";
themeSearch.autocomplete = "off";
themeSearch.className = "theme-search";
themeSearch.disabled = true;
themeSearch.setAttribute("role", "combobox");
themeSearch.setAttribute("aria-autocomplete", "list");
themeSearch.setAttribute("aria-expanded", "false");
themeSearch.setAttribute("aria-controls", "theme-results");

const themeResults = document.createElement("div");
themeResults.id = "theme-results";
themeResults.className = "theme-results";
themeResults.setAttribute("role", "listbox");
themeResults.setAttribute("aria-label", "Available story themes");
themeResults.hidden = true;

const themeSearchStatus = document.createElement("small");
themeSearchStatus.setAttribute("role", "status");
themePicker.append(themeSearch, themeResults, themeSearchStatus);

let themeCatalog = [];
let themeMatches = [];
let activeThemeIndex = -1;

function selectedThemeLabel() {
  return themeCatalog.find(item => item.key === batchSelect.value)?.name || "";
}

function closeThemeResults() {
  themeResults.hidden = true;
  themeSearch.setAttribute("aria-expanded", "false");
  themeSearch.removeAttribute("aria-activedescendant");
  activeThemeIndex = -1;
  themeSearch.value = selectedThemeLabel();
}

function selectTheme(key) {
  const previous = batchSelect.value;
  batchSelect.value = key;
  closeThemeResults();
  if (previous !== batchSelect.value) {
    batchSelect.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function highlightTheme(index) {
  activeThemeIndex = index;
  const options = [...themeResults.querySelectorAll('[role="option"]')];
  options.forEach((option, i) => {
    option.classList.toggle("theme-active", i === index);
  });
  const active = options[index];
  if (active) {
    themeSearch.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  } else {
    themeSearch.removeAttribute("aria-activedescendant");
  }
}

function showThemeResults(query = "") {
  const keywords = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  themeMatches = themeCatalog.filter(item =>
    keywords.every(word => item.searchable.includes(word))
  );
  themeResults.replaceChildren();
  themeMatches.forEach((item, index) => {
    const option = document.createElement("div");
    option.id = `theme-option-${index}`;
    option.className = "theme-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(item.key === batchSelect.value));
    option.textContent = item.name;
    option.addEventListener("mousedown", event => event.preventDefault());
    option.addEventListener("click", () => selectTheme(item.key));
    themeResults.append(option);
  });
  if (!themeMatches.length) {
    const empty = document.createElement("div");
    empty.className = "theme-empty";
    empty.textContent = "No matching themes";
    themeResults.append(empty);
  }
  themeResults.hidden = false;
  themeSearch.setAttribute("aria-expanded", "true");
  themeSearchStatus.textContent = `${themeMatches.length} of ${themeCatalog.length} themes`;
  highlightTheme(-1);
}

function renderThemeOptions() {
  const previous = batchSelect.value;
  const themes = new Map();
  for (const batch of batches) {
    const key = themeKey(batch);
    if (!themes.has(key)) themes.set(key, batch);
  }
  themeCatalog = [...themes.entries()].sort(
    (a, b) => a[0].localeCompare(b[0])
  ).map(([key, batch]) => {
    const name = batch.theme
      ? batch.theme.replaceAll("_", " ")
      : `Untitled batch · ${batch.id.replace("studio_batch_", "").slice(0, 8)}`;
    return { key, name, searchable: `${name} ${key}`.toLowerCase() };
  });
  batchSelect.replaceChildren(new Option("Choose a story theme", ""));
  themeCatalog.forEach(item => batchSelect.add(new Option(item.name, item.key)));
  batchSelect.value = themeCatalog.some(item => item.key === previous) ? previous : "";
  batchSelect.disabled = !themeCatalog.length;
  themeSearch.disabled = !themeCatalog.length;
  themeSearchStatus.textContent = `${themeCatalog.length} themes`;
  closeThemeResults();
}

themeSearch.addEventListener("focus", () => {
  themeSearch.select();
  showThemeResults();
});
themeSearch.addEventListener("click", () => {
  if (themeResults.hidden) showThemeResults();
});
themeSearch.addEventListener("input", () => {
  if (batchSelect.value && themeSearch.value !== selectedThemeLabel()) {
    batchSelect.value = "";
    batchSelect.dispatchEvent(new Event("change", { bubbles: true }));
  }
  showThemeResults(themeSearch.value);
});
themeSearch.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeThemeResults();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (themeResults.hidden) showThemeResults();
    if (!themeMatches.length) return;
    const next = activeThemeIndex < 0
      ? (event.key === "ArrowDown" ? 0 : themeMatches.length - 1)
      : (activeThemeIndex + (event.key === "ArrowDown" ? 1 : -1)
         + themeMatches.length) % themeMatches.length;
    highlightTheme(next);
  } else if (event.key === "Enter" && !themeResults.hidden) {
    event.preventDefault();
    const item = themeMatches[activeThemeIndex] ||
      (themeMatches.length === 1 ? themeMatches[0] : null);
    if (item) selectTheme(item.key);
  } else if (event.key === "Tab") {
    closeThemeResults();
  }
});
document.addEventListener("pointerdown", event => {
  if (!themePicker.contains(event.target)) closeThemeResults();
});
themePicker.addEventListener("focusout", event => {
  if (!themePicker.contains(event.relatedTarget) &&
      !themeResults.matches(":hover")) closeThemeResults();
});

async function loadAudio() {
  const result = await getJSON("/audio/batches");
  batches = result.batches;
  renderThemeOptions();

  if (batches.length) {
    renderAudio();
  } else {
    audioContainer.textContent = "No audio recordings are currently available in the GitHub archive.";
  }
}

// Display private visual objects using the Cloud Library's authenticated preview method.
let visualPreviewUrls = [];
let visualLoadVersion = 0;

function clearVisualPreviews() {
  visualLoadVersion += 1;
  for (const url of visualPreviewUrls) URL.revokeObjectURL(url);
  visualPreviewUrls = [];
  visualContainer.replaceChildren();
}

function visualAssetParams(asset, project) {
  const name = asset.path.split("/").pop();
  const match = /^([0-9a-f]{64})\.(png|jpg|gif|mp4)$/.exec(name);
  if (!match) throw new Error("Invalid stored visual asset name.");
  return new URLSearchParams({
    project, kind: asset.kind, digest: match[1], extension: match[2]
  });
}

function renderGifOrder() {
  const list = $("#visual-order");
  list.replaceChildren();
  const units = orderedVisualUnits();

  function thumbnail(path) {
    const image = document.createElement("img");
    image.className = "publish-playback-thumbnail";
    image.alt = `GIF ${gifIdentityNumber(path)} preview`;
    image.loading = "lazy";
    image.dataset.previewPath = path;
    const source = Array.from(visualContainer.querySelectorAll(".publish-visual-card"))
      .find(card => card.dataset.path === path)?.querySelector("img");
    if (source?.getAttribute("src")) image.src = source.getAttribute("src");
    return image;
  }

  $("#visual-order-count").textContent =
    `${selectedGifPaths.length} GIF(s) · ${units.length} playback unit(s)`;

  function button(text, label, action, disabled = false) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = text;
    node.setAttribute("aria-label", label);
    node.disabled = disabled;
    node.addEventListener("click", action);
    return node;
  }

  units.forEach((unit, index) => {
    const path = unit.paths[0];
    const grouped = unit.paths.length > 1;
    const item = document.createElement("li");
    item.className = "publish-ordered-gif";
    item.draggable = true;
    item.title = "Drag onto another playback unit to group them";
    item.addEventListener("dragstart", event => {
      event.dataTransfer.setData("application/x-lasu-visual-unit", String(index));
      event.dataTransfer.effectAllowed = "move";
    });
    item.addEventListener("dragover", event => {
      if (!event.dataTransfer.types.includes("application/x-lasu-visual-unit")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      item.style.outline = "2px dashed currentColor";
    });
    item.addEventListener("dragleave", () => { item.style.outline = ""; });
    item.addEventListener("drop", event => {
      event.preventDefault();
      item.style.outline = "";
      const value = event.dataTransfer.getData("application/x-lasu-visual-unit");
      if (/^[0-9]+$/.test(value)) groupVisualUnits(Number(value), index);
    });

    const number = document.createElement("strong");
    number.className = "publish-order-number";
    number.textContent = grouped ? "G" : String(gifIdentityNumber(path));
    number.title = grouped ? "GIF group" : "Stable GIF identity";
    if (shortMode()) {
      number.textContent = String(index + 1);
      number.title = "Playback position";
    }
    const name = document.createElement("span");
    name.className = "publish-order-label";
    if (grouped) item.classList.add("publish-group-unit");
    name.textContent = grouped
      ? `Group · GIFs ${unit.paths.map(gifIdentityNumber).join(", ")}`
      : `${path.split("/").pop().slice(0, 12)}…`;
    name.title = unit.paths.join("\\n");

    const cycle = button(unit.gif_mode === "single" ? "↻ 1×" : "↻ Loop",
      "Toggle playback cycle", () => {
        if (grouped) {
          groupCycleModes.set(groupKey(unit.paths),
            unit.gif_mode === "single" ? "loop" : "single");
        } else if (singleCyclePaths.has(path)) {
          singleCyclePaths.delete(path);
        } else {
          singleCyclePaths.add(path);
        }
        updateGifSelection();
      });
    cycle.className = "publish-cycle-toggle";
    cycle.setAttribute("aria-pressed", String(unit.gif_mode === "single"));

    function move(to) {
      const [moved] = units.splice(index, 1);
      units.splice(to, 0, moved);
      applyVisualUnits(units);
    }

    item.append(number);
    if (!grouped) item.append(thumbnail(path));
    item.append(name, cycle,
      button("↑", "Move playback unit earlier", () => move(index - 1), index === 0),
      button("↓", "Move playback unit later", () => move(index + 1), index === units.length - 1),
      button("×", "Remove playback unit", () => {
        units.splice(index, 1);
        applyVisualUnits(units);
      }));

    // Button alternative to dragging, including touch and keyboard use.
    if (index > 0) {
      item.append(button("Group ↑", "Group with previous playback unit",
        () => groupVisualUnits(index, index - 1)));
    }

    if (grouped) {
      const collapsed = collapsedGifGroups.has(path);
      item.append(
        button(collapsed ? "Expand" : "Collapse", "Toggle group members", () => {
          if (collapsed) collapsedGifGroups.delete(path);
          else collapsedGifGroups.add(path);
          renderGifOrder();
        }),
        button("Ungroup", "Restore individual GIFs", () => {
          units.splice(index, 1, ...unit.paths.map(member => ({
            paths: [member],
            gif_mode: singleCyclePaths.has(member) ? "single" : "loop"
          })));
          applyVisualUnits(units);
        })
      );
      if (collapsed) {
        const strip = document.createElement("div");
        strip.className = "publish-group-preview-strip";
        for (const member of unit.paths) strip.append(thumbnail(member));
        item.append(strip);
      }
      if (!collapsed) {
        const members = document.createElement("ol");
        members.style.gridColumn = "1 / -1";
        members.style.flexBasis = "100%";
        unit.paths.forEach((member, position) => {
          const row = document.createElement("li");
          const label = document.createElement("span");
          const identity = document.createElement("strong");
          identity.className = "publish-order-number";
          identity.textContent = String(gifIdentityNumber(member));
          label.textContent = `${member.split("/").pop().slice(0, 12)}… · 1 cycle`;
          label.title = member;
          function moveMember(to) {
            const [moved] = unit.paths.splice(position, 1);
            unit.paths.splice(to, 0, moved);
            applyVisualUnits(units);
          }
          row.append(identity, thumbnail(member), label,
            button("↑", "Move group member earlier",
              () => moveMember(position - 1), position === 0),
            button("↓", "Move group member later",
              () => moveMember(position + 1), position === unit.paths.length - 1));
          members.append(row);
        });
        item.append(members);
      }
    }
    list.append(item);
  });
}

function updateGifSelection() {
  // Assign identities before rendering; playback order never renumbers a GIF.
  selectedGifPaths.forEach(gifIdentityNumber);
  const retainedModes = new Map();
  gifGroups = gifGroups.map(group => {
    const retained = group.filter(path => selectedGifPaths.includes(path));
    if (retained.length > 1) {
      retainedModes.set(groupKey(retained),
        groupCycleModes.get(groupKey(group)) || "loop");
    }
    return retained;
  }).filter(group => group.length > 1);
  groupCycleModes.clear();
  for (const [key, mode] of retainedModes) groupCycleModes.set(key, mode);

  for (const path of singleCyclePaths) {
    if (!selectedGifPaths.includes(path)) singleCyclePaths.delete(path);
  }
  invalidateReview();
  invalidateVisualComposition();
  for (const card of visualContainer.querySelectorAll(".publish-visual-card")) {
    const index = selectedGifPaths.indexOf(card.dataset.path);
    const chosen = index >= 0;
    card.classList.toggle("selected", chosen);
    card.hidden = false;
    card.querySelector('input[type="checkbox"]').checked = chosen;
    card.querySelector(".publish-card-order").textContent =
      chosen ? String(gifIdentityNumber(card.dataset.path)) : "";
  }
  const availableCount = visualContainer.querySelector(".publish-available-count");
  if (availableCount) availableCount.textContent =
    `${visualAssets.length - selectedGifPaths.length} GIF(s) available to add`;
  renderGifOrder();
  syncCompositionActions();
  composerButton.disabled = selectedGifPaths.length === 0;
  refreshDirectShort();
}

async function loadVisuals() {
  compositionSelect.disabled = true;
  compositionSelect.replaceChildren(new Option("Start fresh", ""));
  $("#gif-save-status").textContent = "";
  clearVisualPreviews();
  visualAssets = [];
  selectedGifPaths = [];
  gifIdentityNumbers.clear();
  gifGroups = [];
  collapsedGifGroups.clear();
  groupCycleModes.clear();
  singleCyclePaths.clear();
  updateGifSelection();
  const project = projectSelect.value;
  if (!project) return;
  const version = visualLoadVersion;
  const result = await getJSON(`/assets?${new URLSearchParams({ project })}`);
  if (version !== visualLoadVersion) return;

  // The first GIF composer accepts GIFs, not spritesheets or MP4s.
  visualAssets = result.assets.filter((asset) => asset.kind === "gif");
  refreshCompositionLibrary(project, version).catch(error => {
    if (version === visualLoadVersion) $("#gif-save-status").textContent = error.message;
  });

  const summary = document.createElement("p");
  summary.className = "publish-available-count";
  summary.textContent = `${visualAssets.length} GIF(s) available to add`;
  visualContainer.append(summary);

  const grid = document.createElement("div");
  grid.className = "library-grid publish-visual-grid";
  visualContainer.append(grid);

  for (const asset of visualAssets) {
    const card = document.createElement("label");
    card.className = "library-card publish-visual-card";
    card.dataset.path = asset.path;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.setAttribute(
      "aria-label", `Select GIF ${asset.path.split("/").pop()}`
    );
    checkbox.addEventListener("change", () => {
      if (checkbox.checked && !selectedGifPaths.includes(asset.path)) {
        selectedGifPaths.push(asset.path);
      } else if (!checkbox.checked) {
        selectedGifPaths = selectedGifPaths.filter((path) => path !== asset.path);
      }
      updateGifSelection();
    });
    card.append(checkbox);

    const badge = document.createElement("span");
    badge.className = "publish-card-order";
    badge.setAttribute("aria-hidden", "true");
    card.append(badge);

    const media = document.createElement("img");
    media.alt = "Animated GIF preview";
    media.loading = "lazy";
    card.append(media);

    const caption = document.createElement("span");
    caption.className = "caption";
    caption.textContent = `GIF · ${asset.path.split("/").pop().slice(0, 12)}… · ${(asset.size / 1024).toFixed(0)} KB`;
    card.append(caption);
    grid.append(card);
  }

  // Reuse Cloud Library's authenticated private media loading.
  for (const asset of visualAssets) {
    if (version !== visualLoadVersion) return;
    const card = Array.from(grid.children).find(
      (item) => item.dataset.path === asset.path
    );
    if (!card) continue;
    try {
      const response = await fetch(
        `${API}/assets/file?${visualAssetParams(asset, project)}`,
        { headers: headers() }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (version !== visualLoadVersion) return;
      const url = URL.createObjectURL(blob);
      visualPreviewUrls.push(url);
      card.querySelector("img").src = url;
      for (const image of document.querySelectorAll("#visual-order [data-preview-path]")) {
        if (image.dataset.previewPath === asset.path) image.src = url;
      }
    } catch (_) {
      if (version !== visualLoadVersion) return;
      card.querySelector(".caption").textContent += " · Preview unavailable";
    }
  }
}


const visualPicker = $("#visual-project-picker");
const visualSearch = $("#visual-project-search");
const visualResults = $("#visual-project-results");
const visualSearchStatus = $("#visual-project-search-status");
let visualProjectCatalog = [];
let visualProjectMatches = [];
let activeVisualProjectIndex = -1;
let selectedImageProject = "cover_image";

function selectedVisualProjectKey() {
  return visualSourceMode.value === "cover"
    ? `cover:${selectedImageProject}` : `gif:${projectSelect.value}`;
}

function closeVisualProjectResults() {
  visualResults.hidden = true;
  visualSearch.setAttribute("aria-expanded", "false");
  visualSearch.removeAttribute("aria-activedescendant");
  activeVisualProjectIndex = -1;
  visualSearch.value = visualProjectCatalog.find(
    item => item.key === selectedVisualProjectKey()
  )?.name || "";
  visualSearchStatus.textContent = `${visualProjectCatalog.length} projects`;
}

function highlightVisualProject(index) {
  activeVisualProjectIndex = index;
  const options = [...visualResults.querySelectorAll('[role="option"]')];
  options.forEach((option, i) =>
    option.classList.toggle("theme-active", i === index));
  if (options[index]) {
    visualSearch.setAttribute("aria-activedescendant", options[index].id);
    options[index].scrollIntoView({block: "nearest"});
  } else {
    visualSearch.removeAttribute("aria-activedescendant");
  }
}

async function selectVisualProject(item) {
  if (item.key === selectedVisualProjectKey()) {
    closeVisualProjectResults();
    return;
  }
  clearCoverImage();
  if (item.kind === "cover") {
    selectedImageProject = item.project;
    projectSelect.value = "";
    visualSourceMode.value = "cover";
    visualSourceMode.dispatchEvent(new Event("change"));
    localStorage.setItem("lasu-last-visual-project", item.key);
    closeVisualProjectResults();
    await loadVisuals();
  } else {
    projectSelect.value = item.project;
    localStorage.setItem("lasu-last-visual-project", item.key);
    projectSelect.dispatchEvent(new Event("change", {bubbles: true}));
    closeVisualProjectResults();
  }
}

function showVisualProjectResults(query = "") {
  const keywords = query.toLowerCase().trim().split(/\\s+/).filter(Boolean);
  visualProjectMatches = visualProjectCatalog.filter(item =>
    keywords.every(word => item.searchable.includes(word)));
  visualResults.replaceChildren();
  visualProjectMatches.forEach((item, index) => {
    const option = document.createElement("div");
    option.id = `visual-project-option-${index}`;
    option.className = "theme-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(item.key === selectedVisualProjectKey()));
    option.textContent = item.name + (item.key === "cover:cover_image" ? "" : item.kind === "cover" ? " · Image" : " · Animation");
    option.addEventListener("mousedown", event => event.preventDefault());
    option.addEventListener("click", () =>
      selectVisualProject(item).catch(error => setStatus(error.message)));
    visualResults.append(option);
  });
  if (!visualProjectMatches.length) {
    const empty = document.createElement("div");
    empty.className = "theme-empty";
    empty.textContent = "No matching projects";
    visualResults.append(empty);
  }
  visualResults.hidden = false;
  visualSearch.setAttribute("aria-expanded", "true");
  visualSearchStatus.textContent =
    `${visualProjectMatches.length} of ${visualProjectCatalog.length} projects`;
  highlightVisualProject(-1);
}

visualSearch.addEventListener("focus", () => {
  visualSearch.select();
  showVisualProjectResults();
});
visualSearch.addEventListener("click", () => {
  if (visualResults.hidden) showVisualProjectResults();
});
visualSearch.addEventListener("input", () =>
  showVisualProjectResults(visualSearch.value));
visualSearch.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeVisualProjectResults();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (visualResults.hidden) showVisualProjectResults();
    const count = visualProjectMatches.length;
    if (!count) return;
    const direction = event.key === "ArrowDown" ? 1 : -1;
    highlightVisualProject(activeVisualProjectIndex < 0
      ? (direction === 1 ? 0 : count - 1)
      : (activeVisualProjectIndex + direction + count) % count);
  } else if (event.key === "Enter" && !visualResults.hidden) {
    event.preventDefault();
    const item = visualProjectMatches[activeVisualProjectIndex] ||
      (visualProjectMatches.length === 1 ? visualProjectMatches[0] : null);
    if (item) selectVisualProject(item).catch(error => setStatus(error.message));
  } else if (event.key === "Tab") {
    closeVisualProjectResults();
  }
});
document.addEventListener("pointerdown", event => {
  if (!visualPicker.contains(event.target)) closeVisualProjectResults();
});
visualPicker.addEventListener("focusout", event => {
  if (!visualPicker.contains(event.relatedTarget) &&
      !visualResults.matches(":hover")) closeVisualProjectResults();
});

async function loadProjects() {
  const result = await getJSON("/projects");
  await loadLibraryCovers();
  projectSelect.replaceChildren(new Option("", ""));
  for (const project of result.projects) {
    projectSelect.add(new Option(project.name, project.name));
  }
  projectSelect.disabled = !result.projects.length;
  visualProjectCatalog = [
    {key: "cover:cover_image", kind: "cover", project: "cover_image",
     name: "cover_image", searchable: "cover_image cover image historical story theme"},
    ...[...new Set(libraryCoverEntries
      .filter(entry => entry.path.startsWith("images/Lasu_images/"))
      .map(entry => entry.path.split("/")[2]))].map(project => ({
        key: `cover:${project}`, kind: "cover", project,
        name: project,
        searchable: `${project} ${project.replaceAll("_", " ")} image still`.toLowerCase()
    })),
    ...result.projects.map(project => ({
      key: `gif:${project.name}`, kind: "gif", project: project.name,
      name: project.name,
      searchable: `${project.name} ${project.name.replaceAll("_", " ")} animation gif`.toLowerCase()
    }))
  ].sort((a, b) => a.name.localeCompare(b.name));
  visualSearch.disabled = false;
  const last = localStorage.getItem("lasu-last-visual-project") ||
    `gif:${localStorage.getItem("lasu-last-project") || ""}`;
  const initial = visualProjectCatalog.find(item => item.key === last) ||
    visualProjectCatalog.find(item => item.kind === "gif") ||
    visualProjectCatalog[0];
  if (initial.kind === "cover") {
    await selectVisualProject(initial);
  } else {
    projectSelect.value = initial.project;
    closeVisualProjectResults();
    await loadVisuals();
  }
}

// Independent visual source selection; never modify the selected GIF order.
const visualSourceMode = $("#visual-source-mode");
const coverPreview = $("#cover-image-preview");
const coverStatus = $("#cover-image-status");
const removeCoverButton = $("#remove-cover-image");
const LIBRARY_COVER_BASE =
  "https://raw.githubusercontent.com/asopozala-prog/mushroom-lasu-visual-library/main/";
const libraryCoverStatus = $("#library-cover-status");
const libraryCoverImages = $("#library-cover-images");
let libraryCoverEntries = [];
let libraryCoverLoaded = false;
let libraryCoverLoading = false;
let libraryCoverPending = false;

function validLibraryCoverPath(path) {
  return typeof path === "string" &&
    (
      /^images\/Lasu_images\/[a-z0-9][a-z0-9_-]{0,79}\/[0-9a-f]{64}\.(png|jpg|webp)$/.test(path) ||
      /^images\/covers\/cover_uploads\/[0-9a-f]{64}\.(png|jpg|webp|heic|heif)$/.test(path) ||
      /^images\/covers\/by_theme\/([a-z0-9_]{1,200})\/\1_[0-9]{2,}\.(png|jpg|webp|heic|heif)$/.test(path)
    );
}

function imageProjectForPath(path) {
  return path.startsWith("images/Lasu_images/")
    ? path.split("/")[2] : "cover_image";
}

function validSelectedCover(path) {
  return validLibraryCoverPath(path) &&
    imageProjectForPath(path) === selectedImageProject &&
    libraryCoverEntries.some(entry => entry.path === path);
}

function syncLibraryCoverSelection() {
  for (const button of libraryCoverImages.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(
      Boolean(coverAsset && button.dataset.path === coverAsset.path)
    ));
  }
}

async function loadLibraryCovers() {
  if (libraryCoverLoaded || libraryCoverLoading) return;

  libraryCoverLoading = true;
  libraryCoverStatus.textContent = "Loading cover images…";

  try {
    const response = await fetch(LIBRARY_COVER_BASE + "catalog.json", {
      cache: "no-cache"
    });

    if (!response.ok) throw new Error("Cannot read the visual library.");

    const catalog = await response.json();

    if (catalog.schema_version !== 1 || !Array.isArray(catalog.assets)) {
      throw new Error("Unexpected visual catalog format.");
    }

    libraryCoverEntries = catalog.assets.filter(entry =>
      validLibraryCoverPath(entry.path) &&
      entry.workspace_archived !== true &&
      /^[0-9a-f]{64}$/.test(entry.sha256) &&
      (entry.path.startsWith("images/covers/by_theme/") ||
       entry.sha256 === entry.path.split("/").pop().split(".")[0]) &&
      Number.isSafeInteger(entry.bytes) &&
      entry.bytes > 0
    );

    libraryCoverLoaded = true;
    if (visualSourceMode.value === "cover") renderLibraryCovers();

    libraryCoverStatus.textContent = "";
  } catch (error) {
    libraryCoverStatus.textContent = error.message;
  } finally {
    libraryCoverLoading = false;
  }
}

function renderLibraryCovers() {
  libraryCoverImages.replaceChildren();
  const entries = libraryCoverEntries.filter(entry =>
    imageProjectForPath(entry.path) === selectedImageProject);
  libraryCoverStatus.textContent = `${entries.length} images`;
  entries.forEach((entry, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.path = entry.path;
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-label", `Select cover image ${index + 1}`);

    const image = document.createElement("img");
    image.alt = entry.path.startsWith("images/covers/by_theme/")
      ? entry.path.split("/")[3].replaceAll("_", " ")
      : `Image ${index + 1}`;
    image.loading = "lazy";
    image.decoding = "async";
    image.src = LIBRARY_COVER_BASE + entry.path;

    button.append(image);
    button.addEventListener("click", () => selectLibraryCover(entry, index + 1));
    libraryCoverImages.append(button);
  });
  syncLibraryCoverSelection();
}

async function selectLibraryCover(entry, number) {
  clearCoverImage();

  const version = coverSelectionVersion;
  const controller = new AbortController();
  coverSelectionController = controller;
  libraryCoverPending = true;
  removeCoverButton.disabled = false;
  coverStatus.textContent = "Loading original library image…";

  try {
    const response = await fetch(LIBRARY_COVER_BASE + entry.path, {
      signal: controller.signal
    });

    if (!response.ok) throw new Error("Library image download failed.");

    const image = await response.blob();

    if (version !== coverSelectionVersion) return;

    if (image.size !== entry.bytes) {
      throw new Error("Library image size does not match the catalog.");
    }

    const checksum = await crypto.subtle.digest(
      "SHA-256", await image.arrayBuffer()
    );

    if (version !== coverSelectionVersion) return;

    const digest = Array.from(new Uint8Array(checksum),
      byte => byte.toString(16).padStart(2, "0")).join("");

    if (digest !== entry.sha256) {
      throw new Error("Library image checksum does not match the catalog.");
    }

    coverObjectURL = URL.createObjectURL(image);

    coverPreview.onload = () => {
      if (version === coverSelectionVersion) coverPreview.hidden = false;
    };

    coverPreview.onerror = () => {
      if (version !== coverSelectionVersion) return;
      clearCoverImage();
      coverStatus.textContent = "Cannot display the selected library image.";
    };

    coverAsset = entry;
    coverPreview.src = coverObjectURL;

    coverStatus.textContent =
      `Image ${number} · ${imageProjectForPath(entry.path)} · Selected`;

    syncLibraryCoverSelection();
    invalidateReview();
  } catch (error) {
    if (version !== coverSelectionVersion) return;
    coverAsset = null;
    coverStatus.textContent = error.message;
    syncLibraryCoverSelection();
  } finally {
    if (version === coverSelectionVersion) {
      libraryCoverPending = false;
      coverSelectionController = null;
    }
  }
}

let coverAsset = null;
let coverObjectURL = null;
let coverSelectionController = null;
let coverSelectionVersion = 0;

function clearCoverImage() {
  libraryCoverPending = false;
  coverSelectionVersion++;
  coverSelectionController?.abort();
  coverSelectionController = null;
  coverAsset = null;
  if (coverObjectURL) URL.revokeObjectURL(coverObjectURL);
  coverObjectURL = null;
  coverPreview.removeAttribute("src");
  coverPreview.hidden = true;
  removeCoverButton.disabled = true;
  coverStatus.textContent = "";
  syncLibraryCoverSelection();
  invalidateReview();
}

visualSourceMode.addEventListener("change", () => {
  const coverMode = visualSourceMode.value === "cover";
  $("#cover-image-panel").hidden = !coverMode;
  $("#gif-visual-panel").hidden = coverMode;
  if (coverMode) {
    loadLibraryCovers();
    renderLibraryCovers();
  }
  invalidateReview();
});

removeCoverButton.addEventListener("click", clearCoverImage);

function previewManifest(model = selectedModel()) {
  if (shortMode()) throw new Error("Short publication is not connected yet.");
  const selectedBatches = selectedAudioBatches(model);
  const tracks = selectedBatches.flatMap((batch) => batch.tracks);
  if (new Set(tracks.map(track => track.name)).size < 3) {
    throw new Error("Each publication requires at least three musical tracks.");
  }
  const coverMode = visualSourceMode.value === "cover";
  if (coverMode) {
    if (coverSelectionController) throw new Error("Cover image is still loading.");
    if (!coverAsset || !validSelectedCover(coverAsset.path)) {
      throw new Error("Select a cover image from the visual library.");
    }
  } else {
    if (!selectedGifPaths.length) throw new Error("Select at least one GIF.");
    if (selectedGifPaths.some((path) =>
      !visualAssets.some((asset) => asset.kind === "gif" && asset.path === path)
    )) throw new Error("The GIF selection no longer matches this project.");
  }
  const internalFade = 0.2;
  const groupFade = 1.5;
  const playlist = bothMode() ? defaultPlaylist(model) : chosenPlaylist();
  if (!playlist) throw new Error("The verified YouTube playlist is unavailable.");
  if (youtubeChannel.value !== DEFAULT_CHANNEL) {
    throw new Error("Asopo zala is verified, but cloud publishing authorization is not connected yet.");
  }
  const title = refinementTitle(
    bothMode() && model === "sft_lm"
      ? batchThemeTitle()
      : ($("#video-title").value.trim() || batchThemeTitle())
  );
  if (!title || [...title].length > 100) {
    throw new Error("YouTube title including the refinement name must contain 1–100 characters.");
  }

  return {
    schema_version: 3,
    audio: {
      bucket: "mushroom-house-studio-audio-staging",
      theme: batches.find((batch) => themeKey(batch) === batchSelect.value)?.theme || null,
      batches: selectedBatches,
      refinements: chapterRefinements(selectedBatches.flatMap(batch => batch.tracks)),
      ...(selectedMoodLab() ? {refinement_lab: selectedMoodLab()} : {}),
      refinement_intensities: selectedRefinerIntensities(),
    },
    visual: coverMode ? {
      bucket: "mushroom-house-visual-assets",
      project: "cover_uploads",
      kind: "cover",
      cover_path: coverAsset.path,
      gif_paths: [],
      playback: "still_full_audio",
      timeline: null,
    } : {
      bucket: "mushroom-house-visual-assets",
      project: projectSelect.value,
      kind: "gif",
      gif_paths: [...selectedGifPaths],
      visual_units: orderedVisualUnits(),
      playback: "loop_per_track",
      timeline: visualCompositionDraft ? structuredClone(visualCompositionDraft) : null,
    },
    composition: {
      trim_boundaries: true,
      internal_crossfade_seconds: internalFade,
      group_crossfade_seconds: groupFade,
    },
    publication: {
      channel: youtubeCatalog?.channels.find((item) => item.id === youtubeChannel.value)?.title || "",
      channel_id: youtubeChannel.value,
      playlist: playlist.title,
      playlist_id: playlist.id,
      title,
      description: bothMode() && model === "sft_lm"
        ? generatePublicationDescription("sft_lm")
        : $("#video-description").value,
      visibility: "public",
    },
  };
}

async function runCompositionOperation(operation) {
  if (compositionBusy || !projectSelect.value) return;
  const project = projectSelect.value;
  const version = visualLoadVersion;
  const feedback = $("#gif-save-status");
  const name = compositionName.value.trim();
  const active = activeComposition;
  if (operation !== "create" && active?.project !== project) return;
  if (operation !== "remove" && !name) {
    feedback.textContent = "Enter a composition name.";
    compositionName.focus();
    return;
  }
  if (operation === "remove" && !window.confirm(
    `Remove "${compositionRecords.get(active.name)?.display_name || name}"? Source audio and GIFs will be retained.`
  )) return;

  let payload = {operation};
  if (operation !== "create") {
    payload = {...payload, project, name: active.name, generation: active.generation};
  }
  try {
    if (operation === "create" || operation === "update") {
      payload.draft = editableDraftSnapshot();
    } else if (operation === "rename") {
      payload.display_name = name;
    }
  } catch (error) {
    feedback.textContent = error.message;
    return;
  }

  compositionBusy = true;
  compositionSelect.disabled = true;
  syncCompositionActions();
  feedback.textContent = "Saving composition library…";
  try {
    const result = await mutateComposition(payload);
    if (version !== visualLoadVersion || project !== projectSelect.value) return;
    if (operation === "remove") {
      activeComposition = null;
      compositionName.value = "";
      await refreshCompositionLibrary(project, version);
      feedback.textContent = "Composition removed. Current editor and source assets retained.";
    } else {
      activeComposition = {project, name: result.name, generation: result.generation};
      compositionName.value = result.display_name;
      await refreshCompositionLibrary(project, version, result.name);
      feedback.textContent = operation === "rename" ? "Composition renamed." : "Composition saved.";
    }
  } catch (error) {
    if (version === visualLoadVersion) feedback.textContent = error.message;
  } finally {
    compositionBusy = false;
    if (version === visualLoadVersion) compositionSelect.disabled = false;
    syncCompositionActions();
  }
}

$("#save-gif-selection").addEventListener("click", () => runCompositionOperation("create"));
$("#update-composition").addEventListener("click", () => runCompositionOperation("update"));
$("#rename-composition").addEventListener("click", () => runCompositionOperation("rename"));
$("#remove-composition").addEventListener("click", () => runCompositionOperation("remove"));

batchSelect.addEventListener("change", () => {
  descriptionEdited = false;
  renderAudio();
  invalidateReview();
});
function shortMode() {
  return $("#publishing-preset").value === "short";
}

const shortAudio = new ShortAudioSelection();
let composerReady = false;
let composerLoadSent = false;

function sendComposerSelection() {
  if (!composerReady || composerLoadSent || !composerSelection ||
      !composerWindow || composerWindow.closed ||
      (composerSelection.mode === "short" && !composerSoundtrack)) return;
  composerLoadSent = true;
  composerWindow.postMessage({
    type: "lasu:compose:load",
    selection: composerSelection,
    ...(composerSelection.mode === "short" ? {soundtrack: composerSoundtrack} : {})
  }, location.origin);
}

shortAudio.onReadyChange = refreshDirectShort;
shortAudio.onSelectionChange = () => {
  shortCompositionDraft = null;
  approvedShortSoundtrack = null;
  if (shortMode()) reviewButton.disabled = true;
  $("#short-composition-summary").textContent =
    "Select audio and GIFs, then render directly.";
  composerSoundtrack = null;
  if (composerSelection?.mode === "short") {
    if (composerWindow && !composerWindow.closed) composerWindow.close();
    composerWindow = null;
    composerSelection = null;
    composerStage.hidden = true;
    composerStatus.textContent = "Audio changed; automatic timing will be recalculated.";
  }
  refreshDirectShort();
};

$("#short-destination-instagram").addEventListener("change", () => {
  const selected = $("#short-destination-instagram").checked;
  $("#short-instagram-account-label").hidden = !selected;
  $("#short-instagram-account").disabled = !selected;
});

for (const id of [
  "short-video-title", "short-video-caption", "short-destination-youtube",
  "short-destination-instagram", "short-instagram-account",
  "youtube-channel", "youtube-playlist"
]) {
  for (const event of ["input", "change"]) {
    document.getElementById(id).addEventListener(event, () => {
      if (shortMode()) reviewButton.disabled = !publicationReady();
    });
  }
}

function syncShortMode() {
  const enabled = shortMode();
  if (composerSelection && (composerSelection.mode === "short") !== enabled) {
    if (composerWindow && !composerWindow.closed) composerWindow.close();
    composerWindow = null;
    composerSelection = null;
    composerSoundtrack = null;
    composerStage.hidden = true;
    composerStatus.textContent = "Publishing mode changed; reopen Composer.";
  }
  themePicker.hidden = enabled;
  document.querySelector('label[for="theme-search"]').hidden = enabled;
  audioContainer.hidden = enabled;
  $("#jazz-refiner").hidden = enabled;
  shortAudio.setActive(enabled);
  $("#short-publication-options").hidden = !enabled;
  renderGifOrder();
  refreshDirectShort();
  reviewButton.textContent = enabled ? "Render Short" : "Publish";
  for (const id of ["video-title", "video-description"]) {
    document.getElementById(id).closest("label").hidden = enabled;
  }
  $("#description-note").hidden = enabled;
  $("#regenerate-description").hidden = enabled;
  if (enabled) {
    invalidateReview();
    reviewButton.disabled = !publicationReady();
    setStatus("Prepare your square Short, then render before approving publication.");
  }
}

$("#publishing-preset").addEventListener("change", () => {
  syncShortMode();
  if (shortMode()) return;
  descriptionEdited = false;
  if (youtubeChannel.value === DEFAULT_CHANNEL) refreshPlaylistChoices();
  renderAudio();
  $("#manifest-preview").textContent = "";
  setStatus("Automation selection updated. Review the production manifest.");
});
projectSelect.addEventListener("change", async () => {
  activeComposition = null;
  compositionName.value = "";
  syncCompositionActions();
  if (projectSelect.value && visualSourceMode.value !== "gif") {
    clearCoverImage();
    libraryCoverImages.replaceChildren();
    visualSourceMode.value = "gif";
    visualSourceMode.dispatchEvent(new Event("change"));
  }
  localStorage.setItem("lasu-last-project", projectSelect.value);
  try {
    await loadVisuals();
  } catch (error) {
    setStatus(error.message);
  }
});

reviewButton.addEventListener("click", async () => {
  if (shortMode()) {
    await submitShortProduction();
    return;
  }
  if (!publicationReady()) return;
  submissionInProgress = true;
  reviewButton.disabled = true;
  try {
  let submission;
  try {
    submission = bothMode()
      ? {
          mode: "both",
          manifests: [previewManifest("turbo"), previewManifest("sft_lm")]
        }
      : {manifest: previewManifest()};
  } catch (error) {
    setStatus(error.message);
    return;
  }

  const submittedVisual = (submission.manifest || submission.manifests[0]).visual;
  const firstDraft = submittedVisual.kind === "gif"
    ? visualDraftSnapshot(submittedVisual) : null;
  const submittedVersion = visualLoadVersion;
  const submittedEditVersion = compositionEditVersion;

  activeProductionID = "";
  taskPanel.hidden = false;
  taskPanel.open = true;
  lastPublishError = "";
  updateTaskReport("Starting automation", "Saving recoverable submission before contacting the cloud.");

    const id = newRecoveryID();
    const record = {
      id,
      state: "unconfirmed",
      createdAt: new Date().toISOString(),
      payload: {
        ...submission,
        submission_id: id,
        render_only: false,
        approve_youtube_publish: true,
        visual_composition: firstDraft
      }
    };
    await storeRecovery(record);
    await renderRecoveries();
    const result = await acceptRecovery(record);
    if (firstDraft && result.visual_composition) {
      const saved = result.visual_composition;
      try {
        if (saved.error) throw new Error(saved.error);
        await refreshCompositionLibrary(firstDraft.project, submittedVersion,
          saved.created && submittedEditVersion === compositionEditVersion
            ? saved.name : compositionSelect.value);
        if (saved.created && submittedVersion === visualLoadVersion) {
          $("#gif-save-status").textContent = `First composition saved: ${saved.name}`;
        }
      } catch (error) {
        if (submittedVersion === visualLoadVersion) {
          $("#gif-save-status").textContent = `Publication accepted; ${error.message}`;
        }
      }
    }
    reportProductionAccepted(activeProductionID, productionDispatchConfirmed(result, "automation"));
  } catch (error) {
    reportSubmissionError(error, "Starting automation", null, null);
    setStatus(error.message + " — This production is retained for recovery; other productions remain available.");
  } finally {
    submissionInProgress = false;
    reviewButton.disabled = !publicationReady();
    await renderRecoveries();
  }
});



async function initialize() {
  if (!token) {
    $("#publish-auth").textContent = "Pair this device in Animation Studio to access private cloud assets.";
    setStatus("Device pairing required.");
    return;
  }
  try {
    await Promise.all([loadAudio(), loadProjects(), loadYoutubeDestinations()]);
    refreshPublicationDescription();
    $("#publish-auth").textContent = "";
    if (/^[0-9a-f]{32}$/.test(activeProductionID) &&
        !(await readRecoveries()).some(item => item.id === activeProductionID)) {
      await storeRecovery({id: activeProductionID, state: "accepted", legacy: true});
    }
    await renderRecoveries();
    recoveryReady = true;
    reviewButton.disabled = !publicationReady();
    if (activeProductionID) {
      taskPanel.hidden = false;
      taskPanel.open = true;
      updateTaskReport("Saved production", "Check cloud status to retrieve the current result.");
      setStatus("Saved production available for manual status checking.");
    } else {
      setStatus("");
    }
  } catch (error) {
    recoveryReady = false;
    $("#publish-auth").textContent = error.message;
    setStatus("Could not initialize private cloud assets or publication recovery.");
    reviewButton.disabled = true;
  }
}
initialize();

// Compose shares the existing Publishing Studio asset selection and order.
composerButton.addEventListener("click", async () => {
  if (!selectedGifPaths.length || !projectSelect.value) return;

  if (composerWindow && !composerWindow.closed) {
    composerWindow.focus();
    return;
  }

  composerSelection = currentComposeSelection();
  composerSoundtrack = null;
  composerReady = false;
  composerLoadSent = false;
  if (composerSelection.mode === "short" && !shortAudio.selection) {
    composerSelection = null;
    composerStatus.textContent = "Paste and trim a recording before opening Composer.";
    return;
  }
  const previousTimeline = composerSelection.mode === "short"
    ? (shortCompositionDraft?.timeline || visualCompositionDraft)
    : visualCompositionDraft;
  const initialTimeline = previousTimeline ? structuredClone(previousTimeline) : null;
  composerSelection.initialTimeline = initialTimeline;
  composerWindow = window.open("./compose/", "_blank");

  if (!composerWindow) {
    composerSelection = null;
    composerStatus.textContent = "Allow pop-ups to open Composer in a new tab.";
    return;
  }

  composerStage.hidden = false;
  composerStatus.textContent = "Opening Composer in a full-width browser tab…";
  if (composerSelection.mode === "short") {
    const pendingSelection = composerSelection;
    const pendingWindow = composerWindow;
    try {
      const soundtrack = await shortAudio.composerSoundtrack();
      if (composerSelection !== pendingSelection || composerWindow !== pendingWindow ||
          pendingWindow.closed) return;
      composerSoundtrack = soundtrack;
      sendComposerSelection();
    } catch (error) {
      if (composerWindow === pendingWindow) {
        pendingWindow.close();
        composerWindow = null;
        composerSelection = null;
        composerStage.hidden = true;
        composerStatus.textContent = error.message;
      }
    }
  }
});

$("#close-visual-composer").addEventListener("click", () => {
  if (composerWindow && !composerWindow.closed) composerWindow.close();
  composerWindow = null;
  composerSelection = null;
  composerSoundtrack = null;
  composerStage.hidden = true;
});

window.addEventListener("message", event => {
  if (!composerWindow || event.origin !== location.origin ||
      event.source !== composerWindow) return;

  const message = event.data;

  if (message?.type === "lasu:compose:ready" && composerSelection) {
    composerReady = true;
    sendComposerSelection();
  } else if (message?.type === "lasu:compose:loaded") {
    composerStatus.textContent =
      `Compose loaded ${message.count} GIFs in the selected publishing order.`;
  } else if (message?.type === "lasu:compose:error") {
    composerStatus.textContent = message.error || "Compose could not load these assets.";
    if (composerSelection?.mode === "short") {
      composerWindow.close();
      composerWindow = null;
      composerSelection = null;
      composerSoundtrack = null;
      composerStage.hidden = true;
    }
  } else if (message?.type === "lasu:compose:draft") {
    const draft = message.draft;

    if (!composerSelection ||
        JSON.stringify({...composerSelection, initialTimeline: undefined}) !== JSON.stringify(currentComposeSelection()) ||
        draft?.project !== projectSelect.value ||
        JSON.stringify(draft.source_paths) !== JSON.stringify(selectedGifPaths) ||
        !Array.isArray(draft.clips) || !draft.clips.length ||
        draft.clips.some(clip => !orderedVisualUnits().some(unit =>
          unit.paths[0] === clip.asset_path &&
          JSON.stringify(unit.paths) === JSON.stringify(clip.asset_paths || [clip.asset_path])) ||
          !["single", "loop"].includes(clip.gif_mode))) {
      composerStatus.textContent = "Selection changed or invalid; draft rejected.";
      return;
    }

    if (composerSelection.mode === "short") {
      if (!composerSoundtrack?.blob) return;
      approvedShortSoundtrack = composerSoundtrack;
      shortCompositionDraft = {
        timeline: structuredClone(draft),
        soundtrack: structuredClone(composerSelection.soundtrack_selection),
        canvas: "1:1"
      };
      composerStatus.textContent =
        `Short timeline received (${draft.clips.length} clips). Saved locally for this session.`;
      const duration = draft.clips.reduce((sum, clip) => sum + clip.duration_seconds, 0);
      $("#short-composition-summary").textContent =
        `1:1 · ${duration.toFixed(2)} s · ${draft.clips.length} visual units.`;
      reviewButton.disabled = !publicationReady();
      return;
    }

    visualCompositionDraft = structuredClone(draft);
    compositionEditVersion += 1;
    invalidateReview();
    composerStatus.textContent =
      `Draft received (${draft.clips.length} clips). Local timeline refinement saved in this page.`;
  }
});

// Apply one selected Mood Lab rule to the current composition.
const jazzPreset = $("#jazz-refiner-preset");
jazzPreset.addEventListener("change", () => {
  updateRefinerIntensitySettings();
  invalidateReview();
  updateSequentialSummary();
});
updateRefinerIntensitySettings();









function productionDispatchConfirmed(result, stage) {
  return ["dispatched", "queued", "running", "completed"].includes(result?.[stage]) ||
    result?.completed === true;
}

function reportProductionAccepted(id, confirmed) {
  taskPanel.hidden = false;
  taskPanel.open = true;
  if (confirmed) {
    updateTaskReport("Accepted", `Production ${id} accepted. Check cloud status for progress.`);
    setStatus("Production accepted. Progress is checked on demand.");
  } else {
    updateTaskReport("Dispatch unconfirmed", `Production ${id} retained. Check cloud status before taking further action.`);
    setStatus("Submission retained; execution not yet confirmed.");
  }
}

$("#check-production-progress").addEventListener("click", async () => {
  if (automationStatusBusy) return;
  if (!activeProductionID) {
    setStatus("Select a saved production from Previous productions.");
    return;
  }
  await monitorProduction();
});

async function monitorProduction() {
  if (!/^[0-9a-f]{32}$/.test(activeProductionID) || automationStatusBusy) return;
  automationStatusBusy = true;
  const monitoredID = activeProductionID;
  taskPanel.hidden = false;
  taskPanel.open = true;

  try {
    const response = await fetch(`${API}/publishing/productions/${activeProductionID}/status`, {
      headers: headers()
    });
    if (!response.ok) throw new Error(`Cloud status unavailable: ${response.status}`);
    const data = await response.json();
    if (activeProductionID !== monitoredID) {
      return;
    }

    if (await showDestinationStage(data, monitoredID)) return;

    const sequential = data.kind === "sequential_publication";
    const sequenceLabel = sequential
      ? `Publication ${data.current_index} of 2 · ${routeLabel(data.current_model)} · `
      : "";

    if (data.completed && sequential) {
      updateTaskReport("Completed", "Both YouTube publications verified; temporary media cleaned up.");
      setStatus("Both publications completed.");
      for (const item of data.youtube_urls || []) {
        const link = document.createElement("a");
        link.href = item.url;
        link.textContent = `Watch ${routeLabel(item.model)}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        $("#publish-status").append(document.createTextNode(" · "), link);
      }
      await acknowledgeProduction(monitoredID);
      if (activeProductionID !== monitoredID) {
        return;
      }
      if (localStorage.getItem("lasu-active-automation") === monitoredID) {
        localStorage.removeItem("lasu-active-automation");
      }
      activeProductionID = "";
      await renderRecoveries();
      reviewButton.disabled = !publicationReady();
      return;
    }

    if (data.completed) {
      updateTaskReport("Completed", `YouTube publication verified. Temporary video cleaned up. Production: ${activeProductionID}`);
      setStatus(`Published: ${data.youtube_url}`);
      const link = document.createElement("a");
      link.href = data.youtube_url;
      link.textContent = "Watch published video on YouTube";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      $("#publish-status").append(document.createTextNode(" "), link);

      await acknowledgeProduction(monitoredID);
      if (activeProductionID !== monitoredID) {
        return;
      }
      if (localStorage.getItem("lasu-active-automation") === monitoredID) {
        localStorage.removeItem("lasu-active-automation");
      }
      activeProductionID = "";
      await renderRecoveries();
      reviewButton.disabled = !publicationReady();
      return;
    }

    const progress = data.progress || {};
    const stages = {
      not_started: ["Not started", "Cloud execution has not started."],
      queued: ["Queued", "Production accepted. Waiting for the cloud worker."],
      preparing: ["Preparing", "Loading the reviewed audio and visual sources."],
      refining_audio: ["Refining audio", "Applying the selected audio refinement rule."],
      composing_audio: ["Composing audio", "Joining the selected recordings and creating chapters."],
      rendering: ["Rendering", "Rendering the reviewed video timeline."],
      staging_video: ["Saving render", "Saving the rendered video and composition metadata."],
      render_ready: ["Render ready", "The reviewed render is ready for publication."],
      preparing_publication: ["Preparing publication", "Checking the rendered video and YouTube destination."],
      uploading: ["Uploading", "Uploading the rendered video to YouTube."],
      verifying: ["Verifying YouTube", "Checking video processing and playlist placement."],
      cleanup: ["Cleanup", "Publication verified. Removing temporary rendered media."],
      running: ["Running", "Cloud execution confirmed. Detailed progress is not available."],
      failed: ["Attention required", "This production failed. Its identity is retained for recovery."],
      status_unavailable: ["Awaiting confirmation", "No current worker checkpoint is available. Check cloud status again when needed."]
    };

    // Retain compatibility with the previous API during deployment.
    let stage = progress.stage;
    if (!stage) {
      if ([data.render, data.publish, data.automation].includes("failed") ||
          [data.render, data.publish, data.automation].includes("dispatch_rejected")) {
        stage = "failed";
      } else if (data.youtube_status === "published_verified") {
        stage = "cleanup";
      } else if (data.video_id) {
        stage = "verifying";
      } else if (data.youtube_status === "upload_started") {
        stage = "uploading";
      } else if (data.render_ready) {
        stage = "preparing_publication";
      } else if ([data.render, data.publish, data.automation].includes("running")) {
        stage = "running";
      } else {
        stage = "status_unavailable";
      }
    }

    const [label, description] = stages[stage] || stages.status_unavailable;
    const percent = stage === "uploading" &&
      typeof progress.percent === "number" &&
      Number.isFinite(progress.percent) &&
      progress.percent >= 0 && progress.percent <= 100
        ? progress.percent
        : null;

    let detail = description;
    if (progress.updated_at) {
      const updated = new Date(progress.updated_at);
      if (!Number.isNaN(updated.getTime())) {
        detail += ` Last worker checkpoint: ${updated.toLocaleTimeString()}.`;
      }
    }

    detail += ` Production: ${activeProductionID}.`;
    updateTaskReport(sequenceLabel + label, detail, percent);

    if (stage === "failed") {
      setStatus(sequenceLabel + "Production requires attention. Existing production ID retained for recovery.");
      if (sequential) {
        for (const item of data.youtube_urls || []) {
          const link = document.createElement("a");
          link.href = item.url;
          link.textContent = `Completed ${routeLabel(item.model)}`;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          $("#publish-status").append(document.createTextNode(" · "), link);
        }
      }
    } else {
      setStatus(sequenceLabel + label + (percent === null ? "" : ` · ${percent.toFixed(1)}%`));
    }

  } catch (error) {
    if (activeProductionID !== monitoredID) {
      return;
    }
    setStatus(error.message + " — Use Check cloud status when needed.");
  } finally {
    automationStatusBusy = false;
  }
}





async function destinationAction(id, action, payload) {
  const response = await fetch(
    `${API}/publishing/productions/${id}/${action}`, {
      method: "POST",
      headers: {...headers(), "Content-Type": "application/json"},
      body: JSON.stringify(payload)
    }
  );
  if (!response.ok) {
    throw new Error(`Operation unconfirmed (HTTP ${response.status}). Check cloud status.`);
  }
  return response.json();
}

async function showDestinationStage(data, id) {
  const panel = $("#destination-panel");
  const selection = data.destinations;

  if (data.automatic_publication && !selection) {
    panel.hidden = true;
    if (data.render_ready || ["failed", "completed"].includes(data.render)) {
      if (["failed", "completed"].includes(data.render)) {
        updateTaskReport(
          "Publication handoff unconfirmed",
          "Check cloud status before taking further action. Do not render again."
        );
      } else {
        updateTaskReport(
          "Preparing automatic publication",
          "The cloud is dispatching the approved destinations."
        );
      }
      return true;
    }
    return false;
  }

  if (!selection && !(data.render_ready &&
      data.render === "completed" &&
      data.automation === "not_started")) {
    panel.hidden = true;
    return false;
  }

  panel.hidden = false;
  if (destinationProductionID !== id) {
    destinationProductionID = id;
    $("#destination-youtube").checked = true;
    $("#destination-instagram").checked = false;
    $("#instagram-caption").value = "";
    $("#retain-rendered-video").checked = false;
    const saved = localStorage.getItem(`lasu-short-preferences-${id}`);
    if (saved) {
      const preferences = JSON.parse(saved);
      $("#destination-youtube").checked = preferences.youtube;
      $("#destination-instagram").checked =
        preferences.instagram && data.instagram_duration_eligible;
      $("#instagram-account").value = preferences.account;
      $("#instagram-caption").value = preferences.caption;
    }
  }

  $("#rendered-duration").textContent =
    Number.isFinite(data.output_duration_seconds)
      ? `Rendered duration: ${data.output_duration_seconds.toFixed(2)} seconds`
      : "Rendered video ready";

  $("#instagram-options").hidden =
    !data.instagram_duration_eligible && !selection?.instagram_selected;

  $("#approve-destinations").hidden = Boolean(selection);
  $("#delete-rendered-video").hidden =
    !selection?.cleanup_eligible ||
    !["pending", "retained"].includes(selection.source_cleanup);

  if (selection) {
    $("#destination-youtube").checked = selection.youtube_selected;
    $("#destination-instagram").checked = selection.instagram_selected;
    $("#retain-rendered-video").checked = selection.retain_video;
    if (selection.instagram_selected) {
      $("#instagram-account").value = selection.account;
      $("#instagram-caption").value = selection.caption || "";
    }
  }

  for (const control of panel.querySelectorAll("input, select, textarea")) {
    control.disabled = Boolean(selection);
  }

  if (!selection) {
    $("#destination-status").textContent = "Select and approve publishing destinations.";
    updateTaskReport("Render ready", "Choose where to publish this rendered video.");
    return true;
  }

  const states = [];
  if (selection.youtube_selected) {
    const terminal = ["completed", "failed"].includes(data.publish);
    const publication = terminal && data.youtube_status !== "published_verified"
      ? "publication unconfirmed"
      : data.youtube_status;
    states.push(`YouTube: ${publication} (${data.publish || "unconfirmed"})`);
  }
  if (selection.instagram_selected) {
    states.push(`Instagram: ${selection.instagram?.state || "unconfirmed"}`);
  }
  states.push(`Temporary video: ${selection.source_cleanup}`);
  $("#destination-status").textContent = states.join(" · ");

  if (selection.cleanup_eligible &&
      selection.source_cleanup === "pending" &&
      !cleanupAttempts.has(id) &&
      !destinationActionBusy) {
    updateTaskReport("Publication finished", "Publication results recorded; confirming temporary video cleanup.");
    cleanupAttempts.add(id);
    destinationActionBusy = true;
    try {
      await destinationAction(id, "cleanup", {approved: true});
    } catch (error) {
      $("#destination-status").textContent += " · Cleanup unconfirmed; manual cleanup available.";
    } finally {
      destinationActionBusy = false;
    }
  }

  if (activeProductionID !== id) return true;
  reviewButton.disabled = !publicationReady();

  const youtubeVerified = !selection.youtube_selected ||
    data.youtube_status === "published_verified";
  const instagramVerified = !selection.instagram_selected ||
    selection.instagram?.state === "verified";

  if (youtubeVerified && instagramVerified &&
      selection.source_cleanup === "completed") {
    await acknowledgeProduction(id);
    if (activeProductionID !== id) return true;
    activeProductionID = "";
    localStorage.removeItem("lasu-active-automation");
    await renderRecoveries();
    updateTaskReport("Completed", "Selected publications verified; temporary video cleaned.");
    return true;
  }

  const youtubeSettled = !selection.youtube_selected ||
    ["completed", "failed", "dispatch_rejected"].includes(data.publish);
  const instagramSettled = !selection.instagram_selected ||
    ["verified", "failed", "recovery_required"].includes(selection.instagram?.state);
  const cleanupSettled = ["completed", "retained", "unconfirmed"]
    .includes(selection.source_cleanup);

  if (youtubeSettled && instagramSettled && cleanupSettled) {
    updateTaskReport(
      "Production recorded",
      "Publication and cleanup results remain available through Check cloud status."
    );
    return true;
  }

  return true;
}

$("#approve-destinations").addEventListener("click", async () => {
  if (destinationActionBusy || !destinationProductionID) return;

  const id = destinationProductionID;
  const youtube = $("#destination-youtube").checked;
  const instagram = !$("#instagram-options").hidden &&
    $("#destination-instagram").checked;

  if (!youtube && !instagram) {
    $("#destination-status").textContent = "Select at least one destination.";
    return;
  }

  destinationActionBusy = true;
  $("#approve-destinations").disabled = true;

  try {
    await destinationAction(id, "destinations", {
      approved: true,
      youtube,
      instagram,
      account: $("#instagram-account").value,
      caption: $("#instagram-caption").value,
      retain_video: $("#retain-rendered-video").checked
    });
    $("#destination-status").textContent = "Destination request submitted. Check cloud status for confirmation.";
  } catch (error) {
    $("#destination-status").textContent = error.message;
  } finally {
    destinationActionBusy = false;
    $("#approve-destinations").disabled = false;
  }
});

$("#delete-rendered-video").addEventListener("click", async () => {
  if (destinationActionBusy || !destinationProductionID) return;
  if (!confirm("Delete the temporary rendered video? Published media will not be deleted.")) return;

  destinationActionBusy = true;
  try {
    await destinationAction(destinationProductionID, "cleanup", {approved: true});
    $("#destination-status").textContent = "Cleanup requested. Check cloud status for confirmation.";
  } catch (error) {
    $("#destination-status").textContent = error.message;
  } finally {
    destinationActionBusy = false;
  }
});
