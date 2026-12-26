// ⋯ 메뉴에서 입력을 여는 항목을 고른 뒤의 포커스 복귀 제어 — 행 메뉴의 「+ 새 그룹…」(WP-2955)과 그룹 머리줄의 「이름 바꾸기」(WP-3673) 공용.

import { useRef } from 'react';

/**
 * ⋯ 메뉴에서 입력을 여는 항목을 골랐을 때만 메뉴가 닫히며 ⋯ 로 되돌리는 포커스를 막는다.
 * 새로 선 입력이 같은 순간 포커스를 받는데, Radix 가 메뉴를 닫은 뒤 한 틱 늦게 ⋯ 로 되돌려 입력이 포커스를 잃기 때문이다.
 * 다른 항목(위로·아래로·그룹 옮기기)은 그대로 ⋯ 로 돌아간다.
 * @param onPick 그 항목의 원래 동작(입력 열기)
 * @param focusTarget 메뉴가 닫힌 뒤 포커스를 둘 곳을 직접 정할 때 — 입력이 스스로 포커스를 지키면 생략한다.
 */
export function useMenuPickFocus(onPick: () => void, focusTarget?: () => void) {
  const picked = useRef(false);
  return {
    /** 그 항목의 onSelect 에 넘긴다 — 고른 것을 기억하고 원래 동작을 한다. */
    onPick: () => {
      picked.current = true;
      onPick();
    },
    /** DropdownMenu 의 onOpenChange — 닫히는 도중 다시 열면 닫힘 처리가 건너뛰어져 앞 선택이 남으므로 열 때마다 비운다. */
    onOpenChange: (open: boolean) => {
      if (open) picked.current = false;
    },
    /** 최상위 DropdownMenuContent 의 onCloseAutoFocus — 그 항목을 골라 닫힌 경우에만 포커스 복귀를 막고 기억을 비운다. */
    onCloseAutoFocus: (e: Event) => {
      if (!picked.current) return;
      picked.current = false;
      e.preventDefault();
      focusTarget?.();
    },
  };
}
