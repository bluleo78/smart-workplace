// 켜고 끄는 키 모음 상태(WP-2961) — 접힌 그룹·펼친 폴더처럼 「들어 있으면 빼고, 없으면 넣는」 Set 상태를 한 곳에 둔다.
// 화면마다 같은 토글 코드를 복사하지 않게 하려는 것. 처음엔 비어 있고(모두 꺼짐), 저장하지 않는다.

import { useCallback, useState } from 'react';

/** [지금 모음, 키 하나 토글] — 토글 함수는 늘 같은 참조라 메모한 자식에 넘겨도 다시 그리지 않는다. */
export function useToggleSet<T>(): [ReadonlySet<T>, (key: T) => void] {
  const [set, setSet] = useState<ReadonlySet<T>>(() => new Set());
  const toggle = useCallback((key: T) => {
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  return [set, toggle];
}
