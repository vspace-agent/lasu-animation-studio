// Independent sprite-sheet previews, per-sheet editing, and selected cloud exports.
"use strict";

const batchInput = document.querySelector("#batch-sheets");
const batchContainer = document.querySelector("#batch-previews");
const batchStatus = document.querySelector("#batch-status");
const batchCount = document.querySelector("#batch-count");
const batchSaveButton = document.querySelector("#batch-save");
const batchClearButton = document.querySelector("#batch-clear-workspace");
let batchClearing = false;
let batchLoading = false;
let batchItems = [];
let batchSaving = false;
let batchGeneration = 0;
let batchDraftIdentity = batchNewSubmissionID();
let batchDraftReady = false;
let batchInitialized = false;
let batchDraftWriting = false;
let batchDraftError = false;
let batchDraftWrites = Promise.resolve();

async function batchCaptureSource(file) {
  const bytes = await file.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength !== file.size ||
      bytes.byteLength > 5 * 1024 * 1024 ||
      !["image/png", "image/jpeg"].includes(file.type)) {
    throw new Error("Sprite sheet bytes are unavailable or invalid. Preserve the draft and reselect the original image if necessary.");
  }
  return {bytes, name: file.name, type: file.type, size: bytes.byteLength};
}

async function batchReadSource(item) {
  const source = item.source || await batchCaptureSource(item.file);
  if (!(source.bytes instanceof ArrayBuffer) ||
      !source.bytes.byteLength ||
      source.bytes.byteLength !== source.size ||
      source.size > 5 * 1024 * 1024 ||
      !["image/png", "image/jpeg"].includes(source.type) ||
      typeof source.name !== "string" || !source.name) {
    throw new Error("Saved sprite sheet bytes are invalid. Recovery has been preserved.");
  }
  return source;
}

function batchSourceFile(source) {
  return new File([source.bytes], source.name, {type: source.type});
}

async function batchCloudRejection(response) {
  let detail = "";
  try {
    const data = await response.json();
    if (Array.isArray(data.detail)) {
      detail = data.detail.map(error =>
        `${(error.loc || []).join(".")}: ${error.msg || "Invalid field"}`
      ).join("; ");
    } else if (typeof data.detail === "string") {
      detail = data.detail;
    }
  } catch (_) {}
  return `Cloud submission unavailable (${response.status})${detail ? ": " + detail.slice(0, 500) : "."}`;
}

function batchSnapshot() {
  return {
    version: 2,
    identity: batchDraftIdentity,
    stage: "editing",
    project: selectedProject(),
    format: document.querySelector("#batch-format").value,
    items: batchItems.map(item => ({
      source: item.source,
      selected: item.selected,
      duration: item.duration,
      excluded: item.frames.filter(frame => frame.excluded).map(frame => frame.number)
    }))
  };
}

function batchSaveEditingDraft() {
  if (!batchDraftReady || batchSaving || batchClearing || batchSubmissionBlocked() || !batchItems.length) {
    return Promise.resolve();
  }
  const snapshot = batchSnapshot();
  batchDraftWriting = true;
  batchUpdateSelection();
  const write = batchDraftWrites.catch(() => {}).then(() => batchWriteDraft(snapshot));
  batchDraftWrites = write;
  write.then(() => {
    if (batchDraftWrites !== write) return;
    batchDraftWriting = false;
    batchDraftError = false;
    batchUpdateSelection();
  }, error => {
    if (batchDraftWrites !== write) return;
    batchDraftWriting = false;
    batchDraftError = true;
    batchMessage(`Draft could not be saved: ${error.message}. Keep this tab open.`);
    batchUpdateSelection();
  });
  return write;
}

function batchMessage(message) {
  batchStatus.textContent = message;
}

function batchUpdateSelection() {
  const selected = batchItems.filter((item) => item.selected);
  batchCount.textContent = batchItems.length
    ? `${selected.length} of ${batchItems.length} animations selected`
    : "No sheets loaded";
  batchClearButton.disabled = batchClearing || batchSaving ||
    batchSubmissionBlocked() ||
    (!batchDraftReady && !batchDraftError) ||
    (!batchItems.length && !batchLoading && !batchDraftError);
  batchSaveButton.disabled = !batchDraftReady || batchDraftWriting ||
    batchDraftError || batchSaving || batchClearing || batchLoading ||
    batchSubmissionBlocked() || selected.length === 0;
  for (const item of batchItems) {
    item.card.classList.toggle("batch-selected", item.selected);
  }
}

