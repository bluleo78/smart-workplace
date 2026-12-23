// 메시지 행 점진 마운트 훅(WP-2550) — 긴 목록을 한 번에 그리면 메인 스레드가 1초 넘게 멈춘다.
// 무엇을: 기본은 끝(최신) 15행만 그리고 앞쪽을 늘린다. 상단 진입 앵커에선 앞(오래된) 15행부터 뒤쪽을 늘린다.
//        반환 hidden = 방향과 무관하게 아직 그리지 않은 행 수(0 이면 전부), complete = hidden === 0.
// 왜 한 묶음씩 별도 태스크: rAF 뒤 setTimeout(0) 으로 미뤄야 묶음 사이에 브라우저가 페인트·입력을 처리한다.
// 규칙: total 이 처음 0 보다 커질 때 hidden 과 그리는 방향을 한 번 정한다(이후 total 이 늘어도 hidden 은 늘지 않는다).
//       enabled 가 false 면(처음부터든 도중이든) 그 렌더에서 바로 0 으로 파생하고, 다시 true 가 돼도 숨기지 않는다.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { useLatest, useLatestLayout } from '@/hooks/useLatest';

/** 처음에 그리는 행 수. 기본은 끝에서, 상단 진입 앵커는 처음에서부터 센다. */
export const PROGRESSIVE_INITIAL_ROWS = 15;
/** 이후 태스크마다 더 그리는 행 수. */
export const PROGRESSIVE_CHUNK_ROWS = 10;
/** 한 마운트에서 페인트 전 동기로 더 드러내는 최대 라운드 수 — 중첩 동기 렌더가 React 의 중첩 갱신 한도(50)에 닿지 않게 하고, 넘으면 타이머 경로에 맡긴다. */
export const MAX_SYNC_REVEAL_ROUNDS = 5;

/**
 * @param options.fromStart 첫 묶음을 목록 앞에서 그릴지 정한다. 첫 묶음을 정한 뒤 상단 캐치업 카드가 닫혀도 같은 방향으로 진행한다.
 * @param options.beforeChunk 묶음을 추가하기 직전에 위치를 재는 콜백(WP-2550). 함수가 바뀌어도 예약을 다시 걸지 않는다.
 * @param options.needsMore 지금 그린 행이 스크롤 영역을 못 채우는지(WP-3214). 참이면 페인트 전(레이아웃 이펙트)에 한 묶음을 동기로 더 드러낸다.
 *        null 은 「잴 수 없음」(숨은 컬럼 높이 0·영역을 못 찾음)이라 찼다고 래치하지 않는다 — 보이게 된 뒤 다시 잰다(WP-3214 리뷰 후속).
 *        첫 묶음이 영역을 못 채우면 scrollTop 0 이라 브라우저가 앵커링을 안 해, 뒤늦게 위에 붙는 묶음의 수동 보정이 시프트로 잡히기 때문이다.
 */
