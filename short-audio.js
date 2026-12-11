"use strict";

class ShortAudioSelection {
  constructor() {
    this.panel = document.getElementById("short-audio-panel");
    this.button = document.getElementById("short-paste");
    this.status = document.getElementById("short-audio-status");
    this.active = false;
    this.version = 0;
    this.recording = null;
    this.refiner = document.getElementById("short-refiner");
    this.preset = document.getElementById("short-refiner-preset");
    this.refineButton = document.getElementById("short-refine-preview");
    this.refineStatus = document.getElementById("short-refine-status");
    this.refinedPlayer = document.getElementById("short-refined-player");
    this.refinedURL = null;
    this.refinedBlob = null;
    this.onSelectionChange = null;
    this.refineRequest = null;
    this.editor = new WaveformEditor(() => this.invalidateRefinement());
    this.intensity = document.getElementById("short-intensity");
    this.intensitySettings = document.getElementById("short-intensity-settings");
    this.intensityValues = new Map();
    this.preset.addEventListener("change", () => {
      this.updateIntensity();
      this.invalidateRefinement();
    });
    this.intensity.addEventListener("input", () => {
      this.intensityValues.set(this.preset.value, Number(this.intensity.value));
      this.updateIntensity();
      this.invalidateRefinement();
    });
    this.updateIntensity();
    this.refineButton.addEventListener("click", () => this.refine());
    this.refinedPlayer.addEventListener("play", () => this.editor.stop());
    document.getElementById("trim-play").addEventListener("click",
      () => this.refinedPlayer.pause(), true);
    this.button.addEventListener("click", () => this.paste());
  }

  updateIntensity() {
    this.intensitySettings.hidden = !this.preset.value;
    this.intensity.value = String(this.intensityValues.get(this.preset.value) ?? 100);
    document.getElementById("short-intensity-name").textContent =
      this.preset.selectedOptions[0]?.textContent.trim() || "Refiner";
    document.getElementById("short-intensity-value").textContent =
      `${this.intensity.value}%`;
  }

  invalidateRefinement() {
    this.updateIntensity();
    this.refineRequest?.abort();
    this.refineRequest = null;
    this.refinedPlayer.pause();
    this.refinedPlayer.removeAttribute("src");
    this.refinedPlayer.load();
    this.refinedPlayer.hidden = true;
    if (this.refinedURL) URL.revokeObjectURL(this.refinedURL);
    this.refinedURL = null;
    this.refinedBlob = null;
    this.onSelectionChange?.();
    const ready = Boolean(this.active && this.recording && this.editor.selection && !this.button.disabled);
    this.refiner.hidden = !ready;
    this.refineButton.disabled = !ready || !this.preset.value;
    if (ready && this.editor.end - this.editor.start > 180) {
      this.refineButton.disabled = true;
      this.refineStatus.textContent = "Select no more than 180 seconds for refinement.";
      return;
    }
    this.refineStatus.textContent = this.preset.value && ready
      ? "Prepare a new preview after changing the trim or refinement."
      : "";
  }