function batchDraw(item) {
  const ctx = item.canvas.getContext("2d");
  ctx.clearRect(0, 0, item.canvas.width, item.canvas.height);
  const included = item.frames.filter((frame) => !frame.excluded);
  if (!included.length) {
    item.counter.textContent = "All frames excluded";
    return;
  }
  item.index %= included.length;
  const frame = included[item.index].canvas;
  const scale = Math.min(item.canvas.width / frame.width,
                         item.canvas.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  ctx.drawImage(frame, (item.canvas.width - width) / 2,
                (item.canvas.height - height) / 2, width, height);
  item.counter.textContent = `Frame ${item.index + 1} / ${included.length}`;
}

function batchCard(item) {
  const card = document.createElement("article");
  card.className = "batch-card batch-selected";
  item.card = card;

  const header = document.createElement("div");
  header.className = "batch-card-header";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = item.selected;
  checkbox.id = `batch-select-${item.number}`;
  const label = document.createElement("label");
  label.htmlFor = checkbox.id;
  label.textContent = `${item.number}. ${item.file.name}`;
  checkbox.addEventListener("change", () => {
    item.selected = checkbox.checked;
    batchUpdateSelection();
    batchSaveEditingDraft();
  });
  item.checkbox = checkbox;
  header.append(checkbox, label);

  const preview = document.createElement("canvas");
  preview.className = "batch-canvas";
  preview.width = 256;
  preview.height = 256;
  preview.setAttribute("aria-label", `Animation preview for ${item.file.name}`);
  item.canvas = preview;

  const controls = document.createElement("div");
  controls.className = "preview-controls";
  const play = document.createElement("button");
  play.type = "button";
  play.textContent = "Pause";
  const counter = document.createElement("span");
  item.counter = counter;
  play.addEventListener("click", () => {
    item.playing = !item.playing;
    play.textContent = item.playing ? "Pause" : "Play";
    item.lastTime = 0;
  });
  controls.append(play, counter);

  const timing = document.createElement("label");
  timing.className = "timing-control";
  const timingText = document.createElement("span");
  timingText.textContent = "Frame duration";
  const timingValue = document.createElement("output");
  timingValue.textContent = `${item.duration} ms`;
  timing.append(timingText, timingValue);
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "50";
  slider.max = "2000";
  slider.step = "25";
  slider.value = String(item.duration);
  slider.addEventListener("input", () => {
    item.duration = Number(slider.value);
    timingValue.textContent = `${item.duration} ms`;
    item.lastTime = 0;
  });

  slider.addEventListener("change", batchSaveEditingDraft);

  const editToggle = document.createElement("button");
  editToggle.type = "button";
  editToggle.className = "batch-edit-toggle";
  editToggle.textContent = "Edit frames";
  editToggle.setAttribute("aria-expanded", "false");
  const grid = document.createElement("div");
  grid.className = "frame-grid";
  grid.hidden = true;
  editToggle.addEventListener("click", () => {
    grid.hidden = !grid.hidden;
    editToggle.setAttribute("aria-expanded", String(!grid.hidden));
    editToggle.textContent = grid.hidden ? "Edit frames" : "Hide frame editor";
  });

  for (const frame of item.frames) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-pressed", String(frame.excluded));
    button.classList.toggle("excluded", frame.excluded);
    button.setAttribute("aria-label",
      `Frame ${frame.number} ${frame.excluded ? "excluded" : "included"}`);
    const thumb = document.createElement("canvas");
    thumb.width = frame.canvas.width;
    thumb.height = frame.canvas.height;
    thumb.getContext("2d").drawImage(frame.canvas, 0, 0);
    const number = document.createElement("small");
    number.textContent = String(frame.number);
    button.append(thumb, number);
    button.addEventListener("click", () => {
      const includedCount = item.frames.filter((f) => !f.excluded).length;
      if (!frame.excluded && includedCount === 1) {
        batchMessage("Keep at least one frame in each animation.");
        return;
      }
      frame.excluded = !frame.excluded;
      button.classList.toggle("excluded", frame.excluded);
      button.setAttribute("aria-pressed", String(frame.excluded));
      button.setAttribute("aria-label",
        `Frame ${frame.number} ${frame.excluded ? "excluded" : "included"}`);
      item.index = 0;
      item.lastTime = 0;
      batchDraw(item);
      batchSaveEditingDraft();
    });
    grid.appendChild(button);
  }

  card.append(header, preview, controls, timing, slider, editToggle, grid);
  batchDraw(item);
  return card;
}

