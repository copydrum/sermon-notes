import * as B from "./backup.js";
import * as C from "./claude.js";
import * as db from "./db.js";
import * as G from "./gemini.js";
import * as K from "./kinds.js";
import { mdToHtml, mdToText } from "./md.js";
import * as O from "./organize.js";
import { parsePrep, readPrep } from "./prep.js";
import { Recorder } from "./recorder.js";
import * as T from "./transcriber.js";

const $ = (id) => document.getElementById(id);
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

let note = null; // 열려 있는 노트
let tab = "memo";
let recNoteId = null;
let busyTidy = false;
let busyReflect = false;

// ---------- 공통 ----------
let toastTimer = null;
function toast(msg, ms = 3500) {
  const t = $("toast");
  // 창이 열려 있으면 그 안에 넣어야 창 뒤로 가려지지 않습니다.
  (document.querySelector("dialog[open]") || document.body).append(t);
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dateLabel(s) {
  const d = new Date(`${s}T00:00:00`);
  return Number.isNaN(d.getTime()) ? s : `${s} (${WEEK[d.getDay()]})`;
}

function clock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function mmss(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ms = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h ? `${h}:${ms}` : ms;
}

const saveTimers = new Map();
function saveSoon(n = note) {
  if (!n) return;
  clearTimeout(saveTimers.get(n.id));
  saveTimers.set(n.id, setTimeout(() => { saveTimers.delete(n.id); db.saveNote(n); }, 400));
}

function saveNow() {
  for (const [id, t] of saveTimers) {
    clearTimeout(t);
    db.getNote(id).then((n) => n && db.saveNote(n));
  }
  saveTimers.clear();
}

function setBusy(btn, on, label) {
  btn.disabled = on;
  btn.classList.toggle("busy", on);
  if (label) btn.textContent = label;
}

// ---------- 화면 전환 ----------
function route() {
  const m = location.hash.match(/^#\/note\/(.+)$/);
  if (m) openNote(decodeURIComponent(m[1]));
  else showList();
}

async function showList() {
  leaveOrgEdit();
  saveNow();
  note = null;
  $("noteView").hidden = true;
  $("listView").hidden = false;
  $("noteMenu").hidden = true;
  $("keyNotice").hidden = O.hasKey();
  renderRecBanner();
  renderBackupNotice();
  renderNewButtons();
  await renderList();
}

// ---------- 예배·모임 종류 ----------
function newButton(kind, cls) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = `+ ${kind.name}`;
  b.onclick = () => {
    $("kindPicker").close();
    newNote(kind.id);
  };
  return b;
}

// 첫 화면에는 목록 맨 위 두 개만 큰 버튼으로 둡니다.
function renderNewButtons() {
  const top = K.allKinds().slice(0, 2);
  $("newQuick").replaceChildren(...top.map((k, i) => newButton(k, i ? "primary alt big" : "primary big")));
}

function openPicker() {
  $("kindChoices").replaceChildren(...K.allKinds().map((k) => newButton(k, "secondary")));
  $("pickNew").value = "";
  $("kindPicker").showModal();
}

function pickNewKind() {
  const kind = K.addKind($("pickNew").value);
  if (!kind) {
    toast("종류 이름을 적어 주세요.");
    return;
  }
  $("kindPicker").close();
  newNote(kind.id);
}

function renderKindEditor() {
  const list = K.allKinds();
  $("sKinds").replaceChildren(...list.map((k, i) => {
    const li = document.createElement("li");
    const name = document.createElement("input");
    name.type = "text";
    name.maxLength = 20;
    name.value = k.name;
    name.setAttribute("aria-label", "종류 이름");
    name.onchange = () => {
      if (K.renameKind(k.id, name.value)) toast("이름을 바꿨습니다.");
      else toast("비어 있거나 이미 있는 이름입니다.");
      renderKindEditor();
    };
    onEnter(name, () => name.blur());
    const up = document.createElement("button");
    up.type = "button";
    up.className = "secondary";
    up.textContent = "↑";
    up.setAttribute("aria-label", `${k.name} 위로`);
    up.disabled = i === 0;
    up.onclick = () => { K.moveUp(k.id); renderKindEditor(); };
    const del = document.createElement("button");
    del.type = "button";
    del.className = "secondary danger";
    del.textContent = "삭제";
    del.setAttribute("aria-label", `${k.name} 삭제`);
    del.disabled = list.length === 1;
    del.onclick = () => deleteKind(k.id);
    li.append(name, up, del);
    return li;
  }));
}

function addKindInSettings() {
  const name = $("sKindNew").value.trim();
  if (!name) {
    toast("종류 이름을 적어 주세요.");
    return;
  }
  const exists = K.allKinds().some((k) => k.name === name);
  K.addKind(name);
  $("sKindNew").value = "";
  renderKindEditor();
  toast(exists ? "이미 있는 종류입니다." : `'${name}'을(를) 추가했습니다.`);
}

async function deleteKind(id) {
  const used = (await db.allNotes()).filter((n) => (n.kind || "sermon") === id);
  const name = K.kindName({ kind: id });
  const extra = used.length ? ` 이미 쓴 노트 ${used.length}개는 그대로 남습니다.` : "";
  if (!confirm(`'${name}' 종류를 목록에서 지울까요?${extra}`)) return;
  for (const n of used) {
    n.kindLabel = name;
    await db.saveNote(n);
  }
  K.removeKind(id);
  renderKindEditor();
}

// 설정 창에서 엔터를 누르면 창이 닫히는 것을 막고 대신 할 일을 합니다.
function onEnter(input, fn) {
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    fn();
  });
}

