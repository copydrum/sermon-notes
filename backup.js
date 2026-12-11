// 노트를 사용자의 GitHub 비공개 저장소에 자동으로 백업합니다. 녹음은 빼고 글만, 노트마다 파일 하나로 저장합니다.
// 노트가 없는 새 휴대폰이 백업을 비워 버리는 일이 없도록, 사용자가 직접 지운 노트만 백업에서도 지웁니다.
import * as db from "./db.js";
import * as K from "./kinds.js";

const API = "https://api.github.com";
export const REPO = "sermon-notes-backup";
const IDLE_MS = 20 * 1000; // 마지막으로 고친 뒤 이만큼 조용하면 백업
const MAX_WAIT_MS = 2 * 60 * 1000; // 계속 적는 중이어도 이 간격마다 백업
const RETRY_MS = 5 * 60 * 1000;

const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));

export const settings = {
  get token() { return localStorage.getItem("gh.token") || ""; },
  get owner() { return localStorage.getItem("gh.owner") || ""; },
};

export const state = {
  get on() { return !!(settings.token && settings.owner); },
  get lastAt() { return read("gh.lastAt", 0); },
  error: "", // 화면에 보여 줄 마지막 오류
  stopped: false, // 키 문제처럼 다시 해도 안 되는 오류
  busy: false,
};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
function emit() { for (const fn of listeners) fn(); }

class BackupError extends Error {
  constructor(message, { status = 0, stop = false } = {}) {
    super(message);
    this.status = status;
    this.stop = stop;
  }
}

// ---- GitHub 호출 ----
async function api(path, { method = "GET", body, token = settings.token } = {}) {
  let res;
  let data = null;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      body: body && JSON.stringify(body),
    });
    data = await res.json().catch(() => null);
  } catch {
    throw new BackupError("인터넷 연결을 기다리는 중입니다.");
  }
  if (res.ok) return data;
  const limited = res.status === 429
    || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after")));
  if (res.status === 401) throw new BackupError("백업 키가 틀렸거나 기한이 지났습니다.", { status: 401, stop: true });
  if (limited) throw new BackupError("GitHub 요청이 많아 잠시 쉬었다 합니다.", { status: 429 });
  if (res.status === 403) throw new BackupError("백업 키에 쓰기 권한이 없습니다. Contents 를 Read and write 로 해 주세요.", { status: 403, stop: true });
  throw new BackupError(`GitHub 오류 ${res.status}`, { status: res.status });
}

const repoPath = () => `/repos/${encodeURIComponent(settings.owner)}/${REPO}`;

function encode(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value, null, 1));
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

function decodeText(b64) {
  const s = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
}

// 저장소 안의 파일 목록 (경로 → sha). 아직 빈 저장소면 빈 목록입니다.
async function listFiles() {
  try {
    const tree = await api(`${repoPath()}/git/trees/HEAD?recursive=1`);
    return new Map(tree.tree.filter((f) => f.type === "blob").map((f) => [f.path, f.sha]));
  } catch (e) {
    if (e.status === 404 || e.status === 409) return new Map();
    throw e;
  }
}

async function readText(sha) {
  return decodeText((await api(`${repoPath()}/git/blobs/${sha}`)).content);
}

async function readFile(sha) {
  return JSON.parse(await readText(sha));
}

async function shaOf(path) {
  return (await listFiles()).get(path);
}

async function putFile(path, value, sha, message) {
  const send = (s) => api(`${repoPath()}/contents/${path}`, {
    method: "PUT",
    body: { message, content: encode(value), ...(s ? { sha: s } : {}) },
  });
  try {
    return (await send(sha)).content.sha;
  } catch (e) {
    if (e.status !== 409 && e.status !== 422) throw e;
    // 백업에 다른 내용이 있으면(다른 휴대폰 등) 더 새것일 때는 덮어쓰지 않습니다.
    const now = await shaOf(path);
    if (now && value.updatedAt && ((await readFile(now)).updatedAt || 0) > value.updatedAt) return now;
    return (await send(now)).content.sha;
  }
}