function batchTick(timestamp) {
  for (const item of batchItems) {
    if (!item.playing) continue;
    if (!item.lastTime) item.lastTime = timestamp;
    if (timestamp - item.lastTime >= item.duration) {
      item.index++;
      item.lastTime = timestamp;
      batchDraw(item);
    }
  }
  requestAnimationFrame(batchTick);
}
requestAnimationFrame(batchTick);

batchInput.addEventListener("change", async () => {
  if (!batchDraftReady || batchSaving || batchClearing || batchSubmissionBlocked()) return;
  const files = Array.from(batchInput.files || []);
  if (!files.length) return;
  if (files.length > 15) {
    batchMessage("Choose no more than 15 sprite sheets.");
    batchInput.value = "";
    return;
  }
  if (files.some((file) => !["image/png", "image/jpeg"].includes(file.type) ||
      file.size > 5 * 1024 * 1024)) {
    batchMessage("Each sheet must be PNG or JPEG and no larger than 5 MB.");
    batchInput.value = "";
    return;
  }
  const generation = ++batchGeneration;
  batchLoading = true;
  batchUpdateSelection();
  batchMessage(`Preparing ${files.length} independent previews…`);
  try {
    const sources = await Promise.all(files.map(batchCaptureSource));
    const images = await Promise.all(sources.map(source => loadImage(batchSourceFile(source))));
    if (generation !== batchGeneration) return;
    if (images.some((image) => image.naturalWidth < 4 ||
        image.naturalHeight < 4 ||
        image.naturalWidth * image.naturalHeight > 4_000_000) ||
        images.reduce((sum, image) =>
          sum + image.naturalWidth * image.naturalHeight, 0) > 60_000_000) {
      throw new Error("Image dimensions exceed the supported batch limits.");
    }
    const items = images.map((image, index) => ({
      number: index + 1,
      source: sources[index],
      file: batchSourceFile(sources[index]),
      frames: sliceImage(image, 1),
      selected: true,
      playing: true,
      index: 0,
      duration: 150,
      lastTime: 0
    }));
    const cards = items.map(batchCard);
    batchDraftIdentity = batchNewSubmissionID();
    batchItems = items;
    batchContainer.replaceChildren(...cards);
    await batchSaveEditingDraft();
    if (generation !== batchGeneration) return;
    batchMessage(`${items.length} independent previews saved locally. Edit or deselect any animation.`);
  } catch (error) {
    if (generation === batchGeneration) batchMessage(error.message);
  } finally {
    if (generation === batchGeneration) {
      batchLoading = false;
      batchUpdateSelection();
    }
  }
});

document.querySelector("#batch-select-all").addEventListener("click", () => {
  for (const item of batchItems) {
    item.selected = true;
    item.checkbox.checked = true;
  }
  batchUpdateSelection();
  batchSaveEditingDraft();
});

document.querySelector("#batch-select-none").addEventListener("click", () => {
  for (const item of batchItems) {
    item.selected = false;
    item.checkbox.checked = false;
  }
  batchUpdateSelection();
  batchSaveEditingDraft();
});


batchClearButton.addEventListener("click", async () => {
  if (batchClearButton.disabled) return;
  if (!confirm("Clear the current local editing workspace? Pending cloud submissions and saved library assets will not be affected.")) return;

  batchClearing = true;
  ++batchGeneration;
  batchLoading = false;
  batchInput.disabled = true;
  batchUpdateSelection();

  try {
    await batchDraftWrites.catch(() => {});
    const draft = await batchLoadDraft();
    if (draft && draft.stage !== "editing") {
      throw new Error("This draft is not an editing workspace. Recovery has been preserved.");
    }
    await batchDeleteDraft();

    batchItems = [];
    batchContainer.replaceChildren();
    batchInput.value = "";
    batchDraftWrites = Promise.resolve();
    batchDraftWriting = false;
    batchDraftError = false;
    batchDraftReady = true;
    batchMessage("Workspace cleared. Choose new sprite sheets.");
  } catch (error) {
    batchMessage(`Workspace could not be cleared: ${error.message}`);
  } finally {
    batchClearing = false;
    batchInput.disabled = !batchDraftReady || batchSubmissionBlocked();
    batchUpdateSelection();
  }
});

