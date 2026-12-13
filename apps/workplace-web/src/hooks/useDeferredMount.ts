// 첫 페인트 뒤에 무거운 하위 트리를 마운트하기 위한 신호(WP-2803).
// 무엇을: 처음 렌더에서는 false, 첫 커밋(페인트) 뒤 effect 에서 transition 으로 true 가 된다. 한 번 true 면 되돌아가지 않는다.
// 왜: 이슈 상세 첫 진입은 한 덩어리 render 가 길어 화면이 멈춘다 — 첫 페인트 뒤 transition 분할로 그 덩어리를 쪼갠다.
//     setTimeout 은 쓰지 않는다(타이머 지연 없이 effect 직후 곧바로 이어 그리고, 테스트에서도 act 안에서 flush 된다).

import { startTransition, useEffect, useState } from 'react';

// enabled 가 false 면 지연할 게 없으니 처음부터 true — 쓸데없는 재렌더(effect 뒤 한 번 더)를 만들지 않는다.
// enabled 는 마운트 때의 값만 본다 — 마운트 뒤에 바뀌어도(예: 편집으로 본문이 길어짐) 스켈레톤이 다시 뜨지 않는다.
export function useDeferredMount(enabled = true): boolean {
  const [deferred] = useState(enabled);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!deferred) return;
    // transition 이라 급한 갱신(입력·클릭)이 오면 양보한다.
    startTransition(() => setReady(true));
  }, [deferred]);
  return !deferred || ready;
}