function fillKindSelect(n) {
  const id = n.kind || "sermon";
  const list = K.allKinds();
  if (!list.some((k) => k.id === id)) list.push({ id, name: K.kindName(n) }); // 목록에서 지운 종류
  $("fKind").replaceChildren(...list.map((k) => new Option(k.name, k.id)));
  $("fKind").value = id;
}

async function renderList() {
  const q = $("search").value.trim().toLowerCase();
  const notes = (await db.allNotes())
    .filter((n) => !q || [K.kindName(n), n.title, n.passage, n.preacher, n.memo, n.organized, n.reflection, n.prep, T.transcriptOf(n)]
      .some((v) => (v || "").toLowerCase().includes(q)))
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.createdAt - a.createdAt);
  const ul = $("noteList");
  ul.innerHTML = "";
  for (const n of notes) {
    const li = document.createElement("li");
    const top = document.createElement("div");
    top.className = "n-top";
    const kind = document.createElement("span");
    kind.textContent = K.kindName(n);
    kind.className = `kind ${/공부/.test(kind.textContent) ? "study" : ""}`;
    const date = document.createElement("span");
    date.textContent = dateLabel(n.date);
    top.append(kind, date);
    if (n.id === recNoteId) {
      const r = document.createElement("span");
      r.className = "danger";
      r.textContent = "● 녹음 중";
      top.append(r);
    }
    const title = document.createElement("div");
    title.className = "n-title";
    title.textContent = n.title || "(제목 없음)";
    const sub = document.createElement("div");
    sub.className = "n-sub";
    const bits = [n.passage, n.preacher].filter(Boolean);
    const state = n.reflection ? "느낀점 완료" : n.organized ? "정리됨" : n.prep ? "예습 자료" : "";
    if (state) bits.push(state);
    sub.textContent = bits.join(" · ");
    li.append(top, title, sub);
    li.onclick = () => { location.hash = `#/note/${encodeURIComponent(n.id)}`; };
    ul.append(li);
  }
  $("emptyList").hidden = notes.length > 0 || !!q;
}

function renderRecBanner() {
  const b = $("recBannerList");
  b.hidden = !recorder.active;
  if (recorder.active) b.querySelector(".rec-text").textContent = `녹음 중 ${mmss(recorder.elapsed)}`;
}

function blankNote(kind) {
  return {
    id: db.newId(),
    createdAt: Date.now(),
    date: today(),
    kind,
    title: "",
    passage: "",
    preacher: "",
    memo: "",
    segments: [],
    organized: "",
    organizedAt: 0,
    hint: "",
    reflection: "",
    reflectionAt: 0,
    prep: "",
  };
}

async function newNote(kind) {
  const n = blankNote(kind);
  await db.saveNote(n);
  location.hash = `#/note/${encodeURIComponent(n.id)}`;
}

async function openNote(id) {
  const n = await db.getNote(id);
  if (!n) {
    location.hash = "";
    return;
  }
  leaveOrgEdit(); // 고치던 정리본은 원래 노트에 저장하고 닫습니다.
  if (note && note.id !== n.id) saveNow();
  note = n;
  $("listView").hidden = true;
  $("noteView").hidden = false;
  $("noteMenu").hidden = true;
  $("fDate").value = n.date || "";
  fillKindSelect(n);
  $("fTitle").value = n.title || "";
  $("fPassage").value = n.passage || "";
  $("fPreacher").value = n.preacher || "";
  $("memo").value = n.memo || "";
  $("hint").value = n.hint || "";
  $("reflection").value = n.reflection || "";
  $("metaBox").open = !n.title && !n.memo && !n.segments.length;
  $("segments").innerHTML = "";
  segNodes.clear();
  renderMeta();
  renderSegments();
  renderPrep();
  renderOrganized();
  renderReflectionTime();
  renderRecBar();
  if (n.prep && !n.memo && !n.segments.length) showTab("prep");
  else showTab(n.memo || !n.segments.length ? "memo" : "transcript");
  window.scrollTo(0, 0);
}

function renderMeta() {
  $("noteHeading").textContent = note.title || K.kindName(note);
  const bits = [dateLabel(note.date), note.title, note.passage].filter(Boolean);
  $("metaSummary").textContent = bits.length > 1 ? bits.join(" · ") : `${K.kindName(note)} 정보 (제목, 본문)`;
}

function showTab(name) {
  tab = name;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.dataset.panel === name));
  if (name === "transcript") fitAll();
}

