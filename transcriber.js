// 녹음 조각을 하나씩 Gemini로 받아쓰는 대기열. 인터넷이 끊기거나 한도에 걸리면 조각을 보관해 두었다가 다시 시도합니다.
import { allChunks, deleteChunk, getNote, putChunk, saveNote } from "./db.js";
import * as G from "./gemini.js";
import { baseMime, toWavPieces } from "./recorder.js";

const GAP_MS = 6500; // 무료 등급 분당 10회 아래로
const listeners = new Set();

let busy = false;
let again = false;
let lastCall = 0;
let retryTimer = null;
export let paused = null; // null | "offline" | "daily" | "key"

export function onChange(fn) {
  listeners.add(fn);
}

function emit(noteId) {
  for (const fn of listeners) fn(noteId);
}

export function segmentOf(note, chunkId) {
  return note.segments.find((s) => s.chunkId === chunkId);
}

export function transcriptOf(note) {
  return note.segments
    .filter((s) => s.text?.trim())
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((s) => s.text.trim())
    .join("\n\n");
}

async function setSeg(chunk, patch) {
  const note = await getNote(chunk.noteId);
  if (!note) return null;
  let seg = segmentOf(note, chunk.id);
  if (!seg) {
    seg = { chunkId: chunk.id, startedAt: chunk.startedAt || chunk.createdAt, text: "", label: chunk.label || "" };
    note.segments.push(seg);
  }
  Object.assign(seg, patch);
  await saveNote(note);
  emit(note.id);
  return note;
}

// 녹음 조각이 새로 시작될 때 (아직 녹음 중)
export async function chunkStarted(chunk) {
  await setSeg(chunk, { status: "recording" });
}

// 녹음 조각이 끝나서 받아쓸 차례가 됐을 때
export async function chunkReady(chunk) {
  await setSeg(chunk, { status: "queued" });
  kick();
}

// 앱을 열 때: 녹음 중에 꺼진 조각을 살리고 남은 조각을 받아씁니다.
export async function recover() {
  for (const c of await allChunks()) {
    if (c.state === "recording") {
      c.state = "ready";
      await putChunk(c);
    }
    if (c.state === "ready") await setSeg(c, { status: "queued" });
  }
  kick();
}

export async function retryErrors(noteId) {
  for (const c of await allChunks()) {
    if (c.noteId === noteId && c.state === "error") {
      c.state = "ready";
      c.tries = 0;
      await putChunk(c);
      await setSeg(c, { status: "queued", error: "" });
    }
  }
  paused = null;
  kick();
}

export async function retryOne(chunkId) {
  const all = await allChunks();
  const c = all.find((x) => x.id === chunkId);
  if (!c) return;
  c.state = "ready";
  c.tries = 0;
  await putChunk(c);
  await setSeg(c, { status: "queued", error: "" });
  paused = null;
  kick();
}

export function pendingCount(note) {
  return note.segments.filter((s) => ["queued", "working", "waiting"].includes(s.status)).length;
}

// 아직 글로 옮기지 못한 녹음 (대기 중이거나 실패한 것)
export function missingCount(note) {
  return pendingCount(note) + note.segments.filter((s) => s.status === "error").length;
}

// 이 노트에서 받아쓰기를 기다리는 조각이 없어질 때까지 (최대 timeoutMs) 기다립니다.
export async function waitIdle(noteId, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const note = await getNote(noteId);
    if (!note) return;
    const left = note.segments.filter((s) => s.status === "queued" || s.status === "working").length;
    if (!left || paused) return;
    await G.sleep(1000);
  }
}

export function kick() {
  paused = null;
  clearTimeout(retryTimer);
  if (busy) {
    again = true;
    return;
  }
  pump();
}

async function nextReady() {
  const ready = (await allChunks()).filter((c) => c.state === "ready");
  ready.sort((a, b) => a.createdAt - b.createdAt);
  return ready[0] || null;
}

async function pump() {
  busy = true;
  try {
    do {
      again = false;
      for (;;) {
        if (paused) return;
        const chunk = await nextReady();
        if (!chunk) break;
        await processChunk(chunk);
      }
    } while (again);
  } finally {
    busy = false;
  }
}

async function contextFor(chunk) {
  const note = await getNote(chunk.noteId);
  if (!note) return {};
  const prev = note.segments
    .filter((s) => s.text && s.startedAt < (chunk.startedAt || chunk.createdAt))
    .sort((a, b) => a.startedAt - b.startedAt)
    .pop();
  return {
    title: note.title,
    passage: note.passage,
    preacher: note.preacher,
    before: prev ? prev.text.slice(-300) : "",
    memo: (note.memo || "").slice(-1500),
  };
}