for (const selector of ["#batch-format", "#project-select", "#new-project"]) {
  document.querySelector(selector).addEventListener("change", batchSaveEditingDraft);
}


const LASU_BATCH_STATE_KEY = "lasu-sequential-batch-v1";
const BATCH_GROUP_SIZE = 5;
const batchJobsURL = API_URL.slice(0, -"/animate".length) + "/jobs";
let batchChecking = false;
let batchStorageBlocked = false;
const batchBusyRecoveries = new Set();

function batchSubmissionBlocked() {
  return batchStorageBlocked || !batchInitialized;
}

function batchCloudHeaders() {
  return {Authorization: `Bearer ${deviceToken}`};
}

const batchRecoveryPanel = document.createElement("section");
batchRecoveryPanel.setAttribute("aria-label", "Submission records");
batchRecoveryPanel.hidden = true;
batchStatus.after(batchRecoveryPanel);

async function batchMigrateLegacy() {
  const raw = localStorage.getItem(LASU_BATCH_STATE_KEY);
  let state = null;
  if (raw) {
    try {
      state = JSON.parse(raw);
      if (!state || !Array.isArray(state.jobs)) throw new Error("Invalid legacy record");
    } catch {
      await batchMigrateRecovery({
        submission: "legacy-unreadable-batch",
        stage: "legacy",
        project: "Earlier submission",
        jobs: [],
        legacyRaw: raw,
        error: "Earlier submission metadata is unreadable."
      });
      localStorage.removeItem(LASU_BATCH_STATE_KEY);
      state = null;
    }
  }
  const draft = await batchLoadDraft();

  if (draft?.stage === "submitting") {
    const matched = state?.version === 2 &&
      state.submission === draft.submission;
    const record = {
      ...draft,
      ...(matched ? state : {}),
      submission: draft.submission,
      jobs: matched ? state.jobs : [],
      total: draft.items.length,
      stage: matched ? state.stage : "submitting"
    };
    if (["accepted", "acknowledging"].includes(record.stage)) {
      delete record.items;
    }
    await batchMigrateRecovery(record, true);
    if (matched) localStorage.removeItem(LASU_BATCH_STATE_KEY);
  }

  if (state && localStorage.getItem(LASU_BATCH_STATE_KEY)) {
    if (state.stage !== "completed") {
      const modern = state.version === 2 && state.submission;
      await batchMigrateRecovery({
        ...state,
        submission: modern ? state.submission :
          "legacy-batch-" + (state.started || "unknown"),
        stage: modern ? state.stage : "legacy",
        jobs: state.jobs || []
      });
    }
    localStorage.removeItem(LASU_BATCH_STATE_KEY);
  }

  for (const key of ["lasu-background-job", "lasu-nine-sheet-recovery-v1"]) {
    const value = localStorage.getItem(key);
    if (!value) continue;
    let old;
    try {
      old = key === "lasu-background-job"
        ? {jobs: /^[0-9a-f]{32}$/.test(value) ? [{id: value}] : []}
        : JSON.parse(value);
      if (!old || typeof old !== "object") throw new Error("Invalid legacy record");
    } catch {
      old = {legacyRaw: value, error: "Earlier submission metadata is unreadable."};
    }
    if (old.stage !== "completed") {
      await batchMigrateRecovery({
        ...old,
        submission: "legacy-" + key,
        stage: "legacy",
        jobs: Array.isArray(old.jobs) ? old.jobs : [],
        project: old.project || "Earlier submission"
      });
    }
    localStorage.removeItem(key);
  }
}


