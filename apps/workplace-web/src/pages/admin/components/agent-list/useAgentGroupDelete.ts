// 에이전트 화면 목록·계정 탭의 그룹 삭제(WP-3674) — 삭제 요청과 「지운 뒤 초점」을 잇는다.
// 확인 창을 연 ⋯ 는 머리줄과 함께 사라지므로 다음 그룹 → 이전 그룹의 ⋯ → 머리의 「+ 그룹」(모바일 머리에서 접혔으면 ⋯) 순으로 초점을 옮긴다.
import { useRef } from 'react';

import { useNeighborFocusAfterDelete } from '@/hooks/useNeighborFocusAfterDelete';

import { findGroupAddOpener } from './findGroupAddOpener';

/**
 * - remove: 삭제 요청(mutateAsync) — 그룹 목록을 다시 받은 뒤 끝난다. 실패 안내는 뮤테이션 훅이 맡는다.
 * - testIdPrefix: 그룹 부품 접두어('agent' · 'agent-account') — 머리줄 data-focus-row 와 머리 단추를 찾는 데 쓴다.
 */
export function useAgentGroupDelete(remove: (id: number) => Promise<unknown>, testIdPrefix: string) {
  const { begin, onCloseAutoFocus } = useNeighborFocusAfterDelete();
  // 지우는 중인 그룹 id — 머리줄이 사라지기 전에는 다시 지울 수 있는데, 두 번째 요청은 보내지 않는다.
  const inFlight = useRef(new Set<number>());

  const onDelete = (id: number) => {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    const move = begin(`${testIdPrefix}-group-${id}`, findGroupAddOpener(testIdPrefix));
    // mutate 의 호출별 콜백은 잇달아 지우면 앞의 것이 불리지 않아 약속으로 받는다.
    void remove(id)
      .then(move.succeeded, move.failed)
      .finally(() => inFlight.current.delete(id));
  };

  return { onDelete, onCloseAutoFocus };
}
