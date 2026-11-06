// AI가 돌려주는 간단한 마크다운(제목, 목록, 굵게, 인용)만 화면용 HTML과 공유용 텍스트로 바꿉니다.
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
}

export function mdToHtml(md) {
  const out = [];
  let list = false;
  const closeList = () => {
    if (list) out.push("</ul>");
    list = false;
  };
  for (const raw of (md || "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^\s*#{1,2}\s+(.*)$/))) {
      closeList();
      out.push(`<h2>${inline(m[1])}</h2>`);
    } else if ((m = line.match(/^\s*#{3,6}\s+(.*)$/))) {
      closeList();
      out.push(`<h3>${inline(m[1])}</h3>`);
    } else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(m[1])}</li>`);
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
