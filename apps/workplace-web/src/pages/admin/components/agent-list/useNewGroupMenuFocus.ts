// 행 ⋯ 메뉴의 「+ 새 그룹…」 선택 뒤 포커스 복귀 제어(WP-2955) — 목록·계정 탭 공용.

import { useRef } from 'react';

/**
 * 행 ⋯ 메뉴에서 「+ 새 그룹…」을 골랐을 때만 메뉴가 닫히며 ⋯ 로 되돌리는 포커스를 막는다.
 * 새 그룹 줄 입력이 같은 순간 포커스를 받는데, Radix 가 메뉴를 닫은 뒤 한 틱 늦게 ⋯ 로 되돌려 입력이 포커스를 잃기 때문이다.
 * 다른 항목(위로·아래로·그룹 옮기기)은 그대로 ⋯ 로 돌아간다. 목록·계정 탭이 최상위 메뉴 Content 에 `onCloseAutoFocus` 로 단다.
 */
export function useNewGroupMenuFocus(onNewGroup: () => void) {
  const pickedNewGroup = useRef(false);
  return {
    /** AgentGroupMenu 의 onNewGroup 에 넘긴다 — 고른 것을 기억하고 원래 동작을 한다. */
    onNewGroup: () => {
      pickedNewGroup.current = true;
      onNewGroup();
    },
    /** 최상위 DropdownMenuContent 의 onCloseAutoFocus — 새 그룹을 골라 닫힌 경우에만 포커스 복귀를 막고 기억을 비운다. */
    onCloseAutoFocus: (e: Event) => {
      if (pickedNewGroup.current) {
        e.preventDefault();
        pickedNewGroup.current = false;
      }
    },
  };
}
