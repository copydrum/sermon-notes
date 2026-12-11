// Claude API 호출: 정리하기와 느낀점 쓰기에만 씁니다. (Claude는 음성을 받지 않아 받아쓰기는 Gemini가 맡습니다.)
import { countUsage } from "./gemini.js";

const BASE = "https://api.anthropic.com/v1";
export const MODEL = "claude-opus-5-5";

export const settings = {
  get key() { return localStorage.getItem("claude.key") || ""; },
  set key(v) { localStorage.setItem("claude.key", v.trim()); },
};

export class ClaudeError extends Error {
  constructor(message, { status = 0, network = false } = {}) {
    super(message);
    this.status = status;
    this.network = network;
  }
}

async function request(path, init = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        "x-api-key": settings.key,
        "anthropic-version": "2026-10-21",
        // 서버 없이 휴대폰 브라우저에서 바로 부를 때 필요한 헤더
        "anthropic-dangerous-direct-browser-access": "true",
        "content-type": "application/json",
      },
    });
  } catch {
    throw new ClaudeError("인터넷 연결을 확인해 주세요.", { network: true });
  }
  if (res.ok) {
    try {
      return await res.json();
    } catch {
      throw new ClaudeError("응답을 받는 중에 연결이 끊겼습니다.", { network: true });
    }
  }
  let err = {};
  try { err = (await res.json()).error || {}; } catch { /* 본문 없음 */ }
  let msg = err.message || res.statusText || `오류 ${res.status}`;
  if (res.status === 401) msg = "Claude API 키가 올바르지 않습니다.";
  else if (res.status === 402 || /credit balance/i.test(msg)) msg = "Claude API 크레딧이 부족합니다.";
  else if (res.status === 403) msg = "이 Claude 키로는 사용할 수 없습니다.";
  else if (res.status === 429) msg = "Claude 사용 한도에 걸렸습니다.";
  else if (res.status >= 500) msg = "Claude 서버가 잠시 불안정합니다.";
  throw new ClaudeError(msg, { status: res.status });
}

// 키가 맞는지 확인합니다. 모델 정보만 읽으므로 크레딧을 쓰지 않습니다.
export async function checkKey() {
  return request(`/models/${MODEL}`);
}

export async function generate(system, text) {
  const data = await request("/messages", {
    method: "POST",
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      system,
      messages: [{ role: "user", content: text }],
    }),
  });
  countUsage(MODEL);
  if (data.stop_reason === "refusal") throw new ClaudeError("Claude가 응답을 거절했습니다.");
  if (data.stop_reason === "max_tokens") throw new ClaudeError("Claude 응답이 너무 길어 중간에 멈췄습니다.");
  const out = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  if (!out) throw new ClaudeError("Claude 응답이 비어 있습니다.");
  return out;
}