// ---------- 예습 자료 ----------
function renderPrep() {
  const has = !!note.prep?.trim();
  $("prepView").innerHTML = has ? mdToHtml(note.prep) : "";
  $("prepEmpty").hidden = has;
  $("prepLoad").textContent = has ? "다른 파일로 바꾸기" : "파일 불러오기";
}

let prepTarget = null; // 자료를 넣을 노트. null 이면 새 노트를 만듭니다.
function pickPrep(target) {
  prepTarget = target;
  $("prepFile").click();
}

// 파일에 적힌 종류가 목록에 없으면 성경공부 쪽에서 고릅니다.
function prepKind(name) {
  const list = K.allKinds();
  return (list.find((k) => k.name === name) || list.find((k) => /금요.*공부/.test(k.name))
    || list.find((k) => /공부/.test(k.name)) || list[0]).id;
}

// 예습 자료를 노트에 넣습니다. 노트가 없으면 새로 만들고, 이미 적은 제목·본문·메모는 건드리지 않습니다.
async function storePrep(p, target) {
  const n = target || blankNote(prepKind(p.kind));
  n.prep = p.body;
  n.title ||= p.title;
  n.passage ||= p.passage;
  if (!target && p.date) n.date = p.date;
  await db.saveNote(n);
  return n;
}

// PC 에서 보낸 자료. 같은 제목의 노트가 있으면 그 노트의 예습 자료를 새것으로 바꿉니다.
async function receivePrep(text, fileName) {
  const p = parsePrep(text, fileName);
  if (!p.body) return;
  const same = (await db.allNotes()).filter((n) => n.title === p.title);
  const found = same.find((n) => n.prep) || same[0];
  if (found?.prep === p.body) return;
  const n = await storePrep(p, found && await db.getNote(found.id));
  if (note?.id === n.id) renderPrep();
  if (!$("listView").hidden) renderList();
  toast(`PC에서 보낸 예습 자료를 받았습니다. ${p.title}`, 6000);
}

async function importPrep(file) {
  if (!file) return;
  let target = prepTarget;
  prepTarget = null;
  try {
    const p = await readPrep(file);
    if (!target) {
      const same = (await db.allNotes()).find((n) => n.prep && n.title === p.title);
      if (same && confirm(`'${p.title}' 노트가 이미 있습니다. 그 노트의 예습 자료를 새 파일로 바꿀까요?\n취소를 누르면 새 노트를 만듭니다.`)) {
        target = await db.getNote(same.id);
      }
    } else if (target.prep?.trim() && !confirm("지금 있는 예습 자료를 새 파일로 바꿀까요? 메모와 정리본은 그대로 남습니다.")) {
      return;
    }
    const n = await storePrep(p, target);
    if (note === n) {
      openNote(n.id).then(() => showTab("prep"));
    } else {
      location.hash = `#/note/${encodeURIComponent(n.id)}`;
    }
    toast("예습 자료를 저장했습니다. 인터넷이 없어도 볼 수 있습니다.");
  } catch (e) {
    toast(`불러오지 못했습니다. ${e.message || e}`, 7000);
  }
}

// ---------- 받아쓰기 ----------
const segNodes = new Map();

function segStateText(s) {
  switch (s.status) {
    case "recording": return ["녹음 중…", ""];
    case "queued": return ["받아쓰기 대기", ""];
    case "working": return [s.note || "받아쓰는 중…", ""];
    case "waiting": return [s.note || "대기 중", ""];
    case "error": return [`실패: ${s.error || ""}`, "err"];
    case "done": return [s.edited ? "직접 고침" : "완료", "ok"];
    default: return ["", ""];
  }
}

function fit(ta) {
  ta.style.height = "auto";
  ta.style.height = `${ta.scrollHeight + 2}px`;
}

function fitAll() {
  for (const { ta } of segNodes.values()) if (!ta.hidden) fit(ta);
}

function renderSegments() {
  if (!note) return;
  const box = $("segments");
  const segs = [...note.segments].sort((a, b) => a.startedAt - b.startedAt);
  const keep = new Set(segs.map((s) => s.chunkId));
  for (const [id, n] of segNodes) {
    if (!keep.has(id)) { n.el.remove(); segNodes.delete(id); }
  }
  for (const s of segs) {
    let n = segNodes.get(s.chunkId);
    if (!n) {
      const el = document.createElement("div");
      el.className = "seg";
      const head = document.createElement("div");
      head.className = "seg-head";
      const time = document.createElement("span");
      const state = document.createElement("span");
      state.className = "seg-state";
      const retry = document.createElement("button");
      retry.className = "link-btn";
      retry.textContent = "다시";
      retry.onclick = () => T.retryOne(s.chunkId);
      head.append(time, state, retry);
      const ta = document.createElement("textarea");
      ta.rows = 2;
      ta.oninput = () => {
        const seg = T.segmentOf(note, s.chunkId);
        if (!seg) return;
        seg.text = ta.value;
        seg.edited = true;
        fit(ta);
        saveSoon();
      };
      el.append(head, ta);
      n = { el, time, state, retry, ta };
      segNodes.set(s.chunkId, n);
    }
    box.append(n.el);
    n.time.textContent = s.label || clock(s.startedAt);
    const [txt, cls] = segStateText(s);
    n.state.textContent = txt;
    n.state.className = `seg-state ${cls}`;
    n.retry.hidden = s.status !== "error";
    const show = s.status === "done";
    n.ta.hidden = !show;
    if (show && document.activeElement !== n.ta && n.ta.value !== (s.text || "")) {
      n.ta.value = s.text || "";
    }
    if (show && !s.text) n.ta.placeholder = "(말소리가 없었습니다)";
    if (show && tab === "transcript") fit(n.ta);
  }
  $("noSegments").hidden = segs.length > 0;
  $("retryAll").hidden = !segs.some((s) => s.status === "error");
  const pending = T.pendingCount(note) + segs.filter((s) => s.status === "recording").length;
  $("trBadge").hidden = !pending;
  $("trBadge").textContent = pending;
  renderRecBar();
}

