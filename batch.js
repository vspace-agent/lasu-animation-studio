// Independent sprite-sheet previews, per-sheet editing, and selected cloud exports.
"use strict";

const batchInput = document.querySelector("#batch-sheets");
const batchContainer = document.querySelector("#batch-previews");
const batchStatus = document.querySelector("#batch-status");
const batchCount = document.querySelector("#batch-count");
const batchSaveButton = document.querySelector("#batch-save");
let batchItems = [];
let batchSaving = false;
let batchGeneration = 0;
let batchDraftReady = false;
let batchOwnsRecoveryLock = false;
let batchPendingRecovery = false;
let batchDraftWriting = false;
let batchDraftError = false;
let batchDraftWrites = Promise.resolve();

function batchSnapshot() {
  return {
    version: 2,
    stage: "editing",
    project: selectedProject(),
    format: document.querySelector("#batch-format").value,
    items: batchItems.map(item => ({
      file: item.file,
      selected: item.selected,
      duration: item.duration,
      excluded: item.frames.filter(frame => frame.excluded).map(frame => frame.number)
    }))
  };
}

function batchSaveEditingDraft() {
  if (!batchDraftReady || batchSaving || batchSubmissionBlocked() || !batchItems.length) {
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
  batchCount.textContent = `${selected.length} of ${batchItems.length} animations selected`;
  batchSaveButton.disabled = !batchDraftReady || batchDraftWriting ||
    batchDraftError || batchSaving || batchSubmissionBlocked() || selected.length === 0;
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
  if (!batchDraftReady || batchSaving || batchSubmissionBlocked()) return;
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
  batchSaveButton.disabled = true;
  batchMessage(`Preparing ${files.length} independent previews…`);
  try {
    const images = await Promise.all(files.map(loadImage));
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
      file: files[index],
      frames: sliceImage(image, 1),
      selected: true,
      playing: true,
      index: 0,
      duration: 150,
      lastTime: 0
    }));
    const cards = items.map(batchCard);
    batchItems = items;
    batchContainer.replaceChildren(...cards);
    await batchSaveEditingDraft();
    batchUpdateSelection();
    batchMessage(`${items.length} independent previews saved locally. Edit or deselect any animation.`);
  } catch (error) {
    if (generation === batchGeneration) batchMessage(error.message);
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


for (const selector of ["#batch-format", "#project-select", "#new-project"]) {
  document.querySelector(selector).addEventListener("change", batchSaveEditingDraft);
}

const LASU_BACKGROUND_JOB_KEY = "lasu-background-job";
const LASU_BATCH_STATE_KEY = "lasu-sequential-batch-v1";
const BATCH_GROUP_SIZE = 5;
const batchJobsURL = API_URL.slice(0, -"/animate".length) + "/jobs";
let batchPollTimer = null;
let batchPolling = false;
let batchStorageBlocked = false;

function batchReadState() {
  const raw = localStorage.getItem(LASU_BATCH_STATE_KEY);
  if (!raw) return null;
  const state = JSON.parse(raw);
  if (!state || !Array.isArray(state.jobs)) {
    throw new Error("Invalid stored batch record.");
  }
  return state;
}

function batchSubmissionBlocked() {
  if (batchStorageBlocked || batchPendingRecovery) return true;
  try {
    const state = batchReadState();
    return Boolean(state && state.stage !== "completed");
  } catch {
    return true;
  }
}

function batchPersist(state) {
  localStorage.setItem(LASU_BATCH_STATE_KEY, JSON.stringify(state));
}

async function batchAcknowledgeTerminal(state) {
  // Persist terminal results before deleting any cloud recovery record.
  await batchDeleteDraft();
  for (const entry of state.jobs) {
    if (entry.acknowledged) continue;
    const response = await fetch(`${batchJobsURL}/${entry.id}/ack`, {
      method: "POST",
      headers: {Authorization: `Bearer ${deviceToken}`}
    });
    if (!response.ok) {
      throw new Error(`Cloud cleanup unavailable (${response.status}).`);
    }
    const result = await response.json();
    if (result.acknowledged !== true) {
      throw new Error("Cloud cleanup not confirmed.");
    }
    entry.acknowledged = true;
    batchPersist(state);
  }

  localStorage.removeItem(LASU_BATCH_STATE_KEY);
  batchPendingRecovery = false;
  clearInterval(batchPollTimer);
  batchPollTimer = null;
  batchInput.disabled = batchSubmissionBlocked();
  batchMessage(state.terminalSummary +
    (state.failed ? " Some animations failed. Review the saved results." :
      " All animations are in Cloud Library.") +
    " Temporary recovery data cleared.");
  batchUpdateSelection();
  await refreshProjects();
}

function batchStartPolling() {
  if (batchPollTimer) clearInterval(batchPollTimer);
  batchPollTimer = setInterval(batchPollJobs, 5000);
  batchPollJobs();
}

async function batchPollJobs() {
  if (!batchOwnsRecoveryLock || !batchDraftReady ||
      batchPolling || batchSaving || !deviceToken) return;
  batchPolling = true;
  try {
    const state = batchReadState();
    if (!state || state.stage === "completed" ||
        state.stage === "submitting" || !state.jobs.length) return;

    if (state.version === 2 && state.stage === "acknowledging") {
      await batchAcknowledgeTerminal(state);
      return;
    }

    const jobs = await Promise.all(state.jobs.map(async entry => {
      const response = await fetch(
        `${batchJobsURL}/${encodeURIComponent(entry.id)}`,
        {
          headers: {Authorization: `Bearer ${deviceToken}`},
          cache: "no-store"
        }
      );
      if (!response.ok) {
        throw new Error(`Status unavailable (${response.status})`);
      }
      return response.json();
    }));

    const completed = jobs.reduce((n, j) => n + Number(j.completed || 0), 0);
    const results = jobs.flatMap(j => j.results || []);
    const running = results.filter(s => s === "running").length;
    const retrying = results.filter(s => s === "retrying").length;
    const failed = results.filter(s => s === "failed").length;
    const accepted = state.jobs.reduce((n, j) => n + j.count, 0);
    const terminal = jobs.every((j, i) =>
      Array.isArray(j.results) &&
      j.results.length === state.jobs[i].count &&
      j.results.every(s => s === "completed" || s === "failed")
    );

    state.completed = completed;
    state.failed = failed;

    const summary = `Cloud batch: ${completed}/${state.total} saved · ` +
      `${accepted} accepted · ${running} running · ` +
      `${retrying} retrying · ${failed} failed.`;

    if (state.version === 2 && terminal && state.stage === "accepted") {
      state.stage = "acknowledging";
      state.terminalSummary = summary;
      batchPersist(state);
      await batchAcknowledgeTerminal(state);
      return;
    }

    if (state.stage === "inspection_required") {
      batchMessage(`${summary} ${state.error} Do not resubmit.`);
    } else if (terminal) {
      state.stage = completed === state.total && failed === 0
        ? "completed" : "inspection_required";
      if (state.stage === "completed") {
        batchMessage(`${summary} All animations are in Cloud Library.`);
      } else {
        state.error = "Incomplete cloud batch; inspect before retrying.";
        batchMessage(`${summary} ${state.error}`);
      }
    } else {
      batchMessage(`${summary} Processing continues if this browser closes.`);
    }

    batchPersist(state);

    if (terminal) {
      clearInterval(batchPollTimer);
      batchPollTimer = null;
      await refreshProjects();
    }
  } catch (error) {
    batchMessage(`Cloud batch status: ${error.message}. Will check again.`);
  } finally {
    batchPolling = false;
    batchUpdateSelection();
  }
}

try {
  let state = batchReadState();
  const legacy = localStorage.getItem(LASU_BACKGROUND_JOB_KEY);
  const recoveryRaw = localStorage.getItem("lasu-nine-sheet-recovery-v1");
  if (!state && recoveryRaw) {
    const recovery = JSON.parse(recoveryRaw);
    if (recovery.stage === "completed" &&
        recovery.completed === recovery.total &&
        recovery.failed === 0) {
      state = {
        ...recovery,
        version: 1,
        stage: "completed"
      };
      batchPersist(state);
    } else {
      batchStorageBlocked = true;
      batchMessage("An earlier recovery requires verification before submitting another batch.");
    }
  }
  if (legacy && /^[0-9a-f]{32}$/.test(legacy)) {
    batchStorageBlocked = true;
    batchMessage("Checking earlier cloud job…");
    const checkLegacy = async () => {
      if (!deviceToken) return;
      try {
        const response = await fetch(
          `${batchJobsURL}/${encodeURIComponent(legacy)}`,
          {
            headers: {Authorization: `Bearer ${deviceToken}`},
            cache: "no-store"
          }
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const job = await response.json();
        if (job.status === "completed" &&
            job.completed === job.total &&
            Array.isArray(job.results) &&
            job.results.length === job.total &&
            job.results.every(s => s === "completed")) {
          localStorage.removeItem(LASU_BACKGROUND_JOB_KEY);
          if (!recoveryRaw || JSON.parse(recoveryRaw).stage === "completed") {
            batchStorageBlocked = false;
          }
          clearInterval(legacyTimer);
          batchMessage("Earlier cloud job verified complete.");
          await refreshProjects();
        } else {
          batchMessage(`Earlier cloud job: ${job.completed}/${job.total} saved. New submissions remain blocked.`);
        }
      } catch (error) {
        batchMessage(`Earlier cloud job verification: ${error.message}`);
      } finally {
        batchUpdateSelection();
      }
    };
    const legacyTimer = setInterval(checkLegacy, 5000);
    checkLegacy();
  }
  if (state && state.version !== 2 && state.stage === "submitting") {
    state.stage = "inspection_required";
    state.error = "Submission interrupted; acceptance must be checked before retrying.";
    batchPersist(state);
  }
  if (state && state.stage !== "completed" &&
      !(state.version === 2 && state.stage === "submitting")) {
    if (state.jobs.length) batchStartPolling();
    else batchMessage(state.error || "Unconfirmed submission; inspect before retrying.");
  }
} catch (error) {
  batchStorageBlocked = true;
  batchMessage(`Stored batch state unavailable: ${error.message}`);
}


const batchResumeButton = document.createElement("button");
batchResumeButton.type = "button";
batchResumeButton.textContent = "Check cloud and resume";
batchResumeButton.hidden = true;
batchSaveButton.after(batchResumeButton);

async function batchResumeSubmission() {
  if (batchSaving || batchPolling || !batchDraftReady || batchStorageBlocked) return;
  if (!deviceToken) {
    batchMessage("Pair this device to resume your saved submission.");
    return;
  }
  batchSaving = true;
  batchInput.disabled = true;
  batchResumeButton.disabled = true;
  batchUpdateSelection();

  try {
    const draft = await batchLoadDraft();
    if (!draft || draft.stage !== "submitting") {
      throw new Error("Saved submission draft is unavailable.");
    }

    let state = batchReadState();
    if (!state || state.submission !== draft.submission) {
      if (state && state.stage !== "completed") {
        throw new Error("Another submission requires verification.");
      }
      state = {
        version: 2,
        submission: draft.submission,
        project: draft.project,
        total: draft.items.length,
        stage: "submitting",
        jobs: [],
        started: draft.started
      };
      batchPersist(state);
    }

    for (const group of draft.groups) {
      if (state.jobs.some(job => job.id === group.id)) continue;

      batchMessage(`Checking cloud acceptance for animations ${group.offset + 1}–${group.offset + group.count}…`);
      const headers = {Authorization: `Bearer ${deviceToken}`};
      const status = await fetch(`${batchJobsURL}/${group.id}`, {
        headers, cache: "no-store"
      });

      let accepted = false;
      if (status.ok) {
        const job = await status.json();
        if (job.id !== group.id || job.project !== draft.project ||
            job.total !== group.count ||
            typeof job.submission_accepted !== "boolean") {
          throw new Error("Cloud submission identity mismatch.");
        }
        accepted = job.submission_accepted;
      } else if (status.status !== 404) {
        throw new Error(`Cloud verification unavailable (${status.status}).`);
      }

      if (!accepted) {
        const items = draft.items.slice(group.offset, group.offset + group.count);
        const bytes = items.reduce((sum, item) => sum + item.file.size, 0);
        if (bytes > 25 * 1024 * 1024) {
          throw new Error("Upload group exceeds the safe request size.");
        }
        const body = new FormData();
        items.forEach(item => body.append("sheets", item.file, item.file.name));
        body.append("settings", JSON.stringify(items.map(item => item.settings)));
        body.append("project", draft.project);
        body.append("submission_id", group.id);

        batchMessage(`Uploading or resuming animations ${group.offset + 1}–${group.offset + group.count}…`);
        const response = await fetch(batchJobsURL, {
          method: "POST", headers, body
        });
        if (!response.ok) {
          throw new Error(`Cloud submission unavailable (${response.status}).`);
        }
        const job = await response.json();
        if (job.id !== group.id || job.total !== group.count ||
            job.queued !== group.count || job.submission_accepted !== true) {
          throw new Error("Cloud acceptance not yet confirmed.");
        }
      }

      state.jobs.push({id: group.id, count: group.count, offset: group.offset});
      batchPersist(state);
    }

    state.stage = "accepted";
    batchResumeButton.hidden = true;
    delete state.error;
    batchPersist(state);
    await batchDeleteDraft();
    batchPendingRecovery = false;
    batchItems = [];
    batchContainer.replaceChildren();
    batchInput.value = "";
    localStorage.setItem(LAST_PROJECT_KEY, state.project);
    batchResumeButton.hidden = true;
    batchMessage(`${state.total} animations accepted. Processing continues in the cloud.`);
  } catch (error) {
    batchResumeButton.hidden = false;
    batchMessage(`${error.message} Your submission draft is retained. Use Check cloud and resume.`);
  } finally {
    batchSaving = false;
    batchResumeButton.disabled = false;
    batchInput.disabled = batchSubmissionBlocked();
    batchUpdateSelection();
    try {
      const state = batchReadState();
      if (state && ["accepted", "acknowledging"].includes(state.stage)) {
        batchStartPolling();
      }
    } catch (error) {
      batchStorageBlocked = true;
      batchMessage(`Stored submission unavailable: ${error.message}`);
      batchUpdateSelection();
    }
  }
}

batchResumeButton.addEventListener("click", batchResumeSubmission);

batchSaveButton.addEventListener("click", async () => {
  if (batchSaving || !batchDraftReady || batchDraftWriting ||
      batchDraftError || batchSubmissionBlocked()) return;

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
    file: item.file,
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
      count: Math.min(BATCH_GROUP_SIZE, items.length - offset)
    });
  }

  batchSaving = true;
  batchInput.disabled = true;
  batchUpdateSelection();
  try {
    await batchDraftWrites;
    await batchWriteDraft({
      version: 2,
      stage: "submitting",
      submission: batchNewSubmissionID(),
      project, items, groups,
      started: new Date().toISOString()
    });
    batchPendingRecovery = true;
    batchResumeButton.hidden = false;
  } catch (error) {
    batchMessage(`Submission was not started: ${error.message}`);
    batchSaving = false;
    batchInput.disabled = false;
    batchUpdateSelection();
    return;
  }
  batchSaving = false;
  await batchResumeSubmission();
});

