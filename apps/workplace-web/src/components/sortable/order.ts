// 정렬 표 공용 순서 계산(WP-2915) — id 배열에서 한 칸 옮기기·다른 항목 자리로 옮기기. 화면·훅과 무관한 순수 함수라 따로 테스트한다.

import { arrayMove } from '@dnd-kit/sortable';

/** 정렬 표의 한 줄 — item 은 끌어 옮기는 줄, header 는 구분 머리줄(렌더만 지원, 순서 대상 아님). */
export type SortableRow<T> = { kind: 'item'; id: string; data: T } | { kind: 'header'; id: string; data: unknown };

/**
 * id 를 delta(-1 위로 · +1 아래로) 칸 옮긴 새 순서. 목록에 없거나 맨 위·맨 아래 밖이면 null(보낼 게 없다).
 * ⋯ 메뉴의 「위로/아래로 이동」이 쓴다.
 */
export function moveBy(ids: number[], id: number, delta: -1 | 1): number[] | null {
  const from = ids.indexOf(id);
  if (from < 0) return null;
  const to = from + delta;
  if (to < 0 || to >= ids.length) return null;
  return arrayMove(ids, from, to);
}

/**
 * activeId 를 overId 가 있는 자리로 옮긴 새 순서. 둘 중 하나가 없거나 같은 자리면 null.
 * 끌어 놓기·키보드 이동의 놓기가 쓴다.
 */
export function moveTo(ids: number[], activeId: number, overId: number): number[] | null {
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  return arrayMove(ids, from, to);
}
