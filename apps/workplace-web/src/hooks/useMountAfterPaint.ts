import { useEffect, useState } from 'react';

/**
 * 켜진 뒤 두 프레임이 지나서야 true 를 돌려준다 — 클릭 처리 안에서 한꺼번에 마운트하면 응답이 늦는 대화상자의 무거운 아랫부분을 첫 페인트 뒤로 미룬다(WP-2531).
 * rAF 를 두 번 거는 까닭: 한 번이면 콜백이 첫 페인트 전(같은 프레임)에 돌 수 있다.
 * 꺼져도 true 를 유지해 닫힘 애니메이션 동안 칸이 사라지지 않게 하고, 다시 켜지는 렌더에서 곧바로 false 로 되돌린다(옛 true 가 새지 않게).
 * 프레임이 멈춘 환경(백그라운드 탭)을 위해 MOUNT_FALLBACK_MS 뒤에도 켠다.
 */
/** 프레임이 오지 않아도 켜는 시간(ms) — 보통은 두 프레임(약 33ms)이 먼저 온다. */
export const MOUNT_FALLBACK_MS = 200;

export function useMountAfterPaint(active: boolean): boolean {
  const [ready, setReady] = useState(false);
  const [prevActive, setPrevActive] = useState(active);
  if (prevActive !== active) {
    setPrevActive(active);
    if (active) setReady(false);
  }

  useEffect(() => {
    if (!active) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setReady(true));
    });
    // 백그라운드 탭처럼 프레임이 멈춘 환경에서도 칸이 끝내 붙도록 시간 기준으로도 한 번 건다(먼저 오는 쪽이 켠다).
    const fallback = setTimeout(() => setReady(true), MOUNT_FALLBACK_MS);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      clearTimeout(fallback);
    };
  }, [active]);

  return ready;
}
