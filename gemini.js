// Gemini API 호출: 받아쓰기, 정리하기, 느낀점 쓰기.
const BASE = "https://generativelanguage.googleapis.com/v1beta";
const UPLOAD = "https://generativelanguage.googleapis.com/upload/v1beta/files";

const DEFAULT_SMART = "gemini-flash-latest";
const DEFAULT_FAST = "gemini-flash-lite-latest";

export const settings = {
  get key() { return localStorage.getItem("gemini.key") || ""; },
  set key(v) { localStorage.setItem("gemini.key", v.trim()); },
  get smart() { return localStorage.getItem("gemini.smart") || DEFAULT_SMART; },
  set smart(v) { localStorage.setItem("gemini.smart", v); },
  get fast() { return localStorage.getItem("gemini.fast") || DEFAULT_FAST; },
  set fast(v) { localStorage.setItem("gemini.fast", v); },
};

export class GeminiError extends Error {
  constructor(message, { status = 0, daily = false, retryAfter = 0, network = false } = {}) {
    super(message);
    this.status = status;
    this.daily = daily;
    this.retryAfter = retryAfter;
    this.network = network;
  }
  get quota() { return this.status === 429; }
}

// ---- 사용량 (무료 한도는 태평양 시간 자정에 초기화) ----
function quotaDay() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
}

function loadUsage() {
  try {
    const u = JSON.parse(localStorage.getItem("gemini.usage") || "{}");
    if (u.day === quotaDay()) return u;
  } catch { /* 새로 시작 */ }
  return { day: quotaDay(), counts: {} };
}

function countUsage(model) {
  const u = loadUsage();
  u.counts[model] = (u.counts[model] || 0) + 1;
  localStorage.setItem("gemini.usage", JSON.stringify(u));
}

export function usageToday() {
  return loadUsage().counts;
}

// ---- 공통 호출 ----
async function request(url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new GeminiError("인터넷 연결을 확인해 주세요.", { network: true });
  }
  if (res.ok) return res;
  let body = {};
  try { body = await res.json(); } catch { /* 본문 없음 */ }
  const err = body.error || {};
  const raw = err.message || res.statusText || "";
  const details = err.details || [];
  let retryAfter = 0;
  let daily = false;
  for (const d of details) {
    if (d.retryDelay) retryAfter = parseFloat(d.retryDelay) || 0;
    for (const v of d.violations || []) {
      if (/PerDay/i.test(v.quotaId || "")) daily = true;
    }
  }
  if (res.status === 429 && /per ?day|daily/i.test(raw)) daily = true;
  let msg = raw;
  if (res.status === 400 && /API key/i.test(raw)) msg = "API 키가 올바르지 않습니다. 설정에서 키를 확인해 주세요.";
  else if (res.status === 403) msg = "이 키로는 사용할 수 없습니다. 설정에서 키를 확인해 주세요.";
  else if (res.status === 429) msg = daily ? "오늘 무료 사용량을 다 썼습니다." : "잠시 요청이 많았습니다.";
  else if (res.status >= 500) msg = "Gemini 서버가 잠시 불안정합니다.";
  throw new GeminiError(msg, { status: res.status, daily, retryAfter });
}

function headers(json = true) {
  const h = { "x-goog-api-key": settings.key };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

export async function generate(model, system, parts) {
  if (!settings.key) throw new GeminiError("설정에서 Gemini API 키를 먼저 넣어 주세요.", { status: 401 });
  const res = await request(`${BASE}/models/${model}:generateContent`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
    }),
  });
  countUsage(model);
  const data = await res.json();
  const cand = data.candidates?.[0];
  if (!cand) {
    const why = data.promptFeedback?.blockReason;
    throw new GeminiError(why ? `AI가 응답을 거절했습니다 (${why}).` : "AI 응답이 비어 있습니다.");
  }
  const text = (cand.content?.parts || [])
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join("")
    .trim();
  if (!text && cand.finishReason && cand.finishReason !== "STOP") {
    throw new GeminiError(`AI 응답이 중간에 멈췄습니다 (${cand.finishReason}).`);
  }
  return text;
}

