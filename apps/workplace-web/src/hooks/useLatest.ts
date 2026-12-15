// 최신 값을 ref 로 들고 있는 훅 — 렌더마다 새로 만들어지는 콜백을 effect 의존성에 넣지 않고(한 번만 거는 듣기·주소 변화에만 도는 effect)
// 부를 때는 늘 최신 것을 쓰게 한다. ref 는 커밋 뒤 effect 에서 고친다(렌더 중 ref 쓰기를 피한다).
import { useEffect, useLayoutEffect, useRef } from 'react';

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

// useLatest 와 같되 ref 를 layout effect 에서 고친다(WP-2882) — 다시 그린 화면이 그려지기 전에 ref 가 맞춰져,
// 질의 응답·주소 이동으로 다시 그린 직후의 클릭도 옛 콜백을 부르지 않는다. 자식에게 넘기는 안정 콜백의 뒤에 쓴다.
export function useLatestLayout<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