async function removeFile(path) {
  const sha = await shaOf(path);
  if (!sha) return;
  await api(`${repoPath()}/contents/${path}`, { method: "DELETE", body: { message: "노트 삭제", sha } });
}

// ---- 백업 ----
const notePath = (id) => `notes/${encodeURIComponent(id)}.json`;

function worthSaving(n) {
  return !!(n.title || n.passage || n.memo || n.organized || n.reflection || n.hint || n.prep || n.segments?.some((s) => s.text));
}

async function pendingNotes() {
  const synced = read("gh.synced", {});
  return (await db.allNotes()).filter((n) => worthSaving(n) && (n.updatedAt || 0) !== synced[n.id]?.at);
}

export async function pendingCount() {
  return (await pendingNotes()).length + read("gh.deleted", []).length;
}

export async function hasNotes() {
  return (await db.allNotes()).some(worthSaving);
}

let timer = null;
let firstAt = 0;

function schedule(delay = IDLE_MS) {
  if (!state.on || state.stopped) return;
  firstAt ||= Date.now();
  clearTimeout(timer);
  timer = setTimeout(sync, Math.max(0, Math.min(delay, firstAt + MAX_WAIT_MS - Date.now())));
}

let running = null;
export function sync() {
  if (!state.on || state.stopped) return Promise.resolve();
  running ??= push().finally(() => { running = null; });
  return running;
}

async function push() {
  clearTimeout(timer);
  firstAt = 0;
  state.busy = true;
  emit();
  try {
    for (const id of read("gh.deleted", [])) {
      await removeFile(notePath(id));
      const synced = read("gh.synced", {});
      delete synced[id];
      write("gh.synced", synced);
      write("gh.deleted", read("gh.deleted", []).filter((x) => x !== id));
    }
    const kinds = JSON.stringify(K.allKinds());
    if (read("gh.kinds", {}).text !== kinds) {
      const sha = await putFile("kinds.json", K.allKinds(), read("gh.kinds", {}).sha, "예배 종류 저장");
      write("gh.kinds", { text: kinds, sha });
    }
    const list = await pendingNotes();
    for (const [i, n] of list.entries()) {
      if (i) await new Promise((r) => setTimeout(r, 700)); // GitHub 은 저장을 1초에 한 번쯤만 하라고 권합니다.
      const copy = structuredClone(n);
      const sha = await putFile(notePath(n.id), copy, read("gh.synced", {})[n.id]?.sha, "노트 저장");
      write("gh.synced", { ...read("gh.synced", {}), [n.id]: { at: copy.updatedAt || 0, sha } });
    }
    write("gh.lastAt", Date.now());
    state.error = "";
    state.busy = false;
    if (await pendingCount()) schedule();
  } catch (e) {
    state.error = e instanceof BackupError ? e.message : `백업 오류: ${e.message || e}`;
    state.stopped = !!e.stop;
    state.busy = false;
    if (!state.stopped) timer = setTimeout(sync, RETRY_MS);
  } finally {
    state.busy = false;
    emit();
  }
}

// ---- 불러오기 ----
// 백업 내용을 이 휴대폰 노트와 합칩니다. 휴대폰에 있는 노트가 더 최신이면 그대로 둡니다.
export async function mergeIn({ kinds, notes }) {
  const mine = new Map((await db.allNotes()).map((n) => [n.id, n.updatedAt || 0]));
  const fresh = notes.filter((n) => !mine.has(n.id) || (n.updatedAt || 0) > mine.get(n.id));
  const kindMap = K.mergeKinds(kinds);
  await db.importNotes(fresh.map((n) => ({
    ...n,
    kind: kindMap.get(n.kind) || n.kind,
    segments: (n.segments || []).map((s) => (s.status === "done" ? s : { ...s, status: "done", note: "" })),
  })));
  const back = new Set(fresh.map((n) => n.id));
  write("gh.deleted", read("gh.deleted", []).filter((id) => !back.has(id)));
  schedule();
  return { added: fresh.length, kept: notes.length - fresh.length };
}