function renderRecBar() {
  const on = recorder.active && note && recNoteId === note.id;
  $("recBar").hidden = !on && !(note && T.pendingCount(note));
  $("recBar").querySelector(".dot").hidden = !on;
  $("recTime").textContent = on ? `녹음 중 ${mmss(recorder.elapsed)}` : "";
  const btn = $("recBtn");
  btn.classList.toggle("on", on);
  btn.textContent = on ? "■ 정지" : "● 녹음";
  if (note) {
    const p = T.pendingCount(note);
    let q = p ? `받아쓰기 대기 ${p}` : "";
    if (T.paused === "offline") q = "인터넷 연결을 기다리는 중";
    else if (T.paused === "daily") q = "오늘 받아쓰기 한도 초과";
    else if (T.paused === "key") q = "설정에서 키를 넣어 주세요";
    $("recQueue").textContent = q;
  }
}

// ---------- 녹음 ----------
const recorder = new Recorder({
  onChunkStart: (c) => T.chunkStarted(c),
  onChunkReady: (c) => T.chunkReady(c),
  onTick: () => {
    if (note && recNoteId === note.id) renderRecBar();
    if (!$("listView").hidden) renderRecBanner();
  },
  onStop: () => {
    recNoteId = null;
    renderRecBar();
    renderRecBanner();
  },
});

async function toggleRecord() {
  if (!note) return;
  if (recorder.starting) return;
  if (recorder.active) {
    if (recNoteId !== note.id) {
      if (!confirm("다른 노트에서 녹음 중입니다. 그 녹음을 멈추고 여기서 새로 녹음할까요?")) return;
    } else {
      setBusy($("recBtn"), true);
      await recorder.stop();
      setBusy($("recBtn"), false);
      renderRecBar();
      toast("녹음을 멈췄습니다. 남은 부분을 받아쓰는 중입니다.");
      return;
    }
    await recorder.stop();
  }
  try {
    recNoteId = note.id;
    setBusy($("recBtn"), true);
    await recorder.start(note.id);
    renderRecBar();
    toast(G.settings.key
      ? "녹음을 시작했습니다. 2분마다 받아쓰기가 채워집니다. 메모는 그대로 적으시면 됩니다."
      : "녹음을 시작했습니다. 설정에서 Gemini 키를 넣으면 받아쓰기가 시작됩니다.", 5000);
  } catch (e) {
    recNoteId = null;
    renderRecBar();
    const denied = e?.name === "NotAllowedError" || e?.name === "SecurityError";
    toast(denied ? "마이크 권한이 필요합니다. 크롬 주소창 옆 설정에서 마이크를 허용해 주세요." : (e.message || String(e)), 6000);
  } finally {
    setBusy($("recBtn"), false);
  }
}

// ---------- 정리 / 느낀점 ----------
function hasContent(n) {
  return !!(n.memo?.trim() || T.transcriptOf(n));
}

// 정리하기 전에 지금까지 녹음된 부분을 끊어서 받아쓰기를 기다립니다.
async function catchUpTranscript(n) {
  if (!G.settings.key) return;
  if (recorder.active && recNoteId === n.id) {
    const c = await recorder.flush();
    if (c) toast("지금까지 녹음된 부분을 받아쓰는 중입니다…", 8000);
  }
  if (n.segments.some((s) => s.status === "queued" || s.status === "working")) {
    await T.waitIdle(n.id, 90000);
  }
}

// 받아쓰기가 덜 됐으면 지금 있는 내용만으로 할지 묻습니다.
function okWithMissing(n, what) {
  const left = T.missingCount(n);
  if (!left) return true;
  if (!hasContent(n)) {
    toast("받아쓰기가 아직 끝나지 않았습니다. 받아쓰기 탭을 확인하고 다시 눌러 주세요.", 6000);
    return false;
  }
  return confirm(`아직 받아쓰지 못한 녹음이 ${left}개 있습니다. 지금 있는 내용만으로 ${what}?`);
}