async function batchRestoreDraft() {
  batchInput.disabled = true;
  try {
    const draft = await batchLoadDraft();
    const state = batchReadState();

    if (draft && draft.stage === "submitting") {
      if (state && state.submission === draft.submission &&
          ["accepted", "acknowledging", "completed"].includes(state.stage)) {
        await batchDeleteDraft();
      } else {
        batchPendingRecovery = true;
        batchResumeButton.hidden = false;
        batchMessage("Saved submission recovered. Check cloud and resume without selecting files again.");
        batchDraftReady = true;
        batchUpdateSelection();
        return;
      }
    } else if (draft && draft.stage === "editing" && !batchSubmissionBlocked()) {
      const images = await Promise.all(draft.items.map(item => loadImage(item.file)));
      batchItems = images.map((image, index) => {
        const saved = draft.items[index];
        const frames = sliceImage(image, 1);
        for (const frame of frames) {
          frame.excluded = saved.excluded.includes(frame.number);
        }
        return {
          number: index + 1,
          file: saved.file,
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

async function batchAcquireRecoveryLock() {
  batchInput.disabled = true;
  batchSaveButton.disabled = true;

  if (!navigator.locks) {
    batchMessage("This browser cannot safely coordinate submission recovery. Use an updated browser.");
    return;
  }

  try {
    await navigator.locks.request(
      "lasu-animation-recovery-v2",
      {mode: "exclusive", ifAvailable: true},
      async lock => {
        if (!lock) {
          batchMessage("Lasu Animation is active in another tab. Close that tab and reload.");
          return;
        }

        batchOwnsRecoveryLock = true;
        await batchRestoreDraft();

        const state = batchReadState();
        if (state && ["accepted", "acknowledging"].includes(state.stage)) {
          batchStartPolling();
        }

        // Hold ownership until this document is destroyed.
        await new Promise(() => {});
      }
    );
  } catch (error) {
    batchMessage(`Recovery initialization failed: ${error.message}`);
  }
}

batchAcquireRecoveryLock();
