// 정리하기와 느낀점 쓰기. Claude 키가 있으면 Claude 로 쓰고, 안 되면 Gemini 가 대신 씁니다.
import * as C from "./claude.js";
import * as G from "./gemini.js";
import { kindName } from "./kinds.js";

export function hasKey() {
  return !!(C.settings.key || G.settings.key);
}

// onNotice: 다른 AI 나 가벼운 모델로 바꿔 쓸 때 사용자에게 알릴 말을 받습니다.
async function write(system, text, onNotice) {
  if (C.settings.key) {
    try {
      return await C.generate(system, text);
    } catch (e) {
      if (!(e instanceof C.ClaudeError) || e.network || !G.settings.key) throw e;
      onNotice?.(`${e.message} 이번에는 Gemini로 씁니다.`);
    }
  }
  return G.generateSmart(system, text, () => onNotice?.("오늘 Flash 한도를 넘어 가벼운 모델로 씁니다."));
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
  const lines = [`종류: ${kindName(note)}`, `날짜: ${note.date}`];
  if (note.title) lines.push(`제목: ${note.title}`);
  if (note.passage) lines.push(`본문: ${note.passage}`);
  if (note.preacher) lines.push(`설교자: ${note.preacher}`);
  return lines.join("\n");
}

export async function tidy(note, transcript, onNotice) {
  const memo = (note.memo || "").trim();
  const parts = [header(note)];
  parts.push(`[내가 적은 메모]\n${memo || "(없음)"}`);
  parts.push(`[녹음 받아쓰기]\n${transcript || "(없음)"}`);
  return write(TIDY_SYSTEM, parts.join("\n\n"), onNotice);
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

export async function reflect(note, transcript, onNotice) {
  const parts = [header(note)];
  if (note.organized?.trim()) {
    parts.push(`[정리된 설교 노트]\n${note.organized.trim()}`);
    if (note.memo?.trim()) parts.push(`[내가 직접 적은 메모]\n${note.memo.trim()}`);
  } else {
    parts.push(`[내가 적은 메모]\n${note.memo?.trim() || "(없음)"}`);
    parts.push(`[녹음 받아쓰기]\n${transcript || "(없음)"}`);
  }
  parts.push(`[마음에 남은 한 줄]\n${note.hint?.trim() || "(없음)"}`);
  return write(REFLECT_SYSTEM, parts.join("\n\n"), onNotice);
}