function needKey() {
  if (O.hasKey()) return false;
  openSettings();
  toast("먼저 설정에서 Claude나 Gemini API 키를 넣어 주세요.");
  return true;
}

async function doTidy() {
  if (!note || busyTidy || needKey()) return;
  const n = note;
  // 예전 노트는 손으로 고쳤는지 알 수 없으므로 함께 묻습니다.
  if (n.organized?.trim() && n.organizedEdited !== false
    && !confirm("직접 고친 정리본이 있을 수 있습니다. 새로 정리한 내용으로 바꿀까요?")) return;
  const before = n.organized;
  busyTidy = true;
  setBusy($("tidyBtn"), true, "정리 중");
  $("orgEmpty").textContent = "정리하는 중입니다…";
  try {
    await catchUpTranscript(n);
    if (!(await db.getNote(n.id)) || !okWithMissing(n, "정리할까요")) return;
    if (!hasContent(n)) {
      toast("먼저 메모를 적거나 녹음해 주세요.");
      return;
    }
    const md = await O.tidy(n, T.transcriptOf(n), (msg) => toast(msg, 8000));
    if (!(await db.getNote(n.id))) return;
    if (n.organized !== before && !confirm("정리하는 동안 정리본을 고치셨습니다. 새로 정리한 내용으로 바꿀까요?")) return;
    n.organized = md;
    n.organizedEdited = false;
    n.organizedAt = Date.now();
    await db.saveNote(n);
    if (note === n) {
      leaveOrgEdit(false);
      renderOrganized();
      showTab("organized");
    }
  } catch (e) {
    toast(`정리하지 못했습니다. ${e.message || e}`, 6000);
  } finally {
    busyTidy = false;
    setBusy($("tidyBtn"), false, "정리하기");
    renderOrganized();
  }
}

async function doReflect() {
  if (!note || busyReflect || needKey()) return;
  const n = note;
  if (n.reflection?.trim() && !confirm("지금 느낀점을 새로 쓴 내용으로 바꿀까요?")) return;
  const before = n.reflection;
  busyReflect = true;
  setBusy($("reflectBtn"), true, "쓰는 중");
  showTab("reflection");
  try {
    await catchUpTranscript(n);
    if (!(await db.getNote(n.id))) return;
    if (!n.organized?.trim() && !okWithMissing(n, "느낀점을 쓸까요")) return;
    if (!hasContent(n) && !n.organized?.trim()) {
      toast("먼저 메모를 적거나 녹음해 주세요.");
      return;
    }
    const text = await O.reflect(n, T.transcriptOf(n), (msg) => toast(msg, 8000));
    if (!(await db.getNote(n.id))) return;
    if (n.reflection !== before && !confirm("쓰는 동안 느낀점을 고치셨습니다. 새로 쓴 내용으로 바꿀까요?")) return;
    n.reflection = text;
    n.reflectionAt = Date.now();
    await db.saveNote(n);
    if (note === n) {
      $("reflection").value = text;
      renderReflectionTime();
    }
  } catch (e) {
    toast(`느낀점을 쓰지 못했습니다. ${e.message || e}`, 6000);
  } finally {
    busyReflect = false;
    setBusy($("reflectBtn"), false, "느낀점 쓰기");
  }
}

function renderOrganized() {
  if (!note) return;
  const has = !!note.organized?.trim();
  $("orgView").innerHTML = has ? mdToHtml(note.organized) : "";
  $("orgEmpty").hidden = has;
  if (!busyTidy) {
    $("orgEmpty").innerHTML = "아래 <b>정리하기</b>를 누르면 메모와 받아쓴 글을 깔끔하게 정리합니다.<br>설교 중간에 여러 번 눌러도 됩니다.";
  }
  $("orgEdit").hidden = !has;
  $("orgTime").textContent = note.organizedAt ? `${clock(note.organizedAt)} 정리` : "";
}

function renderReflectionTime() {
  $("refTime").textContent = note?.reflectionAt ? `${clock(note.reflectionAt)} 작성` : "";
}

let orgEditing = false;
function enterOrgEdit() {
  orgEditing = true;
  $("orgText").value = note.organized || "";
  $("orgText").hidden = false;
  $("orgView").hidden = true;
  $("orgEdit").textContent = "고치기 완료";
}

function leaveOrgEdit(apply = true) {
  if (!orgEditing) return;
  orgEditing = false;
  if (apply && note) {
    note.organized = $("orgText").value;
    db.saveNote(note);
  }
  $("orgText").hidden = true;
  $("orgView").hidden = false;
  $("orgEdit").textContent = "직접 고치기";
  renderOrganized();
}

// ---------- 공유 / 내보내기 ----------
function shareText(n) {
  const head = [`[${dateLabel(n.date)} ${K.kindName(n)}] ${n.title || ""}`.trim()];
  if (n.passage) head.push(`본문: ${n.passage}`);
  if (n.preacher) head.push(`설교자: ${n.preacher}`);
  const parts = [head.join("\n")];
  if (n.organized?.trim()) parts.push(`■ 설교 정리\n\n${mdToText(n.organized)}`);
  else if (n.memo?.trim()) parts.push(`■ 메모\n${n.memo.trim()}`);
  if (n.reflection?.trim()) parts.push(`■ 느낀점\n${n.reflection.trim()}`);
  return parts.join("\n\n");
}

