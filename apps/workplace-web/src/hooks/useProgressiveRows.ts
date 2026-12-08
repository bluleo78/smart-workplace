// 메시지 행 점진 마운트 훅(WP-2550) — 긴 목록을 한 번에 그리면 메인 스레드가 1초 넘게 멈춘다.
// 무엇을: 처음엔 끝(최신) 15행만 그리고, 앞쪽 나머지는 태스크마다 10행씩 늘려 전부 그린다.
//        반환 hidden = 앞에서 아직 그리지 않은 행 수(0 이면 전부), complete = hidden === 0.
// 왜 한 묶음씩 별도 태스크: rAF 뒤 setTimeout(0) 으로 미뤄야 묶음 사이에 브라우저가 페인트·입력을 처리한다.
// 규칙: total 이 처음 0 보다 커질 때 hidden 을 한 번 정한다(이후 total 이 늘어도 hidden 은 늘지 않는다).
//       enabled 가 false 면(처음부터든 도중이든) 그 렌더에서 바로 0 으로 파생하고, 다시 true 가 돼도 숨기지 않는다.
import { useEffect, useState } from 'react';

import { useLatest } from '@/hooks/useLatest';

/** 첫 마운트에 그리는 행 수(끝에서부터). */
export const PROGRESSIVE_INITIAL_ROWS = 15;
/** 이후 태스크마다 더 그리는 행 수. */
export const PROGRESSIVE_CHUNK_ROWS = 10;

/**
 * @param beforeChunk 묶음을 더 그리기 직전(그 setState 바로 전)에 부른다 — 부르는 쪽이 붙기 전 스크롤 위치를 재 두게(WP-2550 리뷰 후속).
 *   정체성이 바뀌어도 예약을 다시 걸지 않는다(최신 함수를 ref 로 부른다).
 */
export function useProgressiveRows(total: number, enabled: boolean, beforeChunk?: () => void): { hidden: number; complete: boolean } {
  // 타이머 안에서만 읽으므로 커밋 뒤 effect 에서 고치는 useLatest 로 충분하다.
  const beforeChunkRef = useLatest(beforeChunk);
  // null = 아직 정하지 않음(total 이 비어 있거나 비활성)
  const [hiddenState, setHiddenState] = useState<number | null>(null);
  // 한 번 전부 드러냈으면(비활성 경험) 다시 숨기지 않는다.
  // 처음부터 비활성(스레드 칸 등 기본 호출)이면 초기값으로 드러낸 상태라 렌더 중 setState·추가 렌더가 없다.
  const [revealed, setRevealed] = useState(!enabled);

  // 렌더 중 파생 — 효과를 기다리면 비활성 전환 직후 한 렌더가 숨긴 채로 그려진다. 조건부 setState 라 무한 반복하지 않는다.
  if (!enabled && !revealed) setRevealed(true);
  if (enabled && !revealed && hiddenState === null && total > 0) {
    setHiddenState(Math.max(0, total - PROGRESSIVE_INITIAL_ROWS));
  }

  // total 이 래치된 hidden 보다 작아지면(목록이 줄어듦) hidden 이 total 을 넘지 않게 자른다 — 보이는 행이 음수가 되지 않게.
  const hidden = !enabled || revealed ? 0 : Math.min(hiddenState ?? 0, total);

  // 다음 묶음 예약 — hidden 이 커밋될 때마다 한 묶음만 예약한다(한 프레임에 여러 묶음 금지).
  useEffect(() => {
    if (hidden <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        beforeChunkRef.current?.();
        setHiddenState((h) => (h === null ? h : Math.max(0, h - PROGRESSIVE_CHUNK_ROWS)));
      }, 0);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [hidden, beforeChunkRef]);

  return { hidden, complete: hidden === 0 };
}
