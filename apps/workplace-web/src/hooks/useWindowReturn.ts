// 사용자가 이 창으로 돌아온 때를 알리는 훅(WP-3355) — 밖(Office 편집 탭·앱)에서 고치고 온 것을 다시 읽게 한다.
// TanStack Query 의 창 복귀 새로 읽기는 탭 보임(visibilitychange)만 들어, 창을 나란히 두거나 설치한 앱에서 오가면 놓친다.
// 그래서 창 focus 도 함께 듣는다. 전역 focusManager 를 바꾸면 모든 질의에 번지므로 필요한 화면만 이 훅을 쓴다.
import { useEffect } from 'react'

import { useLatest } from '@/hooks/useLatest'

/** 창이 다시 보이거나 focus 를 받으면 onReturn — 두 이벤트가 겹쳐 올 수 있으니 부르는 쪽이 중복을 견뎌야 한다. */
export function useWindowReturn(onReturn: () => void): void {
  const latest = useLatest(onReturn)
  useEffect(() => {
    const onFocus = () => latest.current()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') latest.current()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [latest])
}