function fullText(n) {
  const parts = [shareText(n)];
  if (n.organized?.trim() && n.memo?.trim()) parts.push(`■ 내 메모\n${n.memo.trim()}`);
  const tr = T.transcriptOf(n);
  if (tr) parts.push(`■ 받아쓰기\n${tr}`);
  return parts.join("\n\n");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("복사했습니다.");
  } catch {
    toast("복사하지 못했습니다.");
  }
}

function download(name, text, type = "text/plain;charset=utf-8") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function menuAction(act) {
  $("noteMenu").hidden = true;
  if (!note) return;
  if (act === "share") {
    const text = shareText(note);
    if (navigator.share) {
      try { await navigator.share({ title: note.title || "설교 노트", text }); } catch { /* 취소 */ }
    } else {
      copyText(text);
    }
  } else if (act === "copy") {
    copyText(fullText(note));
  } else if (act === "download") {
    download(`${note.date} ${note.title || K.kindName(note)}.txt`, fullText(note));
  } else if (act === "import") {
    $("importFile").click();
  } else if (act === "prep") {
    pickPrep(note);
  } else if (act === "delete") {
    if (!confirm("이 노트를 지울까요? 되돌릴 수 없습니다.")) return;
    if (recNoteId === note.id) await recorder.stop();
    await db.deleteNote(note.id);
    note = null;
    location.hash = "";
  }
}

function audioMime(file) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const map = {
    m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", mp3: "audio/mp3", wav: "audio/wav",
    ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", webm: "audio/webm",
    amr: "audio/amr", "3gp": "audio/3gpp",
  };
  return map[ext] || file.type || "audio/mp4";
}

async function importAudio(file) {
  if (!file || !note) return;
  const chunk = {
    id: db.newId(),
    noteId: note.id,
    kind: "file",
    file,
    mime: audioMime(file),
    label: `불러온 파일: ${file.name}`,
    state: "ready",
    startedAt: file.lastModified || Date.now(),
    createdAt: Date.now(),
  };
  await db.putChunk(chunk);
  await T.chunkReady(chunk);
  showTab("transcript");
  toast(G.settings.key ? "녹음 파일을 받아쓰는 중입니다. 긴 파일은 몇 분 걸릴 수 있어요." : "설정에서 키를 넣으면 받아쓰기를 시작합니다.", 5000);
}

// ---------- 설정 ----------
function fillSelect(sel, names, value) {
  sel.innerHTML = "";
  const list = [...new Set([value, ...names].filter(Boolean))];
  for (const n of list) {
    const o = document.createElement("option");
    o.value = n;
    o.textContent = n;
    sel.append(o);
  }
  sel.value = value;
}

function cachedModels() {
  try { return JSON.parse(localStorage.getItem("gemini.models") || "[]"); } catch { return []; }
}

function renderUsage() {
  const u = G.usageToday();
  const ul = $("sUsage");
  ul.innerHTML = "";
  const names = Object.keys(u);
  if (!names.length) {
    const li = document.createElement("li");
    li.textContent = "아직 사용하지 않았습니다.";
    ul.append(li);
  }
  for (const n of names) {
    const li = document.createElement("li");
    li.textContent = `${n}: ${u[n]}회`;
    ul.append(li);
  }
}

async function renderStorage() {
  const chunks = await db.allChunks();
  let bytes = 0;
  for (const c of chunks) {
    if (c.kind === "file") bytes += c.file?.size || 0;
    else for (const p of c.parts || []) bytes += p.size || 0;
  }
  const mb = (bytes / 1048576).toFixed(1);
  $("sStorage").textContent = `녹음 보관 ${chunks.length}조각 · ${mb}MB`;
}

let keyAtOpen = "";
function openSettings() {
  keyAtOpen = G.settings.key;
  $("sClaudeKey").value = C.settings.key;
  $("sClaudeStatus").textContent = C.settings.key ? "키가 저장되어 있습니다." : "";
  $("sKey").value = G.settings.key;
  $("sStatus").textContent = G.settings.key ? "키가 저장되어 있습니다." : "";
  fillSelect($("sSmart"), cachedModels(), G.settings.smart);
  fillSelect($("sFast"), cachedModels(), G.settings.fast);
  renderUsage();
  renderKindEditor();
  $("sKindNew").value = "";
  $("sGhToken").value = B.settings.token;
  $("ghHelp").open = !B.state.on;
  renderBackupStatus();
  renderStorage();
  $("settings").showModal();
}

async function checkClaudeKey() {
  const key = $("sClaudeKey").value.trim();
  if (!key) {
    $("sClaudeStatus").textContent = "키를 넣어 주세요.";
    return;
  }
  C.settings.key = key;
  setBusy($("sClaudeCheck"), true);
  $("sClaudeStatus").textContent = "확인하는 중…";
  try {
    await C.checkKey();
    $("sClaudeStatus").textContent = "키 확인 완료. 이제 정리하기와 느낀점은 Claude가 씁니다.";
  } catch (e) {
    $("sClaudeStatus").textContent = `확인 실패: ${e.message || e}`;
  } finally {
    setBusy($("sClaudeCheck"), false);
  }
}

