// AI가 돌려주는 간단한 마크다운(제목, 목록, 번호, 표, 굵게, 인용)만 화면용 HTML과 공유용 텍스트로 바꿉니다.
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
}

const isRow = (s) => /^\s*\|.*\|\s*$/.test(s || "");
const isRule = (s) => isRow(s) && /^[\s|:-]+$/.test(s) && s.includes("-");
const cells = (s) => s.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, "|")));

export function mdToHtml(md) {
  const out = [];
  let list = ""; // "" | "ul" | "ol"
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = "";
  };
  const lines = (md || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    let m;
    if (isRow(line) && isRule(lines[i + 1])) {
      closeList();
      const head = cells(line);
      out.push(`<div class="table cols-${Math.min(head.length, 4)}"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>`);
      for (i += 2; isRow(lines[i]); i++) out.push(`<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join("")}</tr>`);
      i--;
      out.push("</tbody></table></div>");
    } else if (/^\s*(-{3,}|\*{3,})$/.test(line)) {
      closeList();
      out.push("<hr>");
    } else if ((m = line.match(/^\s*#{1,2}\s+(.*)$/))) {
      closeList();
      out.push(`<h2>${inline(m[1])}</h2>`);
    } else if ((m = line.match(/^\s*#{3,6}\s+(.*)$/))) {
      closeList();
      out.push(`<h3>${inline(m[1])}</h3>`);
    } else if ((m = line.match(/^(\s*)[-*•]\s+(.*)$/))) {
      const sub = m[1].length >= 2 && list;
      if (!sub && list !== "ul") {
        closeList();
        out.push("<ul>");
        list = "ul";
      }
      out.push(`<li${sub ? ' class="sub-item"' : ""}>${inline(m[2])}</li>`);
    } else if ((m = line.match(/^\s*(\d+)[.)]\s+(.*)$/))) {
      if (list !== "ol") {
        closeList();
        out.push(`<ol start="${Number(m[1])}">`);
        list = "ol";
      }
      out.push(`<li>${inline(m[2])}</li>`);
    } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
      closeList();
      out.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join("\n");
}

export function mdToText(md) {
  return (md || "")
    .split(/\r?\n/)
    .map((l) => l
      .replace(/^\s*#{1,2}\s+/, "■ ")
      .replace(/^\s*#{3,6}\s+/, "▶ ")
      .replace(/^\s*[-*]\s+/, "· ")
      .replace(/^\s*>\s?/, "  ")
      .replace(/\*\*(.+?)\*\*/g, "$1"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
