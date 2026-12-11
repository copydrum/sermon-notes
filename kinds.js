// 예배·모임 종류. 사용자가 직접 만들고 고치며, 목록은 휴대폰에 저장합니다.
import { newId } from "./db.js";

const KEY = "kinds";
const DEFAULTS = [
  { id: "sermon", name: "주일 설교" },
  { id: "study", name: "성경공부" },
  { id: "dawn", name: "새벽 예배" },
  { id: "wed", name: "수요 예배" },
  { id: "fri", name: "금요 성경공부" },
  { id: "sunpm", name: "주일 오후 특강" },
  { id: "special", name: "특강" },
];

export function allKinds() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "null");
    if (Array.isArray(list) && list.length) return list;
  } catch { /* 기본 목록 사용 */ }
  return DEFAULTS.map((k) => ({ ...k }));
}

function save(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

// 종류를 지운 뒤에도 예전 노트에는 kindLabel 로 남겨 둔 이름을 보여 줍니다.
export function kindName(note) {
  const id = note.kind || "sermon";
  return allKinds().find((k) => k.id === id)?.name
    || note.kindLabel
    || DEFAULTS.find((k) => k.id === id)?.name
    || "기타";
}

// 같은 이름이 이미 있으면 새로 만들지 않고 그것을 돌려줍니다.
export function addKind(name, id = newId()) {
  const clean = name.trim();
  if (!clean) return null;
  const list = allKinds();
  const same = list.find((k) => k.name === clean);
  if (same) return same;
  const kind = { id, name: clean };
  save([...list, kind]);
  return kind;
}

export function renameKind(id, name) {
  const clean = name.trim();
  const list = allKinds();
  if (!clean || list.some((k) => k.id !== id && k.name === clean)) return false;
  save(list.map((k) => (k.id === id ? { ...k, name: clean } : k)));
  return true;
}

export function moveUp(id) {
  const list = allKinds();
  const i = list.findIndex((k) => k.id === id);
  if (i < 1) return;
  [list[i - 1], list[i]] = [list[i], list[i - 1]];
  save(list);
}

export function removeKind(id) {
  save(allKinds().filter((k) => k.id !== id));
}

// 백업에 있던 종류를 합칩니다. 돌려주는 표로 노트의 종류를 이 휴대폰 것에 맞춥니다.
export function mergeKinds(incoming) {
  const map = new Map();
  const valid = (Array.isArray(incoming) ? incoming : []).filter((k) => k?.id && typeof k.name === "string" && k.name.trim());
  // 종류를 아직 손대지 않은 새 휴대폰이면 백업의 이름과 순서를 그대로 씁니다.
  if (valid.length && !localStorage.getItem(KEY)) {
    save(valid.map(({ id, name }) => ({ id, name })));
    return map;
  }
  for (const k of valid) {
    if (allKinds().some((x) => x.id === k.id)) continue;
    map.set(k.id, addKind(k.name, k.id).id);
  }
  return map;
}
