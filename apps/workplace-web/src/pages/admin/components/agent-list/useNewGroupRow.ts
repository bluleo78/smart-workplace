import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { type GroupRow, newGroupRowIndex } from '@/components/sortable/groupedRows';

/** 방금 만든 그룹 머리줄을 강조해 두는 시간(ms). */
const HIGHLIGHT_MS = 2000;

/**
 * 목록·계정 탭이 함께 쓰는 「새 그룹 줄」 상태 — 열림(누가 열었는지)·포커스 신호·만든 뒤 머리줄 강조·표 안 끼우는 자리를 한곳에 모은다.
 * 줄 모양(testid·포커스 복귀 등)은 탭마다 달라 각 탭이 그리고, 여기는 상태·타이머·끼우기만 맡는다.
 * - request: 머리 「+ 그룹」을 누른 횟수. 바뀌면 줄을 연다(렌더 중 상태 맞추기 — 효과 없이 같은 렌더에서 반영). 탭에 들어온 때의 값은 기준으로만 삼는다.
 * - groups: 지금 그룹 목록. 만든 그룹이 여기에 나타난 뒤에야 강조를 시작한다.
 */
export function useNewGroupRow({ request, groups }: { request: number; groups: { id: number }[] }) {
  // 열린 새 그룹 줄 — ownerId 가 있으면 만든 그룹에 그 행(에이전트·계정)을 넣는다.
  const [newGroup, setNewGroup] = useState<{ ownerId?: number } | null>(null);
  const [seenRequest, setSeenRequest] = useState(request);
  // 새 그룹 줄을 열어 달라는 요청 횟수(머리 단추·행 메뉴) — 이미 열린 줄도 다시 포커스를 받게 한다.
  const [openTick, setOpenTick] = useState(0);
  if (request !== seenRequest) {
    setSeenRequest(request);
    setOpenTick((t) => t + 1);
    // 이미 열린 입력(행 ⋯ › 새 그룹…으로 연 것)이 있으면 그대로 둔다 — 새로 열면 그 행(ownerId)과 입력값이 빠진다.
    setNewGroup((cur) => cur ?? {});
  }
  // 방금 만든 그룹 머리줄 강조 — 2초 뒤 풀린다(언마운트·다음 강조 때 타이머 정리).
  const [highlightId, setHighlightId] = useState<number | null>(null);
  // 만든 직후엔 머리줄이 아직 없을 수 있다(그룹 목록 재조회 전) — 목록에 나타난 뒤에야 강조·타이머를 시작한다.
  const [pendingHighlightId, setPendingHighlightId] = useState<number | null>(null);
  if (pendingHighlightId != null && groups.some((g) => g.id === pendingHighlightId)) {
    setHighlightId(pendingHighlightId);
    setPendingHighlightId(null);
  }
  useEffect(() => {
    if (highlightId == null) return;
    const timer = setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightId]);

  // 참조를 고정한다 — 메모한 줄(계정 탭)이 처리기 때문에 다시 그려지지 않게(WP-1693).
  const open = useCallback((ownerId: number) => {
    setNewGroup({ ownerId });
    setOpenTick((t) => t + 1);
  }, []);
  const close = useCallback(() => setNewGroup(null), []);
  const markCreated = useCallback((id: number) => {
    setNewGroup(null);
    setPendingHighlightId(id);
  }, []);

  return {
    newGroup,
    openTick,
    highlightId,
    /** 행 메뉴 「새 그룹…」으로 연다 — ownerId 의 행을 만든 그룹에 넣는다. */
    open,
    close,
    /** 그룹을 만든 뒤 — 줄을 닫고 그 머리줄을 강조 대기로 둔다. */
    markCreated,
    withCreateRow: (items: (ReactNode | null)[], rows: GroupRow[], createRow: ReactNode): ReactNode[] => {
      if (!createRow) return items;
      const at = newGroupRowIndex(rows);
      return [...items.slice(0, at), createRow, ...items.slice(at)];
    },
  };
}
