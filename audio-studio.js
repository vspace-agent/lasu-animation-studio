// Connect Audio Studio's batch composer to sequential Kaggle generation.

(() => {
  const apiBase = "https://lasu-audio-api-ne47r3hq3a-uc.a.run.app";
  const pairingAPI = "https://lasu-animation-ne47r3hq3a-uc.a.run.app";
  const DEVICE_KEY = "lasu-device-token";
  const api = path => apiBase + path;
  const pairingPanel = document.querySelector("#audio-pairing");
  const pairingForm = document.querySelector("#audio-pairing-form");
  const pairingStatus = document.querySelector("#audio-pairing-status");
  const workspace = document.querySelector("#audio-generation-workspace");
  let authorized = false;
  let submitting = false;
  let token = localStorage.getItem(DEVICE_KEY);
  const form = document.querySelector("#music-form");


  const duration = document.querySelector("#music-duration");
  const button = document.querySelector("#music-generate");
  const status = document.querySelector("#music-status");

  const JOB_KEY = "lasu-audio-last-job";
  const progressButton = document.querySelector("#music-check-progress");
  let acceptanceTimer = null;
  let checking = false;
  let lastJob = localStorage.getItem(JOB_KEY);
  let activeJob = null;

  function message(text) {
    status.textContent = text;
  }

  function cancelAcceptanceCheck() {
    if (acceptanceTimer !== null) {
      clearTimeout(acceptanceTimer);
      acceptanceTimer = null;
    }
  }

  function rememberJob(id) {
    lastJob = id;
    localStorage.setItem(JOB_KEY, id);
    progressButton.disabled = !authorized || checking || acceptanceTimer !== null;
  }



  function turnReport(job) {
    const progress = job.progress;
    if (!Array.isArray(progress?.turns) || !progress.turns.length) {
      return null;
    }

    const lines = progress.turns.map(turn => {
      const notebook = turn.notebook
        ? (turn.notebook.endsWith("-b") ? "B" : turn.notebook.endsWith("-c") ? "C" : "A")
        : null;
      const model = {turbo: "Turbo", sft_lm: "SFT + LM"}[turn.route];
      const configuration = [
        notebook ? `Notebook ${notebook}` : null,
        model,
        turn.batch_size ? `size ${turn.batch_size}` : null,
      ].filter(Boolean).join(" · ");
      const prefix = `Turn ${turn.turn}/${progress.turns.length}` +
        (configuration ? ` — ${configuration}` : "");
      const audioTarget = Number.isInteger(turn.expected_recordings)
        ? `/${turn.expected_recordings}`
        : "";
      if (turn.finished) {
        const outcome = turn.state === "failed" ? "Failed" : "Finished";
        return `${prefix} — ${outcome} · ${turn.completed}/${turn.expected} compositions returned · ${turn.recordings}${audioTarget} audio files`;
      }
      const labels = {
        pending: "Waiting",
        submitting: "Submitting to Kaggle",
        submitted: "Accepted by Kaggle / awaiting completion",
        collecting: "Collecting recordings",
        uncertain: "Awaiting submission verification",
      };
      const expected = Number.isInteger(turn.expected_recordings)
        ? `${turn.expected} compositions · ${turn.expected_recordings} expected audio files`
        : `${turn.expected} expected compositions`;
      return `${prefix} — ${labels[turn.state] || turn.state} · ${expected}`;
    });

    if (job.state === "complete") {
      lines.push(`Batch finished · ${progress.recordings} audio files collected`);
    } else if (job.state === "failed" || job.state === "error") {
      lines.push(job.error || "Batch stopped.");
    }

    return lines.join("\n");
  }

  function render(job) {
    const running = ["accepted", "running"].includes(job.state);
    button.disabled = running || !authorized || submitting;
    button.textContent = running ? "Composing…" : "Generate batch";

    if (job.stage === "manual_review") {
      status.style.whiteSpace = "pre-line";
      message((turnReport(job) || "") + "\nAutomatic tracking stopped. " +
        (job.error || "Verify the Kaggle notebook before continuing."));
      cancelAcceptanceCheck();
      activeJob = job.id;
      return;
    }

    const report = turnReport(job);
    if (report !== null) {
      const seconds = job.elapsed_seconds;
      const elapsed = running && Number.isFinite(seconds)
        ? `\n${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s elapsed`
        : "";

      status.style.whiteSpace = "pre-line";
      message(report + elapsed);
      if (!running) cancelAcceptanceCheck();
      activeJob = running ? job.id : null;
      return;
    }

    if (running) {
      const stages = {
        starting: "Preparing your composition",
        accepted: "Composition accepted by cloud",
        kaggle_submitting: "Submitting composition to Kaggle",
        kaggle_submitted: "Kaggle is processing your composition",
        collecting: "Collecting generated recordings",
        gcs_verified: "Recordings verified in cloud storage",
        worker_failed: "Cloud generation failed",
        PACKAGE_READY: "Composition package prepared",
        SUBMITTING: "Sending composition to Kaggle",
        SUBMITTED: "Composition submitted to Kaggle",
        MONITORING: "Waiting for Kaggle execution updates",
        EXECUTION_FILES_STAGED: "Preparing files on Kaggle",
        EXECUTION_JOB_START: "Kaggle execution started",
        EXECUTION_ENVIRONMENT_PREPARATION: "Preparing the music generator",
        EXECUTION_GENERATOR_START: "Generating your music",
        EXECUTION_JOB_COMPLETE: "Music generation finished",
        DOWNLOADING_OUTPUT: "Downloading your music",
        OUTPUT_RETRIEVED: "Saving your music to the library",
        AUDIO_ARCHIVED: "Finalizing your composition",
        BATCH_ARCHIVED: "Finalizing your batch",
        PROMPT_ARCHIVED: "Saving completed compositions",
        PROMPT_RECORDED_FAILED: "Recording a failed composition",
      };
      const kaggleStatus = job.kaggle_status;
      const label = stages[job.stage] ||
        String(job.stage || "running").replaceAll("_", " ").toLowerCase();
      const waiting = job.stage === "MONITORING" &&
        kaggleStatus && kaggleStatus !== "COMPLETE";
      const seconds = job.elapsed_seconds;
      const elapsed = Number.isFinite(seconds)
        ? ` · ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s elapsed`
        : "";
      const progress = job.progress;
      const progressLabel = progress
        ? ` · ${progress.completed}/${progress.total} variations complete` +
          (progress.failed ? ` · ${progress.failed} failed` : "")
        : "";
      message((waiting
        ? `Waiting for Kaggle (${kaggleStatus})…`
        : `${label}…`) + progressLabel + elapsed);
    } else if (job.state === "complete") {
      message(`Batch finished · ${job.generated_flacs || 0} audio files collected`);
      cancelAcceptanceCheck();
    } else if (job.state === "error" || job.state === "failed") {
      message(job.error || "The composition could not be completed.");
      cancelAcceptanceCheck();
    } else {
      message("Composer ready.");
      cancelAcceptanceCheck();
    }

    activeJob = running ? job.id : null;
  }

  function lockWorkspace(reason) {
    authorized = false;
    cancelAcceptanceCheck();
    progressButton.disabled = true;
    button.disabled = true;
    workspace.hidden = true;
    pairingPanel.hidden = false;
    pairingForm.hidden = Boolean(token);
    pairingStatus.textContent = reason;
  }

  async function requestJSON(url, options = {}) {
    if (!token) throw new Error("Pair this device first.");

    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);

    const response = await fetch(url, {
      ...options,
      headers,
      cache: "no-store",
      redirect: "error"
    });

    if (response.status === 401) {
      if (localStorage.getItem(DEVICE_KEY) === token) {
        localStorage.removeItem(DEVICE_KEY);
      }
      token = null;
      lockWorkspace("Pair this device to use Audio Studio.");
      throw new Error("Device authorization invalid or revoked.");
    }

    const data = await response.json();

    if (!response.ok) {
      throw new Error(typeof data.detail === "string" ? data.detail : `HTTP ${response.status}`);
    }

    return data;
  }

  async function connectDevice() {
    const nextToken = localStorage.getItem(DEVICE_KEY);
    if (token !== nextToken) {
      localStorage.removeItem(JOB_KEY);
      lastJob = null;
      activeJob = null;
    }
    token = nextToken;
    lockWorkspace(token ? "Verifying paired device…" : "Pair this device to use Audio Studio.");

    if (!token) return;

    try {
      await requestJSON(api("/api/music/device"));
      authorized = true;
      pairingPanel.hidden = true;
      workspace.hidden = false;
      lastJob = localStorage.getItem(JOB_KEY);
      activeJob = null;
      button.disabled = false;
      progressButton.disabled = !lastJob;
      message(lastJob
        ? "Previous batch available. Select Check progress for its current status."
        : "Composer ready.");
    } catch (error) {
      lockWorkspace(error.message);
    }
  }

  pairingForm.addEventListener("submit", async event => {
    event.preventDefault();
    const codeInput = document.querySelector("#audio-pairing-code");
    const submitButton = pairingForm.querySelector("button");
    const code = codeInput.value.trim().toUpperCase();

    if (!/^[A-Z2-9]{8}$/.test(code)) {
      pairingStatus.textContent = "Enter the eight-character pairing code.";
      return;
    }

    submitButton.disabled = true;
    try {
      const body = new FormData();
      body.append("code", code);
      const response = await fetch(pairingAPI + "/pair", {
        method: "POST",
        body,
        redirect: "error"
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(typeof result.detail === "string" ? result.detail : "Pairing failed.");
      }
      if (!/^[a-f0-9]{64}$/.test(result.token || "")) {
        throw new Error("Invalid pairing response.");
      }
      localStorage.setItem(DEVICE_KEY, result.token);
      codeInput.value = "";
      await connectDevice();
    } catch (error) {
      pairingStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  async function checkProgress(acceptance = false) {
    if (!authorized || !lastJob || checking || (!acceptance && acceptanceTimer !== null)) return;
    const id = lastJob;
    checking = true;
    progressButton.disabled = true;
    try {
      const job = await requestJSON(
        api("/api/music/jobs/" + encodeURIComponent(id))
      );
      if (id !== lastJob || !authorized) return;
      render(job);
      const first = job.progress?.turns?.[0];
      if (acceptance && ["accepted", "running"].includes(job.state)) {
        const confirmed = first &&
          ["submitted", "collecting", "complete"].includes(first.state);
        if (!confirmed) {
          message(status.textContent +
            "\nKaggle acceptance not confirmed after the initial check. Use Check progress or investigate.");
        }
      }
    } catch (error) {
      message(`Progress unavailable: ${error.message}. Use Check progress to try manually.`);
    } finally {
      checking = false;
      progressButton.disabled = !authorized || !lastJob || acceptanceTimer !== null;
    }
  }

  function scheduleAcceptanceCheck(submittedAt = Date.now()) {
    cancelAcceptanceCheck();
    acceptanceTimer = setTimeout(() => {
      acceptanceTimer = null;
      void checkProgress(true);
    }, Math.max(0, 10000 - (Date.now() - submittedAt)));
    progressButton.disabled = true;
  }

  progressButton.addEventListener("click", () => {
    void checkProgress();
  });

  const pipelineChoice = document.getElementById("music-pipeline-choice");
  const pipelineSummary = document.getElementById("music-pipeline-summary");
  function updatePipelineSummary() {
    pipelineSummary.textContent = pipelineChoice.value === "sft_lm"
      ? "One turn · 1 expected recording per composition"
      : pipelineChoice.value === "turbo"
        ? "Two sequential turns · 6 expected recordings per composition"
        : "One turn · 3 expected recordings per composition";
  }
  pipelineChoice.addEventListener("change", updatePipelineSummary);
  updatePipelineSummary();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!authorized || submitting || activeJob || checking) return;
    let compositions;
    let batchTheme;
    try {
      const parsed = parseMusicBatchDocument(
        document.querySelector("#music-batch-document").value
      );
      compositions = parsed.compositions;
      batchTheme = parsed.batchTheme;
    } catch (error) {
      message(error.message);
      return;
    }

    const submittedAt = Date.now();
    submitting = true;
    button.disabled = true;
    cancelAcceptanceCheck();
    message("Sending your composition to Kaggle…");

    try {
      const job = await requestJSON(
        api("/api/music/generate-batch"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompts: compositions,
            batch_theme: batchTheme,
            route: "mixed",
            duration_seconds: Number(duration.value),
            include_sft_lm: pipelineChoice.value === "sft_lm",
            notebook_selection: ["a", "c"].includes(pipelineChoice.value) ? pipelineChoice.value : "both",
            variations: pipelineChoice.value === "turbo" ? 2 : 1,
          }),
        }
      );
      submitting = false;
      rememberJob(job.id);
      render(job);
      scheduleAcceptanceCheck(submittedAt);
    } catch (error) {
      submitting = false;
      button.disabled = !authorized;
      const conflict = error.message.match(
        /composition batch is already active: (studio_batch_[A-Za-z0-9_]+)/
      );
      if (conflict) {
        rememberJob(conflict[1]);
        activeJob = conflict[1];
        button.disabled = true;
      }
      message(`Could not start composition: ${error.message}`);
    }
  });

  window.addEventListener("storage", event => {
    if (event.key === DEVICE_KEY || event.key === null) connectDevice();
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted) connectDevice();
  });

  connectDevice();
})();


