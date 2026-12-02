"use strict";

class ShortAudioSelection {
  constructor() {
    this.panel = document.getElementById("short-audio-panel");
    this.button = document.getElementById("short-paste");
    this.status = document.getElementById("short-audio-status");
    this.active = false;
    this.version = 0;
    this.recording = null;
    this.editor = new WaveformEditor(() => {});
    this.button.addEventListener("click", () => this.paste());
  }

  get selection() {
    const trim = this.editor.selection;
    return this.active && this.recording && trim
      ? {recording_id: this.recording.id, start: trim.start, end: trim.end}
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
      this.button.disabled = false;
      document.getElementById("wave-editor").hidden = true;
      this.status.textContent = "Copy a recording from the Audio Narrative Library.";
    }
  }

  async resolve(id) {
    const base = new URL("/mushroom-audio-player/catalog.json", location.origin);
    const response = await fetch(base, {cache: "no-store"});
    if (!response.ok) throw new Error("Audio library is unavailable.");
    const catalog = await response.json();
    if (!Array.isArray(catalog.stories)) throw new Error("Invalid audio library.");
    const matches = [];
    for (const story of catalog.stories) {
      for (const scene of story.scenes || []) {
        for (const recording of scene.recordings || []) {
          if (recording.id === id) matches.push({recording, scene});
        }
      }
    }
    if (matches.length !== 1) throw new Error("Recording not found uniquely. Copy it again from the library.");
    const {recording, scene} = matches[0];
    const url = new URL(recording.audio.url, base);
    if (url.origin !== "https://raw.githubusercontent.com" ||
        url.username || url.password || url.search || url.hash ||
        !/^\/asopozala-prog\/mushroom-audio-narrative-library(?:-(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))?\/main\/[A-Za-z0-9_./-]+\.flac$/.test(url.pathname)) {
      throw new Error("Recording source is not supported.");
    }
    return {id: recording.id, url: url.href, title: scene.title || "Audio recording"};
  }

  async paste() {
    if (!this.active || this.button.disabled) return;
    const version = ++this.version;
    this.button.disabled = true;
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
      this.status.textContent = recording.title;
    } catch (error) {
      if (version === this.version && this.active) {
        this.status.textContent = error.message;
      }
    } finally {
      if (version === this.version) this.button.disabled = false;
    }
  }
}