async function batchRenderRecoveries() {
  const records = (await batchListRecoveries()).filter(record =>
    ["submitting", "accepted", "acknowledging", "unconfirmed"].includes(record.stage));
  batchRecoveryPanel.replaceChildren();
  batchRecoveryPanel.hidden = !records.length;
  for (const record of records) {
    const row = document.createElement("div");
    const label = document.createElement("p");
    label.textContent = `${record.project}: ${record.summary || record.stage}` +
      (record.error ? ` · ${record.error}` : "");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Check progress";
    button.disabled = batchChecking || batchBusyRecoveries.has(record.submission);
    button.addEventListener("click", async () => {
      if (!deviceToken) {
        batchMessage("Pair this device to check cloud status.");
        return;
      }
      button.disabled = true;
      try {
        await batchCheckJobs(record.submission);
      } catch (error) {
        batchMessage(`Cloud status unavailable: ${error.message}`);
      } finally {
        await batchRenderRecoveries();
      }
    });
    row.append(label, button);
    batchRecoveryPanel.append(row);
  }
}

async function batchRunRecovery(id, action) {
  if (!batchInitialized || batchBusyRecoveries.has(id)) return;
  batchBusyRecoveries.add(id);
  try {
    await batchRenderRecoveries();
    const record = await batchGetRecovery(id);
    if (!record) return;
    if (!deviceToken) throw new Error("Pair this device to check cloud status.");
    await action(record);
  } catch (error) {
    const record = await batchGetRecovery(id);
    if (record) {
      record.error = error.message;
      await batchPutRecovery(record);
    }
  } finally {
    batchBusyRecoveries.delete(id);
    await batchRenderRecoveries();
  }
}