export function useProgressiveRows(
  total: number,
  enabled: boolean,
  options?: { beforeChunk?: () => void; fromStart?: boolean; needsMore?: () => boolean | null },
): { hidden: number; complete: boolean; fromStart: boolean } {
  // 타이머 안에서만 읽으므로 커밋 뒤 effect 에서 고치는 useLatest 로 충분하다.
  const beforeChunkRef = useLatest(options?.beforeChunk);
  // 레이아웃 이펙트에서 읽으므로 같은 커밋의 레이아웃 단계에서 맞춰 두는 쪽을 쓴다(아래 이펙트보다 먼저 선언).
  const needsMoreRef = useLatestLayout(options?.needsMore);
  // null = 아직 정하지 않음(total 이 비어 있거나 비활성)
  const [batch, setBatch] = useState<{ hidden: number; fromStart: boolean } | null>(null);
  // 한 번 전부 드러냈으면(비활성 경험) 다시 숨기지 않는다.
  // 처음부터 비활성(스레드 칸 등 기본 호출)이면 초기값으로 드러낸 상태라 렌더 중 setState·추가 렌더가 없다.
  const [revealed, setRevealed] = useState(!enabled);
  // 동기 드러내기를 한 라운드 수(상한 MAX_SYNC_REVEAL_ROUNDS) — batch 는 한 번만 시작되므로 훅 인스턴스(마운트) 단위로 센다.
  const syncRoundsRef = useRef(0);
  // 영역이 한 번 찼다고 판정되면 true — 이후 needsMore() 를 부르지 않아 묶음마다 생기는 강제 레이아웃(clientHeight/scrollHeight 읽기)을 없앤다.
  // batch 는 한 번 시작되면 다시 null 로 돌아가지 않아 풀 시점이 따로 없다(새 목록은 새 마운트 = 새 인스턴스).
  const filledRef = useRef(false);

  // 렌더 중 파생 — 효과를 기다리면 비활성 전환 직후 한 렌더가 숨긴 채로 그려진다. 조건부 setState 라 무한 반복하지 않는다.
  if (!enabled && !revealed) setRevealed(true);
  if (enabled && !revealed && batch === null && total > 0) {
    setBatch({ hidden: Math.max(0, total - PROGRESSIVE_INITIAL_ROWS), fromStart: options?.fromStart ?? false });
  }

  // total 이 래치된 hidden 보다 작아지면(목록이 줄어듦) hidden 이 total 을 넘지 않게 자른다 — 보이는 행이 음수가 되지 않게.
  const hidden = !enabled || revealed ? 0 : Math.min(batch?.hidden ?? 0, total);

  // 페인트 전 동기 추가 드러내기(WP-3214) — 영역을 못 채우면 한 묶음씩 더 드러내 영역을 넘기거나 전부 그릴 때까지 반복한다
  // (hidden 이 바뀌면 이펙트가 다시 돈다). beforeChunk(위치 저장)는 부르지 않는다 — 아직 그려지지 않아 지킬 위치가 없다.
  // 라운드 수에 상한이 있고(넘으면 타이머 경로), 한 번 찼다고 판정되면 더 묻지 않는다. 넘치면 멈추므로 긴 대화는 첫 묶음 그대로, 짧은 대화는 hidden 0 에서 끝난다.
  useLayoutEffect(() => {
    if (hidden <= 0 || filledRef.current || syncRoundsRef.current >= MAX_SYNC_REVEAL_ROUNDS) return;
    const more = needsMoreRef.current?.();
    // 실제로 재서 찼을 때(거짓)만 래치한다(WP-3214 리뷰 후속).
    if (more === false) {
      filledRef.current = true;
      return;
    }
    // 판정 함수가 없거나(undefined) 잴 수 없으면(null — 숨은 컬럼 등) 래치하지 않고 다음 묶음에서 다시 잰다 — 컬럼이 보이게 된 뒤
    // 못 채우면 동기로 더 드러낸다. 묶음은 프레임마다 하나라 그 프레임의 레이아웃과 겹쳐, 숨은 동안의 측정은 따로 묶지 않는다.
    if (more !== true) return;
    syncRoundsRef.current += 1;
    setBatch((current) => current && { ...current, hidden: Math.max(0, current.hidden - PROGRESSIVE_CHUNK_ROWS) });
  }, [hidden, needsMoreRef]);

  // 다음 묶음 예약 — hidden 이 커밋될 때마다 한 묶음만 예약한다(한 프레임에 여러 묶음 금지).
  useEffect(() => {
    if (hidden <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        beforeChunkRef.current?.();
        // 위치를 잰 태스크 안에서 커밋한다(WP-3282) — 렌더를 미루면 그 사이 행 접기 창의 커밋이 같은 기준(keeper)을 덮고 비워,
        // 이 묶음의 위치 되돌리기가 아무것도 하지 않는다.
        flushSync(() => {
          setBatch((current) => current && { ...current, hidden: Math.max(0, current.hidden - PROGRESSIVE_CHUNK_ROWS) });
        });
      }, 0);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [hidden, beforeChunkRef]);

  return { hidden, complete: hidden === 0, fromStart: batch?.fromStart ?? false };
}
