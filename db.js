// 노트와 녹음 조각을 휴대폰(IndexedDB)에 저장합니다.
const DB_NAME = "sermon-notes";
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("notes")) {
        db.createObjectStore("notes", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        const s = db.createObjectStore("chunks", { keyPath: "id" });
        s.createIndex("noteId", "noteId");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = "readonly") {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// 노트는 메모리에 한 벌만 두고 모든 수정이 같은 객체를 거치게 해서, 타이핑과 받아쓰기가 서로 덮어쓰지 않게 합니다.
const cache = new Map();
// 지운 노트. AI 정리나 받아쓰기가 뒤늦게 끝나도 다시 저장되지 않게 합니다.
const deleted = new Set();

export async function getNote(id) {
  if (cache.has(id)) return cache.get(id);
  const note = await wrap((await store("notes")).get(id));
  if (note) {
    note.segments ??= [];
    cache.set(id, note);
  }
  return note || null;
}

export async function allNotes() {
  const rows = await wrap((await store("notes")).getAll());
  return rows.map((n) => cache.get(n.id) || n);
}

// 저장하거나 지울 때 알림을 받습니다 (자동 백업에서 사용).
const saveFns = new Set();
const deleteFns = new Set();
export function onSave(fn) { saveFns.add(fn); }
export function onDelete(fn) { deleteFns.add(fn); }

export async function saveNote(note) {
  if (deleted.has(note.id)) return;
  note.updatedAt = Date.now();
  cache.set(note.id, note);
  await wrap((await store("notes", "readwrite")).put(note));
  for (const fn of saveFns) fn(note.id);
}

export async function deleteNote(id) {
  deleted.add(id);
  cache.delete(id);
  await wrap((await store("notes", "readwrite")).delete(id));
  for (const fn of deleteFns) fn(id);
  for (const c of await chunksOf(id)) await deleteChunk(c.id);
}

export async function putChunk(chunk) {
  if (deleted.has(chunk.noteId)) return;
  await wrap((await store("chunks", "readwrite")).put(chunk));
}

export async function getChunk(id) {
  return (await wrap((await store("chunks")).get(id))) || null;
}

export async function deleteChunk(id) {
  await wrap((await store("chunks", "readwrite")).delete(id));
}

export async function chunksOf(noteId) {
  return wrap((await store("chunks")).index("noteId").getAll(noteId));
}

export async function allChunks() {
  return wrap((await store("chunks")).getAll());
}

export async function importNotes(notes) {
  const s = await store("notes", "readwrite");
  for (const n of notes) {
    n.segments ??= [];
    deleted.delete(n.id);
    cache.set(n.id, n);
    s.put(n);
  }
  await new Promise((resolve, reject) => {
    s.transaction.oncomplete = resolve;
    s.transaction.onerror = () => reject(s.transaction.error);
  });
}