async function batchVerifyGroup(record, group) {
  const response = await fetch(`${batchJobsURL}/${group.id}`, {
    headers: batchCloudHeaders(), cache: "no-store"
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Cloud verification unavailable (${response.status}).`);
  }
  const job = await response.json();
  if (job.id !== group.id || job.project !== record.project ||
      job.total !== group.count ||
      typeof job.submission_accepted !== "boolean") {
    throw new Error("Cloud submission identity mismatch.");
  }
  return job;
}

function batchDispatchSubmission(id) {
  return batchRunRecovery(id, async record => {
    if (record.stage !== "submitting" || !record.items || !record.groups) return;

    for (const group of record.groups) {
      if (record.jobs.some(job => job.id === group.id)) continue;
      if (group.attempted) continue;
      try {
        const items = record.items.slice(group.offset, group.offset + group.count);
        const sources = await Promise.all(items.map(batchReadSource));
        if (sources.reduce((sum, source) => sum + source.size, 0) > 25 * 1024 * 1024) {
          throw new Error("Upload group exceeds the safe request size.");
        }

        // Persist intent before sending: a lost response must never be treated
        // as proof that the server did not receive the upload.
        sources.forEach((source, index) => {
          items[index].source = source;
          delete items[index].file;
        });
        group.attempted = true;
        await batchPutRecovery(record);

        const body = new FormData();
        sources.forEach(source => {
          body.append("sheets", new Blob([source.bytes], {type: source.type}), source.name);
        });
        body.append("settings", JSON.stringify(items.map(item => item.settings)));
        body.append("project", record.project);
        body.append("submission_id", group.id);

        const response = await fetch(batchJobsURL, {
          method: "POST", headers: batchCloudHeaders(), body
        });
        if (!response.ok) {
          throw new Error(await batchCloudRejection(response));
        }
        const job = await response.json();
        if (job.id !== group.id || job.total !== group.count ||
            job.queued !== group.count || job.submission_accepted !== true) {
          throw new Error("Cloud acceptance not yet confirmed.");
        }
        group.outcome = "accepted";
        record.jobs.push({id: group.id, count: group.count, offset: group.offset});
      } catch (error) {
        group.outcome = group.attempted ? "unconfirmed" : "failed";
        group.error = String(error.message).slice(0, 500);
      }
      await batchPutRecovery(record);
    }

    record.stage = record.groups.every(group => group.outcome === "failed")
      ? "failed" : record.jobs.length === record.groups.length
        ? "accepted" : "unconfirmed";
    record.summary = `${record.jobs.reduce((n, job) => n + job.count, 0)}/${record.total} animations accepted · ${record.groups.filter(group => group.outcome === "failed").length} failed groups · ${record.groups.filter(group => group.outcome === "unconfirmed").length} unconfirmed groups.`;
    delete record.error;
    delete record.items;
    await batchPutRecovery(record);
    localStorage.setItem(LAST_PROJECT_KEY, record.project);
    batchMessage(record.summary);
  });
}


async function batchCompactSubmission(id) {
  const record = await batchGetRecovery(id);
  if (!record) return;
  if (record.stage === "submitting") record.stage = "unconfirmed";
  delete record.items;
  delete record.legacyRaw;
  record.updated = new Date().toISOString();
  await batchPutRecovery(record);
}

async function batchCheckJobs(submission) {
  if (!batchInitialized || !batchDraftReady || batchChecking || !deviceToken) return;
  batchChecking = true;
  try {
    const records = await batchListRecoveries();
    for (const entry of records) {
      if (entry.submission !== submission) continue;
      if (!["accepted", "acknowledging", "unconfirmed"].includes(entry.stage)) continue;
      await batchRunRecovery(entry.submission, async record => {
        const checkedJobs = new Map();
        if (record.stage === "unconfirmed") {
          for (const group of record.groups || []) {
            if (!group.attempted || record.jobs.some(job => job.id === group.id)) continue;
            try {
              const job = await batchVerifyGroup(record, group);
              if (job) checkedJobs.set(group.id, job);
              if (job?.submission_accepted) {
                group.outcome = "accepted";
                delete group.error;
                record.jobs.push({id: group.id, count: group.count, offset: group.offset});
              }
            } catch (error) {
              group.error = String(error.message).slice(0, 500);
            }
          }
          await batchPutRecovery(record);
        }

        if (["accepted", "unconfirmed"].includes(record.stage) && record.jobs.length) {
          const jobs = await Promise.all(record.jobs.map(async job => {
            if (checkedJobs.has(job.id)) return checkedJobs.get(job.id);
            const response = await fetch(`${batchJobsURL}/${job.id}`, {
              headers: batchCloudHeaders(), cache: "no-store"
            });
            if (!response.ok) throw new Error(`Status unavailable (${response.status}).`);
            const status = await response.json();
            if (status.id !== job.id || status.project !== record.project ||
                status.total !== job.count || status.submission_accepted !== true) {
              throw new Error("Cloud job identity or acceptance mismatch.");
            }
            return status;
          }));
          const completed = jobs.reduce((n, job) => n + Number(job.completed || 0), 0);
          const failed = jobs.flatMap(job => job.results || []).filter(s => s === "failed").length;
          record.completed = completed;
          record.failed = failed;
          record.summary = `${completed}/${record.total} saved · ${failed} failed`;
          delete record.error;
          if (jobs.length && jobs.every((job, i) => Array.isArray(job.results) &&
              job.results.length === record.jobs[i].count &&
              job.results.every(s => s === "completed" || s === "failed"))) {
            record.stage = "acknowledging";
          }
          await batchPutRecovery(record);
          batchMessage(`${record.project}: ${record.summary}`);
        }

        if (record.stage === "acknowledging") {
          batchMessage(`${record.project}: Checked jobs finished · ${record.summary || "Terminal results recorded"} · confirming cloud cleanup.`);
          for (const job of record.jobs) {
            if (job.acknowledged) continue;
            const response = await fetch(`${batchJobsURL}/${job.id}/ack`, {
              method: "POST", headers: batchCloudHeaders()
            });
            if (!response.ok || (await response.json()).acknowledged !== true) {
              throw new Error("Cloud cleanup not confirmed.");
            }
            job.acknowledged = true;
            await batchPutRecovery(record);
          }
          const unresolved = (record.groups || []).some(group =>
            !record.jobs.some(job => job.id === group.id) && group.outcome !== "failed");
          const rejected = (record.groups || []).some(group => group.outcome === "failed");
          record.stage = unresolved ? "unconfirmed" :
            record.failed || rejected ? "failed" : "completed";
          record.updated = new Date().toISOString();
          delete record.items;
          delete record.error;
          await batchPutRecovery(record);
          batchMessage(`${record.project}: ${record.summary || "Processing finished"} · cleanup confirmed` +
            (unresolved ? " · some submissions remain unconfirmed." : "."));
          await refreshProjects();
        }
      });
    }
  } finally {
    batchChecking = false;
  }
}



batchSaveButton.addEventListener("click", async () => {
  if (batchSaving || batchClearing || batchLoading || !batchDraftReady ||
      batchDraftWriting || batchDraftError || batchSubmissionBlocked()) return;

  const selected = batchItems.filter(item => item.selected);
  if (!selected.length) return;
  if (!deviceToken) {
    batchMessage("Pair this device before saving.");
    return;
  }
  const project = selectedProject();
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(project || "")) {
    batchMessage("Choose or create a destination project.");
    return;
  }

  const format = document.querySelector("#batch-format").value;
  const items = selected.map(item => ({
    source: item.source,
    settings: {
      format,
      duration_ms: item.duration,
      excluded: item.frames.filter(frame => frame.excluded).map(frame => frame.number)
    }
  }));
  const groups = [];
  for (let offset = 0; offset < items.length; offset += BATCH_GROUP_SIZE) {
    groups.push({
      id: batchNewSubmissionID(),
      offset,
      count: Math.min(BATCH_GROUP_SIZE, items.length - offset),
      attempted: false
    });
  }

  const record = {
    version: 3,
    submission: batchDraftIdentity,
    stage: "submitting",
    project, items, groups,
    jobs: [],
    total: items.length,
    started: new Date().toISOString()
  };

  batchSaving = true;
  batchInput.disabled = true;
  batchUpdateSelection();
  try {
    await batchDraftWrites;
    await batchTransferDraft(record);
    batchDraftIdentity = batchNewSubmissionID();
    batchItems = [];
    batchContainer.replaceChildren();
    batchInput.value = "";
    batchMessage("Submission saved independently. You may prepare another batch.");
  } catch (error) {
    batchMessage(`Submission was not started: ${error.message}`);
    return;
  } finally {
    batchSaving = false;
    batchInput.disabled = batchSubmissionBlocked();
    batchUpdateSelection();
  }
  try {
    await batchDispatchSubmission(record.submission);
  } finally {
    await batchCompactSubmission(record.submission);
    await batchRenderRecoveries();
  }
});

async function batchRestoreDraft() {
  batchInput.disabled = true;
  try {
    const draft = await batchLoadDraft();

    if (draft && draft.stage === "editing") {
      batchDraftIdentity = draft.identity || batchNewSubmissionID();
      if (!draft.identity) {
        draft.identity = batchDraftIdentity;
        await batchWriteDraft(draft);
      }
      const sources = await Promise.all(draft.items.map(batchReadSource));
      const images = await Promise.all(sources.map(source => loadImage(batchSourceFile(source))));
      batchItems = images.map((image, index) => {
        const saved = draft.items[index];
        const frames = sliceImage(image, 1);
        for (const frame of frames) {
          frame.excluded = saved.excluded.includes(frame.number);
        }
        return {
          number: index + 1,
          source: sources[index],
          file: batchSourceFile(sources[index]),
          frames,
          selected: saved.selected,
          playing: true,
          index: 0,
          duration: saved.duration,
          lastTime: 0
        };
      });
      batchContainer.replaceChildren(...batchItems.map(batchCard));
      document.querySelector("#batch-format").value = draft.format;
      if (deviceToken) await refreshProjects();
      const select = document.querySelector("#project-select");
      if (draft.project && Array.from(select.options).some(option => option.value === draft.project)) {
        select.value = draft.project;
      } else if (draft.project) {
        select.value = "__new__";
        document.querySelector("#new-project").value = draft.project;
      }
      document.querySelector("#new-project-controls").hidden = select.value !== "__new__";
      batchMessage("Saved sprite sheets and animation settings restored.");
    }

    batchDraftReady = true;
    batchInput.disabled = batchSubmissionBlocked();
  } catch (error) {
    batchDraftError = true;
    batchMessage(`Local draft recovery unavailable: ${error.message}`);
  } finally {
    batchUpdateSelection();
  }
}


async function batchInitialize() {
  batchInput.disabled = true;
  batchSaveButton.disabled = true;
  try {
    await batchMigrateLegacy();
    batchInitialized = true;
    await batchRestoreDraft();
    await batchRenderRecoveries();
  } catch (error) {
    batchInitialized = false;
    batchMessage(`Local storage initialization failed: ${error.message}`);
    batchUpdateSelection();
  }
}

batchInitialize();