  async refine() {
    if (this.refineButton.disabled || !this.selection || !this.preset.value) return;
    this.invalidateRefinement();
    const selection = this.selection;
    const preset = this.preset.value;
    const request = new AbortController();
    this.refineRequest = request;
    this.refineButton.disabled = true;
    this.editor.stop();
    this.refineStatus.textContent = "Applying Mood Lab to the selected passage…";
    try {
      const url = new URL(this.recording.url);
      const [, owner, repository, branch, ...relative] = url.pathname.split("/");
      if (owner !== "asopozala-prog" || branch !== "main")
        throw new Error("Unsupported recording source.");
      const path = `github/${repository}/${relative.join("/")}`;
      const query = new URLSearchParams({
        path, preset, start: selection.start, end: selection.end, intensity: selection.intensity
      });
      const response = await fetch(`${API}/audio/short/refinement?${query}`, {
        headers: headers(), signal: request.signal, cache: "no-store"
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(typeof error.detail === "string" ? error.detail :
          `Refinement unavailable (HTTP ${response.status}).`);
      }
      const blob = await response.blob();
      if (request !== this.refineRequest || request.signal.aborted) return;
      if (!blob.size || !blob.type.startsWith("audio/"))
        throw new Error("Invalid refined audio response.");
      this.refinedBlob = blob;
      this.onReadyChange?.();
      this.refinedURL = URL.createObjectURL(blob);
      this.refinedPlayer.src = this.refinedURL;
      this.refinedPlayer.hidden = false;
      this.refineStatus.textContent =
        "Refined preview ready. Effects may change the clip duration. Original audio is unchanged.";
    } catch (error) {
      if (request === this.refineRequest && !request.signal.aborted)
        this.refineStatus.textContent = error.message;
    } finally {
      if (request === this.refineRequest) {
        this.refineRequest = null;
        this.refineButton.disabled = !this.selection || !this.preset.value;
      }
    }
  }

  async composerSoundtrack() {
    const selection = this.selection;
    if (!selection || this.button.disabled)
      throw new Error("Paste and trim a recording before preparing your Short.");
    if (selection.end - selection.start > 90)
      throw new Error("Select no more than 90 seconds of source audio.");

    this.editor.stop();
    this.refinedPlayer.pause();

    let blob, duration;
    if (selection.refinement) {
      blob = this.refinedBlob;
      if (!blob)
        throw new Error("Prepare the selected Mood Lab preview before preparing your Short.");
      const context = new AudioContext();
      try {
        const decoded = await context.decodeAudioData(await blob.arrayBuffer());
        duration = decoded.duration;
      } finally {
        await context.close();
      }
      if (blob !== this.refinedBlob)
        throw new Error("Refinement changed; prepare your Short again.");
    } else {
      ({blob, duration} = this.editor.exportSelectionWav(64000000));
    }

    if (!Number.isFinite(duration) || duration <= 0 || duration > 90)
      throw new Error("The final soundtrack must not exceed 90 seconds. Shorten the selection.");
    if (JSON.stringify(selection) !== JSON.stringify(this.selection))
      throw new Error("Audio selection changed; prepare your Short again.");

    return {blob, duration, selection, title: this.recording.title || "Short soundtrack"};
  }

  get selection() {
    const trim = this.editor.selection;
    return this.active && this.recording && trim
      ? {recording_id: this.recording.id, start: trim.start, end: trim.end, refinement: this.preset.value || null, ...(this.preset.value ? {intensity: Number(this.intensity.value)} : {})}
      : null;
  }

  setActive(active) {
    this.active = active;
    this.panel.hidden = !active;
    if (!active) {
      this.version++;
      this.editor.version++;
      this.editor.stop();
      this.editor.buffer = null;
      this.recording = null;
      this.preset.value = "";
      this.invalidateRefinement();
      this.button.disabled = false;
      document.getElementById("wave-editor").hidden = true;
      this.status.textContent = "Copy a recording from the Audio Narrative Library.";
    }
  }

  async resolve(id) {
    // Match the Audio Narrative Library's archive order and first-ID precedence.
    const repos = ["mushroom-audio-narrative-library",
      ...["monday", "tuesday", "wednesday", "thursday",
          "friday", "saturday", "sunday"]
        .map(day => "mushroom-audio-narrative-library-" + day)];
    const results = await Promise.all(repos.map(async (repo, index) => {
      const base = new URL(
        `https://raw.githubusercontent.com/asopozala-prog/${repo}/main/audio_narrative_catalog.json`);
      try {
        const response = await fetch(base, {cache: "no-store"});
        if (response.status === 404 && index !== 0) return {missing: true};
        if (!response.ok) throw new Error("Archive unavailable");
        const catalog = await response.json();
        if (catalog.schema !== "mushroom.audio-narrative.catalog" ||
            catalog.schema_version !== 1 || !Array.isArray(catalog.stories))
          throw new Error("Invalid archive catalog");
        const seen = new Set();
        let match = null;
        for (const story of catalog.stories) {
          for (const scene of story.scenes) {
            for (const recording of scene.recordings) {
              if (!recording.id || seen.has(recording.id) ||
                  !recording.audio?.url || !recording.audio.format)
                throw new Error("Invalid archive recording");
              seen.add(recording.id);
              if (recording.id === id) match = {recording, scene, base};
            }
          }
        }
        return {match};
      } catch {
        return {error: true};
      }
    }));

    if (results[0].error)
      throw new Error("Main audio archive unavailable. Try again.");

    const match = results.find(result => result.match)?.match;
    if (!match) {
      if (results.some(result => result.error))
        throw new Error("Some audio archives are unavailable. Try again.");
      throw new Error("Recording not found. Copy it again from the library.");
    }

    const {recording, scene, base} = match;
    const url = new URL(recording.audio.url, base);
    if (url.origin !== "https://raw.githubusercontent.com" ||
        url.username || url.password || url.search || url.hash ||
        !/^\/asopozala-prog\/mushroom-audio-narrative-library(?:-(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))?\/main\/[A-Za-z0-9_./-]+\.flac$/.test(url.pathname)) {
      throw new Error("Recording source is not supported.");
    }
    return {id: recording.id, url: url.href, title: scene.title || "Audio recording"};
  }

  async restoreSelection(saved) {
    if (!this.active || this.button.disabled) {
      throw new Error("Short audio is busy or inactive.");
    }
    const version = ++this.version;
    this.button.disabled = true;
    this.recording = null;
    this.invalidateRefinement();
    this.editor.stop();

    const ensureCurrent = () => {
      if (version !== this.version || !this.active) {
        throw new Error("Audio restoration cancelled.");
      }
    };

    try {
      const preset = saved.refinement || "";
      if (![...this.preset.options].some(option => option.value === preset)) {
        throw new Error("Saved refinement rule is unavailable.");
      }
      this.status.textContent = "Finding saved recording…";
      const recording = await this.resolve(saved.recording_id);
      ensureCurrent();
      this.status.textContent = "Restoring saved audio trim…";
      await this.editor.load(recording);
      ensureCurrent();

      if (!this.editor.buffer ||
          !Number.isFinite(saved.start) ||
          !Number.isFinite(saved.end) ||
          saved.start < 0 ||
          saved.end > this.editor.buffer.duration ||
          saved.end - saved.start < 0.1 ||
          saved.end - saved.start > 90) {
        throw new Error("Saved trim is outside the available recording.");
      }

      this.editor.setBoundary("end", saved.end);
      this.editor.setBoundary("start", saved.start);
      this.recording = recording;
      this.preset.value = preset;
      this.invalidateRefinement();

      if (preset) {
        this.intensity.value = String(saved.intensity);
        this.intensity.dispatchEvent(new Event("input", {bubbles: true}));
        this.invalidateRefinement();
      }

      this.status.textContent = recording.title + " · saved trim restored";
    } catch (error) {
      if (version === this.version && this.active) {
        this.recording = null;
        this.editor.version++;
        this.editor.stop();
        this.editor.buffer = null;
        document.getElementById("wave-editor").hidden = true;
        this.status.textContent = error.message;
      }
      throw error;
    } finally {
      if (version === this.version) {
        this.button.disabled = false;
        this.invalidateRefinement();
      }
    }
  }

  async paste() {
    if (!this.active || this.button.disabled) return;
    const version = ++this.version;
    this.button.disabled = true;
    this.invalidateRefinement();
    this.editor.stop();
    try {
      let id;
      try {
        id = (await navigator.clipboard.readText()).trim();
      } catch {
        throw new Error("Clipboard access unavailable. Allow paste access and try again.");
      }
      if (!id || id.length > 1024) throw new Error("Copy a recording from the Audio Narrative Library first.");
      if (version !== this.version || !this.active) return;
      this.status.textContent = "Finding recording…";
      const recording = await this.resolve(id);
      if (version !== this.version || !this.active) return;
      this.recording = null;
      this.status.textContent = "Loading audio…";
      await this.editor.load(recording);
      if (version !== this.version || !this.active) return;
      if (!this.editor.selection) throw new Error("Audio could not be decoded.");
      this.recording = recording;
      this.invalidateRefinement();
      this.status.textContent = recording.title;
    } catch (error) {
      if (version === this.version && this.active) {
        this.status.textContent = error.message;
      }
    } finally {
      if (version === this.version) {
        this.button.disabled = false;
        this.invalidateRefinement();
      }
    }
  }
}