// 품질 모델이 오늘 한도를 넘으면 가벼운 모델로 한 번 더 시도합니다.
async function generateSmart(system, parts, onFallback) {
  try {
    return await generate(settings.smart, system, parts);
  } catch (e) {
    if (!(e instanceof GeminiError) || !e.quota || settings.fast === settings.smart) throw e;
    onFallback?.();
    return generate(settings.fast, system, parts);
  }
}

// ---- 모델 목록 ----
export async function listModels() {
  if (!settings.key) throw new GeminiError("키를 넣어 주세요.", { status: 401 });
  const names = [];
  let token = "";
  do {
    const url = `${BASE}/models?pageSize=200${token ? `&pageToken=${token}` : ""}`;
    const data = await (await request(url, { headers: headers(false) })).json();
    for (const m of data.models || []) {
      if ((m.supportedGenerationMethods || []).includes("generateContent")) {
        names.push(m.name.replace(/^models\//, ""));
      }
    }
    token = data.nextPageToken || "";
  } while (token);
  return names.filter((n) => /^gemini-/.test(n));
}

function pickLatest(names, lite) {
  const re = lite
    ? /^gemini-(\d+(?:\.\d+)?)-flash-lite(-preview[\w-]*)?$/
    : /^gemini-(\d+(?:\.\d+)?)-flash(-preview[\w-]*)?$/;
  const found = names
    .map((n) => ({ n, m: n.match(re) }))
    .filter((x) => x.m)
    .map((x) => ({ n: x.n, ver: parseFloat(x.m[1]), preview: !!x.m[2] }));
  const stable = found.filter((x) => !x.preview);
  const pool = stable.length ? stable : found;
  pool.sort((a, b) => b.ver - a.ver);
  return pool[0]?.n || null;
}

export function suggestModels(names) {
  return {
    smart: pickLatest(names, false) || (names.includes(DEFAULT_SMART) ? DEFAULT_SMART : names[0]),
    fast: pickLatest(names, true) || (names.includes(DEFAULT_FAST) ? DEFAULT_FAST : names[0]),
  };
}

// ---- 받아쓰기 ----
const TRANSCRIBE_SYSTEM = `너는 한국어 받아쓰기 전문가다.
오디오는 한국 장로교회(대한예수교장로회 고신) 예배의 설교나 성경공부 녹음의 일부다. 뒷자리에서 휴대폰으로 녹음해 소리가 작고 울림과 잡음이 있을 수 있다.

규칙:
- 들리는 말을 빠짐없이 그대로 한국어로 적는다. 요약하거나 설명을 덧붙이지 않는다.
- 성경 책 이름, 성경 인물·지명, 신학 용어(칭의, 성화, 언약, 은혜, 섭리 등)는 바른 표기로 적는다.
- 문장마다 줄을 바꾸고, 이야기 주제가 바뀌면 빈 줄을 넣는다.
- 잘 들리지 않는 부분은 지어내지 말고 (…)로 표시한다.
- 찬양이나 반주만 있고 말소리가 없으면 "(말소리 없음)"만 적는다.
- 받아쓴 글 외에 다른 말(머리말, 설명, 따옴표)은 쓰지 않는다.`;

function contextText(ctx) {
  const lines = [];
  if (ctx.title) lines.push(`설교 제목: ${ctx.title}`);
  if (ctx.passage) lines.push(`본문 말씀: ${ctx.passage}`);
  if (ctx.preacher) lines.push(`설교자: ${ctx.preacher}`);
  if (ctx.before) lines.push(`바로 앞부분의 끝 (이어지는 내용, 다시 적지 말 것):\n${ctx.before}`);
  if (ctx.memo) lines.push(`듣는 사람이 적은 메모 (단어 표기 참고용):\n${ctx.memo}`);
  return lines.join("\n\n");
}

export function cleanTranscript(text) {
  const t = (text || "").trim();
  return /^\(?말소리 없음\)?$/.test(t) ? "" : t;
}

export async function transcribeInline(blob, mime, ctx) {
  const data = await blobToBase64(blob);
  const text = await generate(settings.fast, TRANSCRIBE_SYSTEM, [
    { text: `${contextText(ctx)}\n\n이 오디오를 받아써 주세요.`.trim() },
    { inlineData: { mimeType: mime, data } },
  ]);
  return cleanTranscript(text);
}

export async function transcribeFile(file, mime, ctx, onStatus) {
  onStatus?.("파일 올리는 중");
  const uploaded = await uploadFile(file, mime);
  onStatus?.("받아쓰는 중");
  const text = await generate(settings.fast, TRANSCRIBE_SYSTEM, [
    { text: `${contextText(ctx)}\n\n이 녹음 파일 전체를 처음부터 끝까지 받아써 주세요.`.trim() },
    { fileData: { mimeType: uploaded.mimeType || mime, fileUri: uploaded.uri } },
  ]);
  return cleanTranscript(text);
}

async function uploadFile(file, mime) {
  const meta = JSON.stringify({ file: { display_name: file.name || "sermon-audio" } });
  let info = null;
  // 1) 이어 올리기 방식
  try {
    const start = await request(UPLOAD, {
      method: "POST",
      headers: {
        ...headers(),
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(file.size),
        "X-Goog-Upload-Header-Content-Type": mime,
      },
      body: meta,
    });
    const url = start.headers.get("x-goog-upload-url");
    if (url) {
      const done = await request(url, {
        method: "POST",
        headers: { "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0" },
        body: file,
      });
      info = (await done.json()).file;
    }
  } catch (e) {
    if (e instanceof GeminiError && (e.status === 401 || e.status === 403 || e.network)) throw e;
  }
  // 2) 브라우저가 업로드 주소를 못 읽으면 한 번에 올리기
  if (!info) {
    const b = "----sermon" + Math.random().toString(36).slice(2);
    const body = new Blob([
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
      `--${b}\r\nContent-Type: ${mime}\r\n\r\n`,
      file,
      `\r\n--${b}--\r\n`,
    ]);
    const res = await request(`${UPLOAD}?uploadType=multipart`, {
      method: "POST",
      headers: { "x-goog-api-key": settings.key, "Content-Type": `multipart/related; boundary=${b}` },
      body,
    });
    info = (await res.json()).file;
  }
  for (let i = 0; i < 60 && info.state === "PROCESSING"; i++) {
    await sleep(2000);
    info = await (await request(`${BASE}/${info.name}`, { headers: headers(false) })).json();
  }
  if (info.state === "FAILED") throw new GeminiError("올린 녹음 파일을 Gemini가 읽지 못했습니다.");
  return info;
}

// ---- 정리하기 ----
const TIDY_SYSTEM = `너는 고신 장로교회 성도의 설교 노트를 정리해 주는 도우미다.
사용자는 설교를 들으며 휴대폰에 급히 메모했다. 메모에는 오타, 줄임말, 끊긴 문장이 많다. 녹음 받아쓰기도 함께 올 수 있는데, 뒷자리 녹음이라 잘못 들은 단어가 있을 수 있다.
목표: 나중에 다시 읽고 점심 후 조별 나눔에서 쓸 수 있는 깔끔한 설교 노트를 만든다.

규칙:
- 메모와 받아쓰기에 있는 내용만 쓴다. 설교에 없던 해석, 예화, 성경 구절을 지어내지 않는다.
- 오타, 띄어쓰기, 잘못 들은 말(특히 성경 책 이름, 인물, 지명, 신학 용어)을 문맥에 맞게 고친다.
- 메모는 사용자가 중요하다고 느껴 직접 적은 부분이니 빠뜨리지 말고 꼭 반영한다.
- 설교가 아직 진행 중일 수 있다. 지금까지 나온 내용만 정리하고, 끝나지 않았다는 말은 쓰지 않는다.
- 쉬운 말로 간결하게 쓴다. 설교자의 말투를 흉내 내지 않는다.
- 아래 형식의 마크다운으로만 답한다. 내용이 없는 항목은 통째로 뺀다.

## 한 줄 요약
(설교의 핵심 메시지 한 문장)

## 본문 말씀
- (설교에서 읽거나 인용한 성경 구절과 그 요지)

## 설교 흐름
### 1. (소제목)
- (요점)
### 2. (소제목)
- (요점)
(설교자가 대지를 나눴으면 그 구분을 따른다)

## 기억할 말씀
> (설교자의 인상 깊은 말을 거의 그대로 2~4개)

## 적용
- (설교에서 제시한 삶의 적용)`;

function header(note) {
  const kind = note.kind === "study" ? "성경공부" : "주일 설교";
  const lines = [`종류: ${kind}`, `날짜: ${note.date}`];
  if (note.title) lines.push(`제목: ${note.title}`);
  if (note.passage) lines.push(`본문: ${note.passage}`);
  if (note.preacher) lines.push(`설교자: ${note.preacher}`);
  return lines.join("\n");
}

export async function tidy(note, transcript, onFallback) {
  const memo = (note.memo || "").trim();
  const parts = [header(note)];
  parts.push(`[내가 적은 메모]\n${memo || "(없음)"}`);
  parts.push(`[녹음 받아쓰기]\n${transcript || "(없음)"}`);
  return generateSmart(TIDY_SYSTEM, [{ text: parts.join("\n\n") }], onFallback);
}

// ---- 느낀점 ----
const REFLECT_SYSTEM = `너는 고신 장로교회 성도가 주일 점심 후 조별 나눔에서 말할 "느낀점" 초안을 써 주는 도우미다.

규칙:
- 사용자 본인의 1인칭("저는")으로, 나눔 자리에서 말하듯 자연스러운 존댓말로 쓴다.
- 2~3문단, 전체 400~600자. 소박하고 솔직하게 쓰고, 과장된 감동 표현이나 설교하는 말투는 피한다.
- 설교의 핵심 메시지 하나를 중심에 두고, 그 말씀이 내 삶에 어떻게 와닿았는지 쓴다.
- 개혁주의 신앙(하나님의 주권과 은혜, 성경 중심, 오직 믿음으로 의롭다 하심)에 맞게 쓰고, 행위로 구원받는다는 식의 표현은 쓰지 않는다.
- "마음에 남은 한 줄"이 주어지면 그것을 중심으로 쓴다.
- 사용자의 구체적인 개인사(가족, 직장 사건 등)는 지어내지 않는다. 누구나 공감할 만한 일상의 모습으로 쓴다.
- 마지막 줄은 "이번 주 실천: "으로 시작하는 구체적인 한 가지로 끝낸다.
- 마크다운 기호 없이 일반 글로 쓴다.`;

export async function reflect(note, transcript, onFallback) {
  const parts = [header(note)];
  if (note.organized?.trim()) {
    parts.push(`[정리된 설교 노트]\n${note.organized.trim()}`);
    if (note.memo?.trim()) parts.push(`[내가 직접 적은 메모]\n${note.memo.trim()}`);
  } else {
    parts.push(`[내가 적은 메모]\n${note.memo?.trim() || "(없음)"}`);
    parts.push(`[녹음 받아쓰기]\n${transcript || "(없음)"}`);
  }
  parts.push(`[마음에 남은 한 줄]\n${note.hint?.trim() || "(없음)"}`);
  return generateSmart(REFLECT_SYSTEM, [{ text: parts.join("\n\n") }], onFallback);
}

// ---- 도구 ----
export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
