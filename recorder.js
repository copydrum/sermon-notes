// 마이크 녹음을 2분 단위의 독립된 조각으로 나눠 휴대폰에 저장합니다.
import { newId, putChunk } from "./db.js";

export const CHUNK_MS = 2 * 60 * 1000;
const MIN_FLUSH_MS = 15 * 1000;

function pickMime() {
  const types = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || "";
}

export function baseMime(mime) {
  return (mime || "audio/webm").split(";")[0];
}

export class Recorder {
  constructor({ onChunkStart, onChunkReady, onTick, onStop } = {}) {
    this.h = { onChunkStart, onChunkReady, onTick, onStop };
    this.stream = null;
    this.cur = null;
    this.noteId = null;
    this.startedAt = 0;
    this.lock = null;
    this.rotating = false;
    this.starting = false;
    this._onVis = () => {
      if (document.visibilityState === "visible" && this.active && (!this.lock || this.lock.released)) this._wake();
    };
  }

  get active() {
    return !!this.stream;
  }

  get elapsed() {
    return this.active ? Math.floor((Date.now() - this.startedAt) / 1000) : 0;
  }

  async start(noteId) {
    if (this.active || this.starting) return;
    this.starting = true;
    try {
      await this._open(noteId);
    } catch (e) {
      this.stream?.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.cur = null;
      throw e;
    } finally {
      this.starting = false;
    }
  }

  async _open(noteId) {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      throw new Error("이 브라우저에서는 녹음을 할 수 없습니다. 크롬으로 열어 주세요.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
    });
    this.mime = pickMime();
    this.noteId = noteId;
    this.startedAt = Date.now();
    this.stream.getAudioTracks()[0].addEventListener("ended", () => this.stop());
    await this._begin();
    this.timer = setInterval(() => this._tick(), 1000);
    document.addEventListener("visibilitychange", this._onVis);
    this._wake();
  }

  async stop() {
    if (!this.active) return;
    clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this._onVis);
    const seg = this.cur;
    this.cur = null;
    const stream = this.stream;
    this.stream = null;
    if (seg) await this._finish(seg);
    stream.getTracks().forEach((t) => t.stop());
    try { await this.lock?.release(); } catch { /* 이미 풀림 */ }
    this.lock = null;
    this.h.onStop?.();
  }

  // 지금까지 녹음된 부분을 바로 조각으로 끊어 받아쓰기에 넘깁니다 (정리하기 직전에 사용).
  async flush() {
    if (!this.active || this.rotating || !this.cur) return null;
    if (Date.now() - this.cur.chunk.startedAt < MIN_FLUSH_MS) return null;
    return this._rotate();
  }

  async _begin() {
    const chunk = {
      id: newId(),
      noteId: this.noteId,
      kind: "mic",
      mime: this.mime || "audio/webm",
      parts: [],
      state: "recording",
      startedAt: Date.now(),
      createdAt: Date.now(),
    };
    await putChunk(chunk);
    const rec = this.mime
      ? new MediaRecorder(this.stream, { mimeType: this.mime, audioBitsPerSecond: 32000 })
      : new MediaRecorder(this.stream);
    if (!this.mime) chunk.mime = rec.mimeType || "audio/webm";
    const seg = { rec, chunk, writes: Promise.resolve() };
    seg.stopped = new Promise((resolve) => { rec.onstop = resolve; });
    // 10초마다 휴대폰에 저장해 두어 앱이 갑자기 꺼져도 녹음을 잃지 않습니다.
    rec.ondataavailable = (e) => {
      if (!e.data?.size) return;
      chunk.parts.push(e.data);
      seg.writes = seg.writes.then(() => putChunk(chunk)).catch(() => {});
    };
    rec.start(10000);
    this.cur = seg;
    await this.h.onChunkStart?.(chunk);
  }

  async _rotate() {
    this.rotating = true;
    try {
      const old = this.cur;
      await this._begin();
      await this._finish(old);
      return old.chunk;
    } finally {
      this.rotating = false;
    }
  }

  async _finish(seg) {
    if (seg.rec.state !== "inactive") seg.rec.stop();
    await seg.stopped;
    await seg.writes;
    seg.chunk.state = "ready";
    seg.chunk.endedAt = Date.now();
    await putChunk(seg.chunk);
    await this.h.onChunkReady?.(seg.chunk);
  }

  _tick() {
    this.h.onTick?.(this.elapsed);
    if (this.cur && !this.rotating && Date.now() - this.cur.chunk.startedAt >= CHUNK_MS) {
      this._rotate().catch(() => {});
    }
  }

  async _wake() {
    try {
      this.lock = await navigator.wakeLock?.request("screen");
    } catch { /* 화면 꺼짐 방지를 지원하지 않음 */ }
  }
}

// ---- Gemini가 원래 형식을 못 읽을 때 쓰는 WAV 변환 ----
async function decode(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ac = new Ctx({ sampleRate: 16000 });
  try {
    return await ac.decodeAudioData(await blob.arrayBuffer());
  } finally {
    ac.close();
  }
}

function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

function mono(audio) {
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / audio.numberOfChannels;
  }
  return out;
}

// 오디오를 16kHz 모노 WAV 조각들로 바꿉니다 (pieceSec 초 단위).
export async function toWavPieces(blob, pieceSec = 300) {
  const audio = await decode(blob);
  const data = mono(audio);
  const step = audio.sampleRate * pieceSec;
  const pieces = [];
  for (let i = 0; i < data.length; i += step) {
    pieces.push(encodeWav(data.subarray(i, Math.min(data.length, i + step)), audio.sampleRate));
  }
  return pieces;
}
