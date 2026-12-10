// id 집합의 증분 계산 — 편집기가 「열 때 본 집합」 대비 사용자가 바꾼 것(추가·삭제)만 서버에 보내기 위한 순수 함수(WP-2642).
// 통째로 교체(PUT)하면 편집기를 열어 둔 사이 다른 사람·AI 가 넣은 항목이 경고 없이 지워지므로, 바꾼 것만 보낸다.

/** 증분 변경 — add: 새로 고른 id, remove: 해제한 id. */
export interface IdDiff {
  add: number[];
  remove: number[];
}

/**
 * before(편집기를 연 시점의 집합)와 after(닫을 때 고른 집합)의 차이를 구한다.
 * 순서·중복은 무시하고, 입력 순서를 보존해 돌려준다. 둘 다 비면 바뀐 것이 없다.
 */
export function diffIds(before: readonly number[], after: readonly number[]): IdDiff {
  const b = new Set(before);
  const a = new Set(after);
  return {
    add: [...a].filter((id) => !b.has(id)),
    remove: [...b].filter((id) => !a.has(id)),
  };
}

/** 바뀐 것이 없는가 — true 면 요청하지 않는다. */
export function isEmptyDiff(d: IdDiff): boolean {
  return d.add.length === 0 && d.remove.length === 0;
}
