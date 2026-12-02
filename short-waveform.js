
class WaveformEditor {
  constructor(onChange) {
    this.onChange = onChange;
    this.el = id => document.getElementById(id);
    this.version = 0;
    this.buffer = null;
    this.context = null;
    this.player = null;
    this.start = 0;
    this.end = 0;
    for (const edge of ["start", "end"]) {
      const handle = this.el("wave-" + edge);
      handle.addEventListener("pointerdown", e => {
        if (!this.buffer) return;
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      handle.addEventListener("pointermove", e => {
        if (!handle.hasPointerCapture(e.pointerId) || !this.buffer) return;
        const rect = this.el("wave-track").getBoundingClientRect();
        this.setBoundary(edge, (e.clientX - rect.left) / rect.width * this.buffer.duration);
      });
      this.el("trim-" + edge).addEventListener("change", e =>
        this.setBoundary(edge, Number(e.target.value)));
      handle.addEventListener("keydown", e => {
        if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        this.setBoundary(edge, this[edge] + (e.key === "ArrowRight" ? 0.1 : -0.1));
      });
    }
    this.el("trim-reset").onclick = () => {
      if (!this.buffer) return;
      this.stop();
      this.start = 0;
      this.end = this.buffer.duration;
      this.render();
    };
    this.el("trim-play").onclick = () => this.preview().catch(e =>
      this.el("trim-status").textContent = e.message);
  }
  async load(source) {
    const version = ++this.version;
    this.stop();
    this.buffer = null;
    this.el("wave-editor").hidden = false;
    this.el("trim-status").textContent = "Decoding waveform…";
    this.el("trim-play").disabled = true;
    this.el("trim-reset").disabled = true;
    const canvas = this.el("wave-canvas");
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    this.onChange();
    try {
      let blob = source.file;
      if (!blob) {
        const response = await fetch(source.url);
        if (!response.ok) throw Error("Audio retrieval failed.");
        blob = await response.blob();
      }
      if (blob.size > 25000000) throw Error("Audio exceeds 25 MB.");
      this.context ||= new AudioContext();
      const buffer = await this.context.decodeAudioData(await blob.arrayBuffer());
      if (version !== this.version) return;
      if (buffer.duration < 0.05) throw Error("Audio is too short.");
      this.buffer = buffer;
      this.start = 0;
      this.end = buffer.duration;
      this.draw();
      this.el("trim-reset").disabled = false;
      this.render();
    } catch (e) {
      if (version !== this.version) return;
      this.el("trim-status").textContent = "Waveform unavailable: " + e.message;
      this.onChange();
    }
  }
  draw() {
    const canvas = this.el("wave-canvas");
    const ctx = canvas.getContext("2d");
    const {width: w, height: h} = canvas;
    const channels = Array.from({length: this.buffer.numberOfChannels},
      (_, i) => this.buffer.getChannelData(i));
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "#397b77";
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const a = Math.floor(x * this.buffer.length / w);
      const b = Math.max(a + 1, Math.floor((x + 1) * this.buffer.length / w));
      let low = 0, high = 0;
      for (const data of channels) {
        for (let i = a; i < Math.min(b, data.length); i++) {
          low = Math.min(low, data[i]);
          high = Math.max(high, data[i]);
        }
      }
      ctx.moveTo(x, h / 2 - high * h / 2);
      ctx.lineTo(x, h / 2 - low * h / 2);
    }
    ctx.stroke();
  }
  setBoundary(edge, value) {
    if (!this.buffer || !Number.isFinite(value)) return;
    this.stop();
    if (edge === "start") this.start = Math.max(0, Math.min(value, this.end - 0.05));
    else this.end = Math.min(this.buffer.duration, Math.max(value, this.start + 0.05));
    this.render();
  }
  render() {
    const duration = this.buffer.duration;
    const left = this.start / duration * 100;
    const right = this.end / duration * 100;
    this.el("wave-start").style.left = left + "%";
    this.el("wave-end").style.left = right + "%";
    this.el("wave-region").style.left = left + "%";
    this.el("wave-region").style.width = (right - left) + "%";
    this.el("trim-start").value = this.start.toFixed(3);
    this.el("trim-end").value = this.end.toFixed(3);
    this.el("trim-start").max = duration;
    this.el("trim-end").max = duration;
    this.el("trim-play").disabled = false;
    this.el("trim-status").textContent =
      `${(this.end - this.start).toFixed(2)} s selected / ${duration.toFixed(2)} s`;
    this.onChange();
  }
  exportSelectionWav(maxBytes = 4000000) {
    if (!this.buffer) throw Error("Waveform unavailable.");
    const rate = this.buffer.sampleRate;
    const channels = this.buffer.numberOfChannels;
    const first = Math.floor(this.start * rate);
    const last = Math.min(this.buffer.length, Math.floor(this.end * rate));
    const frames = last - first;
    const size = 44 + frames * channels * 2;
    if (frames < 1) throw Error("Select an audio passage.");
    if (size > maxBytes) {
      const seconds = Math.floor((maxBytes - 44) / (rate * channels * 2));
      throw Error(`Select a shorter passage (up to ${seconds} seconds for this recording).`);
    }
    const bytes = new ArrayBuffer(size);
    const view = new DataView(bytes);
    const text = (offset, value) => {
      for (let i = 0; i < value.length; i++)
        view.setUint8(offset + i, value.charCodeAt(i));
    };
    text(0, "RIFF");
    view.setUint32(4, size - 8, true);
    text(8, "WAVE");
    text(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    text(36, "data");
    view.setUint32(40, size - 44, true);
    const samples = Array.from({length: channels},
      (_, i) => this.buffer.getChannelData(i));
    let offset = 44;
    for (let i = first; i < last; i++) {
      for (const channel of samples) {
        const value = Math.max(-1, Math.min(1, channel[i]));
        view.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
        offset += 2;
      }
    }
    return {
      blob: new Blob([bytes], {type: "audio/wav"}),
      duration: frames / rate
    };
  }
  get selection() {
    return this.buffer ? {start: this.start, end: this.end} : null;
  }
  stop() {
    if (this.player) {
      try { this.player.stop(); } catch {}
      this.player = null;
    }
    this.el("trim-play").textContent = "▶ Preview selection";
  }
  async preview() {
    if (this.player) return this.stop();
    if (!this.buffer) return;
    const version = this.version;
    const buffer = this.buffer;
    await this.context.resume();
    if (version !== this.version || buffer !== this.buffer || this.player) return;
    this.el("original-player").pause();
    const player = this.context.createBufferSource();
    player.buffer = this.buffer;
    player.connect(this.context.destination);
    this.player = player;
    player.onended = () => {
      if (this.player === player) this.stop();
    };
    player.start(0, this.start, this.end - this.start);
    this.el("trim-play").textContent = "■ Stop preview";
  }
}