async function checkKey() {
  const key = $("sKey").value.trim();
  if (!key) {
    $("sStatus").textContent = "키를 넣어 주세요.";
    return;
  }
  G.settings.key = key;
  setBusy($("sCheck"), true);
  $("sStatus").textContent = "확인하는 중…";
  try {
    const names = await G.listModels();
    localStorage.setItem("gemini.models", JSON.stringify(names));
    const pick = G.suggestModels(names);
    G.settings.smart = pick.smart;
    G.settings.fast = pick.fast;
    fillSelect($("sSmart"), names, pick.smart);
    fillSelect($("sFast"), names, pick.fast);
    $("sStatus").textContent = `키 확인 완료. 받아쓰기는 ${pick.fast}, 예비 정리는 ${pick.smart}로 정했습니다.`;
    T.kick();
  } catch (e) {
    $("sStatus").textContent = `확인 실패: ${e.message || e}`;
  } finally {
    setBusy($("sCheck"), false);
  }
}

async function backup() {
  const notes = await db.allNotes();
  const data = { app: "sermon-notes", version: 1, exportedAt: new Date().toISOString(), kinds: K.allKinds(), notes };
  download(`설교노트 백업 ${today()}.json`, JSON.stringify(data, null, 1), "application/json");
}

function mergedText({ added, kept }) {
  return `노트 ${added}개를 불러왔습니다.${kept ? ` ${kept}개는 휴대폰에 있는 내용이 같거나 더 최신이라 그대로 두었습니다.` : ""}`;
}

// 첫 화면 안내: 백업이 꺼져 있거나 멈췄을 때만 보여 줍니다.
async function renderBackupNotice() {
  let msg = "";
  if (B.state.on) {
    if (B.state.stopped) msg = `자동 백업이 멈췄습니다. ${B.state.error}`;
  } else if (await B.hasNotes()) {
    msg = "노트가 이 휴대폰에만 있습니다. 자동 백업을 켜면 크롬을 지워도 남습니다.";
  }
  $("backupNoticeText").textContent = msg;
  $("backupNotice").hidden = !msg;
}

async function renderBackupStatus() {
  if (connecting) return;
  const el = $("sGhStatus");
  if (!B.state.on) {
    el.textContent = "자동 백업이 꺼져 있습니다.";
    return;
  }
  const left = await B.pendingCount();
  const bits = [];
  if (B.state.busy) bits.push("백업하는 중…");
  else if (B.state.error) bits.push(B.state.error);
  else bits.push("자동 백업 켜짐.");
  if (B.state.lastAt) bits.push(`마지막 백업 ${new Date(B.state.lastAt).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })}.`);
  if (left) bits.push(`아직 백업하지 못한 노트 ${left}개.`);
  el.textContent = bits.join(" ");
}

let connecting = false;
async function connectBackup() {
  const token = $("sGhToken").value.trim();
  if (connecting) return;
  if (!token) {
    $("sGhStatus").textContent = "백업 키를 넣어 주세요.";
    return;
  }
  connecting = true;
  setBusy($("sGhConnect"), true);
  $("sGhStatus").textContent = "연결하는 중…";
  let msg;
  try {
    const r = await B.connect(token, (i, n) => { $("sGhStatus").textContent = `백업에서 불러오는 중 ${i}/${n}`; });
    msg = `연결했습니다. ${r.added ? `${mergedText(r)} ` : ""}앞으로 노트를 쓰면 자동으로 백업됩니다.`;
    toast(msg, 6000);
    renderKindEditor();
    if (!$("listView").hidden) renderList();
  } catch (e) {
    msg = `연결하지 못했습니다. ${e.message || e}`;
  } finally {
    connecting = false;
    setBusy($("sGhConnect"), false);
    $("sGhStatus").textContent = msg;
    renderBackupNotice();
  }
}

async function restore(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "sermon-notes" || !Array.isArray(data.notes)) throw new Error("설교 노트 백업 파일이 아닙니다.");
    toast(mergedText(await B.mergeIn(data)), 6000);
    renderKindEditor();
    if (!$("listView").hidden) renderList();
  } catch (e) {
    toast(`불러오지 못했습니다. ${e.message || e}`, 6000);
  }
}

async function cleanAudio() {
  const done = (await db.allChunks()).filter((c) => c.state === "done");
  if (!done.length) {
    toast("지울 녹음이 없습니다.");
    return;
  }
  if (!confirm(`받아쓰기가 끝난 녹음 ${done.length}조각을 지울까요? 받아쓴 글은 그대로 남습니다.`)) return;
  for (const c of done) await db.deleteChunk(c.id);
  renderStorage();
  toast("녹음을 지웠습니다.");
}

