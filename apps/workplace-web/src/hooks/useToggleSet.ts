// 켜고 끄는 키 모음 상태(WP-2961) — 접힌 그룹·펼친 폴더처럼 「들어 있으면 빼고, 없으면 넣는」 Set 상태를 한 곳에 둔다.
// 화면마다 같은 토글 코드를 복사하지 않게 하려는 것. 처음엔 비어 있고(모두 꺼짐), 저장하지 않는다.
// validKeys 를 주면 그 안에 없는 키(지워진 그룹의 머리줄 id 등)를 모음에서 알아서 덜어 낸다 — 사라진 키가 영영 남지 않게.

import { useCallback, useState } from 'react';

/** set 에서 valid 에 없는 키를 뺀 모음 — 뺄 게 없으면 같은 참조(불필요한 다시 그리기를 피한다). */
export function retainKeys<T>(set: ReadonlySet<T>, valid: ReadonlySet<T> | readonly T[]): ReadonlySet<T> {
  const ok = valid instanceof Set ? valid : new Set(valid);
  let stale = false;
  for (const k of set) {
    if (!ok.has(k)) {
      stale = true;
      break;
    }
  }
  if (!stale) return set;
  return new Set([...set].filter((k) => ok.has(k)));
}

/**
 * [지금 모음, 키 하나 토글, 키 하나 빼기] — 두 함수는 늘 같은 참조라 메모한 자식에 넘겨도 다시 그리지 않는다.
 * validKeys(있다면 호출 쪽에서 메모해 넘긴다)가 바뀌면 그 안에 없는 키를 모음에서 지운다.
 */
export function useToggleSet<T>(validKeys?: ReadonlySet<T> | readonly T[]): [ReadonlySet<T>, (key: T) => void, (key: T) => void] {
  const [set, setSet] = useState<ReadonlySet<T>>(() => new Set());
  const toggle = useCallback((key: T) => {
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  // 빼기 — 접힌 그룹으로 항목을 옮긴 뒤 그 그룹을 펴 주는 데 쓴다. 없는 키면 상태를 바꾸지 않는다.
  const remove = useCallback((key: T) => {
    setSet((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);
  // 없어진 키 정리 — 지워진 그룹의 머리줄 id 가 모음에 남지 않게 한다. 렌더 중 조건부 setState(React 가 허용하는 「이전 값에서 파생한 상태 조정」)라
  // 효과보다 한 번 덜 그리고, 정리할 게 없으면 같은 참조라 아무 일도 하지 않는다.
  const pruned = validKeys ? retainKeys(set, validKeys) : set;
  if (pruned !== set) setSet(pruned);
  return [pruned, toggle, remove];
}
