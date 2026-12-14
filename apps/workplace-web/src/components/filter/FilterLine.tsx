// src/components/filter/FilterLine.tsx
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';

import { HIDE_SCROLLBAR } from '@/lib/scrollStyles';
import { cn } from '@/lib/utils';

/**
 * 가로 스크롤 영역이 「오른쪽으로 더 스크롤될 수 있는가」를 알려 준다 — 넘침 페이드를 띄울 때만 쓴다(필터 줄 규칙 5).
 * 크기 변화(영역·직계 자식)와 스크롤 때는 바로, 렌더 때는 paint 이후(rAF 두 겹)에 다시 잰다(아래 schedule — WP-2793).
 * 끝에 닿으면(1px 오차 허용) false.
 */
function useCanScrollRight(ref: RefObject<HTMLElement | null>) {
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
  // 페이드는 절대 위치(FADE)라 한 프레임 늦게 떠도 주변 레이아웃이 밀리지 않는다(레이트 시프트 없음·CLS 0).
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

/** 스크롤 영역 오른쪽 끝의 페이드 — 「더 있다」는 표시. 클릭은 아래 요소로 통과한다(MobileIssueToolbar 와 같은 방식). */
const FADE = 'pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background';

/**
 * 목록 위 필터 줄 — 키워드 필터·빠른 필터 칩·오른쪽 끝 묶음을 정해진 순서로 놓는다(WP-1355).
 * 화면마다 줄을 새로 짜지 않도록 슬롯만 받는다. 규칙: 디자인 시스템 05 「검색과 필터 > 필터 줄」.
 *
 * - 줄 폭 672px(@2xl 컨테이너 쿼리) 이상: 한 줄. 키워드 칸(w-64) → chips(늘 다 보임) → 오른쪽 end(줄지 않음).
 *   키워드가 160px 까지 줄어도 모자라면 end(와 뒤따르는 clear)만 둘째 줄 오른쪽으로 내려간다. chips 가 줄 폭보다 넓을 때만 이 묶음이 가로 스크롤.
 * - 그보다 좁으면(모바일·데스크톱의 좁은 칸 포함): 키워드 전폭 한 줄 + 그 아래 chips·end 를 한 줄 가로 스크롤(줄바꿈 없음).
 *   단 `wrap` 이면 예외 — 스크롤·페이드 없이 chips·end 가 줄바꿈하고, chips 의 직계 자식도 줄어들 수 있다(nowrap·shrink-0 은 @2xl 이상만).
 *   좁은 폭에는 스크롤 영역이 없어 직계 자식의 nowrap·shrink-0 이 칸 밖 넘침을 만들기 때문이다(긴 동기화 문구는 호출부가 말줄임).
 *   `wrap` 은 메일 받은편지함만 쓰며 그 칩 자식(동기화 상태·새로고침)은 줄어도 안전하다. QuickFilterBar 처럼 스스로 줄바꿈하는 칩 묶음을 넘기는 호출부는 wrap 을 켜면 안 된다.
 *   chips·end 가 둘 다 없으면 둘째 줄을 그리지 않는다.
 * - 슬롯 계약: 보일 것이 없는 슬롯은 호출부가 `undefined`(또는 null·false)를 넘긴다. Fragment(`<>…</>`)는 안이 비어도
 *   「있음」으로 보여 빈 둘째 줄이 생기므로, 슬롯을 그릴지는 호출부가 조건을 계산해 정한다.
 * - clear 슬롯: 「필터 지우기」처럼 스크롤로 사라지면 안 되는 것. 줄 맨 끝(한 줄: end 뒤, 좁은 줄: 둘째 줄 끝)에
 *   스크롤 밖·줄지 않게 놓인다. 없으면 undefined.
 * - 키워드 칸은 한 줄에서 chips 보다 먼저 줄어든다(256→160px). 그래도 chips 가 넘치면 스크롤 영역 오른쪽에 페이드가 뜨고 끝에 닿으면 사라진다.
 * - chips 안의 요소는 줄바꿈하지 않아야 한다(규칙 5) — chips 래퍼가 직계 자식에 flex-nowrap 을 걸어 호출부가 따로 알릴 필요가 없다.
 * - className·data-testid 는 바깥 루트(부모가 배치하는 요소)에 붙는다. role=toolbar 는 안쪽 줄이 가진다.
 */
export function FilterLine({
  keyword,
  chips,
  end,
  clear,
  wrap = false,
  className,
  'data-testid': testId,
}: {
  /** 키워드 필터 칸(보통 FilterInput) — 항상 맨 앞 */
  keyword: ReactNode;
  /** 빠른 필터·범위 칩 등 「무엇을 좁히나」. 없으면 undefined */
  chips?: ReactNode;
  /** 오른쪽 끝 「어떻게 보나」(정렬·보기 전환 등). 없으면 undefined */
  end?: ReactNode;
  /** 스크롤에 가려지면 안 되는 「필터 지우기」 등 — chips 스크롤 영역 밖. 없으면 undefined */
  clear?: ReactNode;
  /**
   * 좁은 폭의 둘째 줄을 가로 스크롤·페이드 대신 줄바꿈한다(WP-2268) — 폭을 끌어 바꾸는 목록 칸처럼 줄 폭이 자주 좁아지는 곳용.
   * end 묶음도 줄바꿈되며 ml-auto 는 유지한다. 기본 false 라 다른 호출부의 출력은 그대로다.
   */
  wrap?: boolean;
  className?: string;
  'data-testid'?: string;
}) {
  // 0·''·false·null 은 「없음」 — 「0」 이 그려지거나 빈 둘째 줄이 생기지 않게 한다
  const has = (n: ReactNode) => n != null && n !== false && n !== '' && n !== 0;
  const hasRest = has(chips) || has(end) || has(clear);
  // 좁은 줄은 둘째 줄 스크롤 영역, 한 줄은 chips 스크롤 영역이 각각 넘침을 잰다(안 쓰는 쪽은 contents/비스크롤이라 늘 false)
  const restScrollRef = useRef<HTMLDivElement>(null);
  const chipsScrollRef = useRef<HTMLDivElement>(null);
  const restFade = useCanScrollRight(restScrollRef);
  const chipsFade = useCanScrollRight(chipsScrollRef);
  // wrap 여부에 따른 클래스 묶음 — 한 번 정해 두고 아래 JSX 에서는 이름으로만 쓴다(출력은 wrap 별로 고정).
  // 둘째 줄 영역: wrap 은 스크롤 대신 줄바꿈(스크롤바 숨김도 필요 없다)
  const restCls = cn(
    'flex min-w-0 items-center gap-2 px-0.5 py-0.5 @2xl:contents',
    wrap ? 'flex-wrap' : cn('overflow-x-auto', HIDE_SCROLLBAR),
  );
  // chips 바깥(넓은 폭: 칩의 자연 폭을 지키는 relative 래퍼)
  const chipsOuterCls = cn('flex @2xl:relative @2xl:max-w-full @2xl:shrink-0', wrap ? 'min-w-0 max-w-full' : 'shrink-0');
  // chips 안쪽 스크롤 영역 — 넓은 폭의 스크롤바 숨김은 @2xl: 접두사가 붙어 HIDE_SCROLLBAR 상수를 쓸 수 없다. 같은 shadcn no-scrollbar 유틸리티를 변형과 함께 직접 쓴다(WP-1502).
  // 직계 자식 [&>*]:flex-nowrap 은 QuickFilterBar 같은 wrap 칩 묶음이 칩 줄 안에서 줄바꿈하지 않게 한다(규칙 5). wrap: 좁은 폭에서 칩이 줄바꿈한다(넓은 폭은 기존 스크롤 그대로).
  // wrap 일 때 자식 규칙은 @2xl 이상에만 건다 — 계약은 위 JSDoc 의 wrap 항목.
  const chipsScrollCls = cn(
    'flex items-center gap-2 @2xl:min-w-0 @2xl:shrink @2xl:overflow-x-auto @2xl:px-0.5 @2xl:py-0.5 @2xl:no-scrollbar',
    wrap
      ? 'min-w-0 flex-wrap @2xl:flex-nowrap [&>*]:min-w-0 @2xl:[&>*]:flex-nowrap @2xl:[&>*]:shrink-0'
      : 'shrink-0 [&>*]:flex-nowrap [&>*]:shrink-0',
  );
  // 오른쪽 끝 묶음 — ml-auto 는 항상 유지, wrap 은 좁은 폭에서 줄바꿈하고 넓은 폭에서는 줄지 않는다
  const endCls = cn('ml-auto flex items-center gap-2', wrap ? 'flex-wrap justify-end @2xl:shrink-0 @2xl:flex-nowrap' : 'shrink-0');
  return (
    // 바깥 @container 가 줄 자신의 폭을 잰다 — 안쪽 줄의 @2xl: 분기는 뷰포트가 아니라 이 폭 기준이다.
    // 부모가 배치·여백을 주는 요소가 이 루트라 className·data-testid 를 여기에 둔다.
    <div className={cn('@container', className)} data-testid={testId}>
      <div role="toolbar" aria-label="필터" className="flex flex-col gap-2 @2xl:flex-row @2xl:flex-wrap @2xl:items-center">
        {/* 키워드: 좁은 폭은 전폭(FilterInput 의 max-w-sm 해제), 넓은 폭은 w-64. 한 줄에서는 chips 보다 먼저(shrink 4 대 1) min-w-40 까지 줄어든다 */}
        <div className="flex w-full [&>*]:max-w-none @2xl:w-64 @2xl:min-w-40 @2xl:[flex-shrink:4]">{keyword}</div>
        {hasRest && (
          // 둘째 줄(좁은 폭) 또는 한 줄의 직계 자식 묶음(넓은 폭 contents). 스크롤 영역과 clear 를 나란히 둔다.
          <div data-testid="filter-line-rest" className="flex min-w-0 items-center gap-2 @2xl:contents">
            {/* 좁은 폭: 한 줄 가로 스크롤(스크롤바 숨김) + 오른쪽 페이드. 넓은 폭: 이 두 겹을 풀어(contents) chips·end 가 루트의 직계 자식처럼 놓인다.
              세로(py-0.5)·가로(px-0.5) 여백은 스크롤 영역이 칩의 포커스 링을 자르지 않게 하는 몫이다. */}
            <div className="relative min-w-0 flex-1 @2xl:contents">
              <div
                ref={restScrollRef}
                className={restCls}
              >
                {has(chips) && (
                  // 넓은 폭: 바깥(relative)은 칩의 자연 폭을 지키고(줄지 않음 — 모자라면 끝 묶음이 둘째 줄로 내려간다) 줄 폭까지만 커지며 페이드를 얹고, 안쪽이 스크롤한다. 좁은 폭에서는 둘 다 평범한 shrink-0 묶음이다.
                  <div className={chipsOuterCls}>
                    <div
                      ref={chipsScrollRef}
                      className={chipsScrollCls}
                    >
                      {chips}
                    </div>
                    {chipsFade && <div data-testid="filter-line-chips-fade" className={cn(FADE, 'hidden @2xl:block')} aria-hidden="true" />}
                  </div>
                )}
                {/* DOM 순서 = 보이는 순서 = Tab 순서: chips → end → clear(줄 끝). CSS order 로 바꾸지 않는다(키보드 순서가 어긋남) */}
                {has(end) && <div className={endCls}>{end}</div>}
              </div>
              {restFade && !wrap && <div data-testid="filter-line-rest-fade" className={cn(FADE, '@2xl:hidden')} aria-hidden="true" />}
            </div>
            {has(clear) && (
              // 스크롤 밖·줄지 않음 — 칩이 넘쳐도 「필터 지우기」는 늘 보인다
              <div data-testid="filter-line-clear" className="flex shrink-0 items-center">
                {clear}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