// ---------- 이벤트 연결 ----------
function bindField(id, key, after) {
  $(id).addEventListener("input", () => {
    if (!note) return;
    note[key] = $(id).value;
    saveSoon();
    after?.();
  });
}

function init() {
  $("newOther").onclick = openPicker;
  $("newPrep").onclick = () => pickPrep(null);
  $("prepLoad").onclick = () => pickPrep(note);
  $("prepFile").onchange = (e) => { importPrep(e.target.files[0]); e.target.value = ""; };
  $("pickNewBtn").onclick = pickNewKind;
  onEnter($("pickNew"), pickNewKind);
  $("pickClose").onclick = () => $("kindPicker").close();
  $("kindPicker").addEventListener("close", () => document.body.append($("toast")));
  $("sKindAdd").onclick = addKindInSettings;
  onEnter($("sKindNew"), addKindInSettings);
  $("search").oninput = () => renderList();
  $("openSettings").onclick = openSettings;
  $("keyNoticeBtn").onclick = openSettings;
  $("gotoRecNote").onclick = () => { if (recNoteId) location.hash = `#/note/${encodeURIComponent(recNoteId)}`; };

  $("backBtn").onclick = () => {
    leaveOrgEdit();
    if (history.length > 1 && location.hash) history.back();
    else location.hash = "";
  };
  $("menuBtn").onclick = (e) => {
    e.stopPropagation();
    $("noteMenu").hidden = !$("noteMenu").hidden;
  };
  document.addEventListener("click", (e) => {
    if (!$("noteMenu").hidden && !$("noteMenu").contains(e.target)) $("noteMenu").hidden = true;
  });
  $("noteMenu").querySelectorAll("button").forEach((b) => { b.onclick = () => menuAction(b.dataset.act); });
  $("importFile").onchange = (e) => { importAudio(e.target.files[0]); e.target.value = ""; };

  bindField("fDate", "date", renderMeta);
  bindField("fKind", "kind", renderMeta);
  bindField("fTitle", "title", renderMeta);
  bindField("fPassage", "passage", renderMeta);
  bindField("fPreacher", "preacher");
  bindField("memo", "memo");
  bindField("hint", "hint");
  bindField("reflection", "reflection");

  document.querySelectorAll(".tab").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.tab !== "organized") leaveOrgEdit();
      showTab(b.dataset.tab);
    };
  });
  $("orgEdit").onclick = () => (orgEditing ? leaveOrgEdit() : enterOrgEdit());
  $("orgText").addEventListener("input", () => {
    if (note) { note.organized = $("orgText").value; note.organizedEdited = true; saveSoon(); }
  });
  $("retryAll").onclick = () => note && T.retryErrors(note.id);

  $("recBtn").onclick = toggleRecord;
  $("tidyBtn").onclick = doTidy;
  $("reflectBtn").onclick = doReflect;

  $("sClaudeCheck").onclick = checkClaudeKey;
  $("sCheck").onclick = checkKey;
  $("sSmart").onchange = () => { G.settings.smart = $("sSmart").value; };
  $("sFast").onchange = () => { G.settings.fast = $("sFast").value; };
  $("sGhConnect").onclick = connectBackup;
  onEnter($("sGhToken"), connectBackup);
  $("backupNoticeBtn").onclick = () => {
    openSettings();
    $("sBackupHead").scrollIntoView();
  };
  B.onChange(() => {
    if ($("settings").open) renderBackupStatus();
    if (!$("listView").hidden) renderBackupNotice();
  });
  $("sBackup").onclick = backup;
  $("sRestore").onclick = () => $("restoreFile").click();
  $("restoreFile").onchange = (e) => { restore(e.target.files[0]); e.target.value = ""; };
  $("sCleanAudio").onclick = cleanAudio;
  $("settings").addEventListener("close", () => {
    document.body.append($("toast"));
    C.settings.key = $("sClaudeKey").value;
    const gh = $("sGhToken").value.trim();
    if (gh && gh !== B.settings.token) connectBackup(); // 붙여 넣기만 하고 닫아도 연결합니다.
    else B.sync();
    const k = $("sKey").value.trim();
    if (k !== G.settings.key) G.settings.key = k;
    if (G.settings.key !== keyAtOpen) T.kick();
    $("keyNotice").hidden = O.hasKey();
    if (!$("listView").hidden) {
      renderNewButtons();
      renderList();
    } else if (note) {
      fillKindSelect(note);
      renderMeta();
    }
  });

  T.onChange((noteId) => {
    if (note && note.id === noteId) renderSegments();
  });

  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });
  window.addEventListener("pagehide", saveNow);
  window.addEventListener("beforeunload", (e) => {
    if (recorder.active) { e.preventDefault(); e.returnValue = ""; }
  });

  if ("serviceWorker" in navigator) navigator.serviceWorker.register(`sw.js?v=${window.APP_VERSION}`).catch(() => {});
  navigator.storage?.persist?.().catch(() => {});

  route();
  T.recover();
  B.onInbox(receivePrep);
  B.start();
  window.appReady = true;
  sessionStorage.removeItem("retried");
}

init();