async function throttle() {
  const wait = lastCall + GAP_MS - Date.now();
  if (wait > 0) await G.sleep(wait);
  lastCall = Date.now();
}

function isFormatError(e) {
  return e instanceof G.GeminiError && e.status === 400 && !/API 키/.test(e.message);
}

async function transcribeBlob(blob, mime, ctx) {
  try {
    await throttle();
    return await G.transcribeInline(blob, mime, ctx);
  } catch (e) {
    if (!isFormatError(e) || mime === "audio/wav") throw e;
    // Gemini가 이 녹음 형식을 못 읽으면 WAV로 바꿔 다시 보냅니다.
    const pieces = await toWavPieces(blob, 300);
    const out = [];
    for (const p of pieces) {
      await throttle();
      out.push(await G.transcribeInline(p, "audio/wav", ctx));
    }
    return out.filter(Boolean).join("\n");
  }
}

async function transcribeImported(chunk, ctx) {
  try {
    await throttle();
    return await G.transcribeFile(chunk.file, chunk.mime, ctx, (s) => setSeg(chunk, { note: s }));
  } catch (e) {
    // 형식을 못 읽거나 녹음이 길어 글이 잘리면, 5분씩 나눠 다시 받아씁니다.
    if (!isFormatError(e) && !e.truncated) throw e;
    await setSeg(chunk, { note: "나눠서 다시 받아쓰는 중" });
    const pieces = await toWavPieces(chunk.file, 300);
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      await setSeg(chunk, { note: `받아쓰는 중 ${i + 1}/${pieces.length}` });
      await throttle();
      out.push(await G.transcribeInline(pieces[i], "audio/wav", { ...ctx, before: out.at(-1)?.slice(-300) || "" }));
    }
    return out.filter(Boolean).join("\n\n");
  }
}

async function processChunk(chunk) {
  const note = await getNote(chunk.noteId);
  if (!note) {
    await deleteChunk(chunk.id);
    return;
  }
  if (!G.settings.key) {
    paused = "key";
    await setSeg(chunk, { status: "waiting", note: "설정에서 키를 넣으면 받아씁니다" });
    return;
  }
  await setSeg(chunk, { status: "working", note: "" });
  const ctx = await contextFor(chunk);
  try {
    let text;
    if (chunk.kind === "file") {
      text = await transcribeImported(chunk, ctx);
    } else {
      const blob = new Blob(chunk.parts || [], { type: baseMime(chunk.mime) });
      text = blob.size < 3000 ? "" : await transcribeBlob(blob, baseMime(chunk.mime), ctx);
    }
    chunk.state = "done";
    await putChunk(chunk);
    await setSeg(chunk, { status: "done", text, note: "", error: "" });
  } catch (e) {
    const ge = e instanceof G.GeminiError ? e : null;
    if (ge?.network) {
      paused = "offline";
      retryTimer = setTimeout(kick, 60000);
      await setSeg(chunk, { status: "waiting", note: "인터넷 연결을 기다리는 중" });
    } else if ((ge?.quota && !ge.daily) || ge?.status >= 500) {
      chunk.tries = (chunk.tries || 0) + 1;
      if (chunk.tries >= 5) {
        chunk.state = "error";
        await putChunk(chunk);
        await setSeg(chunk, { status: "error", error: ge.message, note: "" });
        return;
      }
      await putChunk(chunk);
      await setSeg(chunk, { status: "waiting", note: ge.quota ? "잠시 후 다시 시도" : "Gemini 서버가 불안정해 잠시 후 다시 시도" });
      await G.sleep(Math.max(ge.retryAfter || 0, ge.quota ? 20 : 30) * 1000);
    } else if (ge?.quota && ge.daily) {
      paused = "daily";
      await setSeg(chunk, { status: "waiting", note: "오늘 받아쓰기 한도를 다 썼습니다. 내일 다시 시도합니다" });
    } else if (ge && (ge.status === 401 || ge.status === 403 || /API 키/.test(ge.message))) {
      paused = "key";
      await setSeg(chunk, { status: "waiting", note: ge.message });
    } else {
      chunk.state = "error";
      await putChunk(chunk);
      await setSeg(chunk, { status: "error", error: e.message || String(e), note: "" });
    }
  }
}

window.addEventListener("online", () => kick());
