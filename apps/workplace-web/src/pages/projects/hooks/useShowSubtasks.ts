// 「하위 태스크 표시」를 다시 켜는 쓰기(WP-2346 리뷰 후속) — 하위 태스크 숨김(subtasks=off)으로 목록이 비었을 때 빈 상태의 단추가 쓴다.
// 켜짐이 기본이라 URL 에서 subtasks 키만 지우고, 필터·보기·그룹·정렬은 그대로 둔다.
// 쓰는 순간의 라이브 주소를 바탕으로 쓴다 — 다른 화면 이동이 보류된 동안엔 쓰지 않는다(useWriteLiveParams, WP-2148).
import { useWriteLiveParams } from './useWriteLiveParams';

/** 「하위 태스크 표시」를 켜는 함수 — 주소에서 subtasks 키를 지운다. */
export function useShowSubtasks(): () => void {
  const writeLive = useWriteLiveParams();
  return () => {
    writeLive((live) => {
      const next = new URLSearchParams(live);
      next.delete('subtasks');
      return next;
    });
  };
}