export async function pull(onProgress) {
  const files = await listFiles();
  const dropped = new Set(read("gh.deleted", []).map(notePath));
  const paths = [...files.keys()].filter((p) => /^notes\/.+\.json$/.test(p) && !dropped.has(p));
  const notes = [];
  const shas = {};
  for (const p of paths) {
    const n = await readFile(files.get(p));
    if (!n?.id) continue;
    notes.push(n);
    shas[n.id] = { at: n.updatedAt || 0, sha: files.get(p) };
    onProgress?.(notes.length, paths.length);
  }
  const kinds = files.has("kinds.json") ? await readFile(files.get("kinds.json")) : [];
  const result = await mergeIn({ kinds, notes });
  write("gh.synced", { ...read("gh.synced", {}), ...shas });
  return result;
}

// 키를 확인하고 연결한 다음, 백업에 있던 노트를 먼저 가져오고 이 휴대폰 노트를 올립니다.
export async function connect(token, onProgress) {
  const clean = token.trim();
  const me = await api("/user", { token: clean });
  let repo;
  try {
    repo = await api(`/repos/${encodeURIComponent(me.login)}/${REPO}`, { token: clean });
  } catch (e) {
    if (e.status !== 404) throw e;
    throw new BackupError(`${REPO} 저장소를 찾지 못했습니다. 저장소를 만들었는지, 키에서 그 저장소를 골랐는지 확인해 주세요.`);
  }
  if (!repo.private) throw new BackupError("저장소가 공개로 되어 있어 연결하지 않았습니다. 비공개(Private)로 바꿔 주세요.");
  await running;
  if (settings.owner !== me.login) for (const k of ["gh.synced", "gh.kinds", "gh.deleted"]) localStorage.removeItem(k);
  localStorage.setItem("gh.token", clean);
  localStorage.setItem("gh.owner", me.login);
  state.stopped = false;
  state.error = "";
  const result = await pull(onProgress);
  await sync();
  if (state.error) throw new BackupError(state.error);
  checkInbox(true);
  return result;
}

// ---- PC 에서 보낸 예습 자료 ----
// PC 가 저장소의 inbox 폴더에 넣어 둔 글 파일을 받습니다. 받은 노트가 백업된 다음에 그 파일을 치웁니다.
const INBOX_EVERY_MS = 30 * 1000;
let inboxFn = null;
let inboxAt = 0;
let inboxRunning = null;

export function onInbox(fn) { inboxFn = fn; }

export function checkInbox(now = false) {
  if (!state.on || state.stopped || !inboxFn) return Promise.resolve();
  if (!now && Date.now() - inboxAt < INBOX_EVERY_MS) return Promise.resolve();
  inboxRunning ??= receive().finally(() => { inboxRunning = null; });
  return inboxRunning;
}

async function receive() {
  inboxAt = Date.now();
  try {
    const files = [...await listFiles()].filter(([p]) => /^inbox\/[^/]+\.(txt|md)$/i.test(p));
    if (!files.length) return;
    const got = read("gh.inbox", {}); // 이미 받은 파일 (경로 → sha)
    for (const [path, sha] of files) {
      if (got[path] === sha) continue;
      await inboxFn(await readText(sha), path.slice("inbox/".length));
      got[path] = sha;
      write("gh.inbox", got);
    }
    await running;
    await sync();
    if (state.error) return; // 다음에 열 때 치웁니다.
    for (const [path, sha] of files) {
      const url = path.split("/").map(encodeURIComponent).join("/");
      await api(`${repoPath()}/contents/${url}`, { method: "DELETE", body: { message: "예습 자료 받음", sha } });
      delete got[path];
      write("gh.inbox", got);
    }
  } catch (e) {
    // 인터넷이 없을 때 등은 조용히 넘기고 다음에 열 때 다시 확인합니다.
    if (e.stop) {
      state.error = e.message;
      state.stopped = true;
      emit();
    }
  }
}

export function start() {
  db.onSave(() => schedule());
  db.onDelete((id) => {
    if (!state.on) return;
    write("gh.deleted", [...new Set([...read("gh.deleted", []), id])]);
    schedule();
  });
  window.addEventListener("online", () => { sync(); checkInbox(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") pendingCount().then((c) => c && sync());
    else checkInbox();
  });
  sync();
  checkInbox();
}
