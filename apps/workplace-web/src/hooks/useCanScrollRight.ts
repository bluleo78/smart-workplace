// src/hooks/useCanScrollRight.ts
// 가로 스크롤 영역의 오른쪽 넘침 페이드 — FilterLine(WP-1355)에서 옮겨 와 ToggleChips(WP-3009)와 함께 쓴다.
import { type RefObject, useEffect, useRef, useState } from 'react';

/**
 * 가로 스크롤 영역이 「오른쪽으로 더 스크롤될 수 있는가」를 알려 준다 — 넘침 페이드를 띄울 때만 쓴다(필터 줄 규칙 5).
 * 크기 변화(영역·직계 자식)와 스크롤 때는 바로, 렌더 때는 paint 이후(rAF 두 겹)에 다시 잰다(아래 schedule — WP-2793).
 * 끝에 닿으면(1px 오차 허용) false.
 */
export function useCanScrollRight(ref: RefObject<HTMLElement | null>) {
  const [can, setCan] = useState(false);
  const measure = () => {
    const el = ref.current;
    setCan(!!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  };
  // 아직 잼으로 이어지지 않은 rAF 예약 — 비어 있지 않으면 다시 예약하지 않는다(프레임 안 중복 잼 방지).
  const scheduled = useRef<number | null>(null);
  // 잼을 그린 다음 프레임으로 미룬다 — 커밋 직후(레이아웃 effect)에 폭을 읽으면 읽는 순간 문서 전체 강제
  // 재레이아웃·스타일 재계산이 JS 작업 안에서 터져, 메일 목록 첫 진입의 긴 작업(≥200ms) 최대 기여가 됐다(WP-2793).
  // 두 겹인 이유: 첫 rAF 는 아직 그 프레임의 페인트 전이라 레이아웃이 더럽다 — 첫 rAF 안에서 둘째 rAF 를
  // 예약하고, 브라우저가 앞 프레임의 레이아웃·페인트를 끝낸 뒤 부르는 둘째 rAF 콜백에서만 실제 잼을 한다.
  // 페이드는 절대 위치(SCROLL_FADE_RIGHT)라 한 프레임 늦게 떠도 주변 레이아웃이 밀리지 않는다(레이트 시프트 없음·CLS 0).
  const schedule = () => {
    if (scheduled.current != null) return;
    scheduled.current = requestAnimationFrame(() => {
      scheduled.current = requestAnimationFrame(() => {
        scheduled.current = null;
        measure();
      });
    });
  };
  // 언마운트 — 남은 예약된 rAF 를 취소해, 구독이 풀린 뒤에 잼이 setState 를 부르지 않게 한다. 취소는 여기
  // (설치 한 번)에만 둔다: 매 렌더 도는 effect 의 정리에 두면 다음 렌더가 방금 예약한 것을 지워 잼이 영영 못 걸린다.
  useEffect(
    () => () => {
      if (scheduled.current != null) cancelAnimationFrame(scheduled.current);
      scheduled.current = null;
    },
    [],
  );
  // 칩이 바뀌어 폭이 달라졌을 수 있으므로 렌더마다 잼을 예약한다 — 렌더 직후엔 레이아웃이 아직 더러워
  // 바로는 안 잰다(실제 잼은 위 schedule 의 rAF 두 겹에서, 같은 값이면 setState 가 무시된다).
  useEffect(() => {
    schedule();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 스크롤·크기 변화는 콜백이 불리는 시점에 이미 레이아웃이 계산돼 있다 — rAF 를 기다리지 않고 바로 잰다.
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    Array.from(el.children).forEach((c) => ro?.observe(c));
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return can;
}