function parseMusicBatchDocument(text) {
  const entries = [];
  let current = null;
  let theme = null;
  let awaitingTheme = false;

  const normalized = text
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(/\\[ \t]*\n/g, "\n");

  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim().replace(/^[\u200B\uFEFF]+/, "").trim();
    if (awaitingTheme && line) {
      if (/^[A-Za-z_][A-Za-z0-9_]*\s*[:：]/.test(line))
        throw new Error("Missing batch theme value.");
      theme = line;
      awaitingTheme = false;
      continue;
    }

    const themeMatch = line.match(/^batch_theme\s*[:：]\s*(.*)$/i);
    const header = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[:：]\s*$/);
    const inline = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[:：]\s+(.+)$/);

    if (themeMatch) {
      if (theme !== null || awaitingTheme || current)
        throw new Error("Batch theme must appear once, before compositions.");
      if (themeMatch[1].trim()) theme = themeMatch[1].trim();
      else awaitingTheme = true;
    } else if (header || (inline && /_/.test(inline[1]))) {
      if (!theme) throw new Error("Missing batch_theme: at the beginning of the document.");
      if (current) entries.push(current);
      const match = header || inline;
      current = {
        filename: match[1],
        lines: header ? [] : [match[2]]
      };
    } else if (current) {
      current.lines.push(rawLine);
    } else if (line) {
      throw new Error("Expected batch_theme: or a composition filename:");
    }
  }

  if (current) entries.push(current);

  if (!theme || awaitingTheme) {
    throw new Error("Missing batch_theme: at the beginning of the document.");
  }

  const batchTheme = theme
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");

  if (!batchTheme || batchTheme.length > 80) {
    throw new Error("Invalid batch theme.");
  }

  if (!entries.length || entries.length > 20) {
    throw new Error("A batch must contain 1–20 compositions.");
  }

  const names = new Set();

  const compositions = entries.map((entry, index) => {
    const filename = entry.filename.toLowerCase();

    if (filename.length > 60 || !/[a-z0-9]/.test(filename))
      throw new Error(`Invalid filename: ${filename}`);

    if (names.has(filename)) {
      throw new Error(`Duplicate filename: ${filename}`);
    }

    const prompt = entry.lines.join("\n").trim();

    if (!prompt) {
      throw new Error(`Missing description for ${filename}.`);
    }

    if (Array.from(prompt).length > 2000)
      throw new Error(`Description exceeds 2000 characters: ${filename}.`);

    names.add(filename);
    return { filename, prompt };
  });

  return { batchTheme, compositions };
}

function updateMusicBatchPreview() {
  const input = document.getElementById("music-batch-document");
  const preview = document.getElementById("music-batch-preview");
  if (!input || !preview) return;

  preview.replaceChildren();
  if (!input.value.trim()) return;

  try {
    const { batchTheme, compositions } = parseMusicBatchDocument(input.value);
    const heading = document.createElement("p");
    heading.textContent = `${batchTheme} — ${compositions.length} compositions ready`;
    preview.appendChild(heading);

    const list = document.createElement("ol");
    for (const composition of compositions) {
      const item = document.createElement("li");
      item.textContent = composition.filename;
      list.appendChild(item);
    }
    preview.appendChild(list);
  } catch (error) {
    const message = document.createElement("p");
    message.textContent = error.message;
    message.setAttribute("role", "alert");
    preview.appendChild(message);
  }
}

document.getElementById("music-batch-document")
  ?.addEventListener("input", updateMusicBatchPreview);
