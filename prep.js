// PC 에서 만든 예습 자료(.txt, .md)를 읽습니다. 맨 위에 제목·본문·종류·날짜를 적어 두면 노트 정보로 씁니다.
const MAX_BYTES = 2 * 1024 * 1024;
const KEYS = { 제목: "title", 본문: "passage", 종류: "kind", 날짜: "date" };

async function readText(file) {
  if (file.size > MAX_BYTES) throw new Error("파일이 너무 큽니다. 글로 된 .txt 파일을 골라 주세요.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = String.fromCharCode(...bytes.subarray(0, 4));
  if (head === "%PDF") throw new Error("PDF는 불러올 수 없습니다. PC에서 설교노트용 .txt 파일로 만들어 주세요.");
  if (head.startsWith("PK") || head === "\xD0\xCF\x11\xE0") throw new Error("워드·한글 파일은 불러올 수 없습니다. .txt 파일을 골라 주세요.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("euc-kr").decode(bytes); // 예전 방식으로 저장한 윈도우 메모장 파일
  }
}

function isoDate(s) {
  const m = (s || "").match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
}

export function parsePrep(text, fileName = "") {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const info = { title: "", passage: "", kind: "", date: "" };
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === "---") continue;
    const m = line.match(/^(제목|본문|종류|날짜)\s*[:：]\s*(.+)$/);
    if (!m) break;
    info[KEYS[m[1]]] = m[2].trim();
  }
  const body = lines.slice(i).join("\n").trim();
  const heading = body.match(/^#\s+(.+)$/m)?.[1].replace(/\*\*/g, "").trim();
  info.title ||= heading || fileName.replace(/\.[^.]+$/, "").replace(/\s*\(\d+\)$/, "").trim();
  info.date = isoDate(info.date);
  return { ...info, body };
}

export async function readPrep(file) {
  const prep = parsePrep(await readText(file), file.name);
  if (!prep.body) throw new Error("파일에 내용이 없습니다.");
  return prep;
}
