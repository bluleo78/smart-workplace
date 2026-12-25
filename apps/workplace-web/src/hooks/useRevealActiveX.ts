// 가로 스크롤 줄에서 켜진 항목을 보이는 자리에 두는 훅 — ToggleChips(WP-676·WP-3361)에서 옮겨 와 프로젝트 탭 줄(WP-3532)과 함께 쓴다.
import { type RefObject, useLayoutEffect } from 'react';

import { revealInScrollX } from '@/lib/revealInScrollX';

/**
 * 켜진 항목이 줄 밖(모바일 가로 스크롤)에 있으면 그 항목까지 줄만 굴린다 — 어떤 보기·탭인지 안 보이지 않게.
 * revealKey(켜진 항목이 무엇인지)가 바뀌면 언제나 맞추고, 그 뒤 줄이나 직계 자식의 폭이 바뀌면(건수·탭이 늦게 도착·웹폰트 적용·화면 회전)
 * 다시 맞춘다 — 한 번만 맞추면 늦게 넓어진 항목에 밀려 잘렸다. 다만 사람이 줄을 민 뒤에는 그 자리를 둔다(WP-3361) — 늦은 응답이
 * 올 때마다 민 줄이 튀어 돌아갔다. 데스크톱처럼 다 보이면 아무것도 하지 않는다. 잘린 채 한 프레임 보이지 않게 layout effect 다.
 * 지켜보는 것은 revealKey 가 마지막으로 바뀐 때 있던 직계 자식뿐이다 — 그 뒤에 항목이 끼는 줄은 항목들을 감싸는 요소를 직계 자식으로 두어야 그 폭이 바뀌어 다시 맞춘다.
 */
export function useRevealActiveX(rowRef: RefObject<HTMLElement | null>, activeSelector: string, revealKey: string | undefined) {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    // 마지막으로 맞춰 둔 자리 — 굴린 뒤 다시 읽어 브라우저가 범위 안으로 당긴 값을 담는다
    let settled = 0;
    const reveal = () => {
      const on = row.querySelector<HTMLElement>(activeSelector);
      if (on) revealInScrollX(row, on);
      settled = row.scrollLeft;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      // 맞춰 둔 자리에서 벗어나 있으면 사람이 민 것이다(소수 픽셀 때문에 1px 오차 허용). 폭이 바뀌어 브라우저가 최댓값으로 당긴 것은
      // 민 것이 아니다 — 민 자리가 그렇게 당겨져 사라졌을 때도 켜진 항목에 다시 맞춘다.
      const expected = Math.min(settled, row.scrollWidth - row.clientWidth);
      if (Math.abs(row.scrollLeft - expected) > 1) return;
      reveal();
    });
    for (const child of Array.from(row.children)) ro.observe(child);
    // 줄도 지켜본다 — 화면을 돌려 당겨진 자리를 settled 에 담아 두지 않으면, 되돌렸을 때 사람이 민 것으로 보인다.
    ro.observe(row);
    return () => ro.disconnect();
  }, [rowRef, activeSelector, revealKey]);
}
