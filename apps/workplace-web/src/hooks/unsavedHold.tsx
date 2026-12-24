// 「저장하지 않은 입력이 있으니 화면을 바꾸지 말라」를 위로 알리는 통로(WP-3477).
// 프로젝트를 더 볼 수 없게 되면 프로젝트 화면이 본문을 통째로 바꾸는데, 그러면 고치던 글을 복사할 기회도 없이 사라진다.
// 전역 hasUnsavedInput() 은 무관한 입력까지 참이고 다시 그리게 하지도 않아, 화면을 감싼 범위 안에서만 센다.
// 지금은 노트 편집기(HTML 문서·일반 노트)만 붙잡는다 — 워크플로우 초안은 권한을 잃으면 지우는 것이 규칙이라 공용 훅(useUnsavedChangesWarning)에 넣지 않았다.
// 반대로 감싼 화면이 접근을 잃었는지도 아래로 알린다 — 편집기가 그때부터 고치던 내용을 저절로 닫지 않게.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'

/** 붙잡기를 하나 더하고 해제 함수를 돌려준다. */
export type RegisterHold = () => () => void

// Provider 밖(노트 앱 /wiki 등)은 null — 지킬 화면이 없으니 아무 일도 하지 않는다.
const UnsavedHoldContext = createContext<{ register: RegisterHold; accessLost: boolean } | null>(null)

/** register 는 참조가 고정돼야 한다 — 바뀌면 붙잡기가 풀렸다 다시 걸린다. */
export function UnsavedHoldProvider({ register, accessLost, children }: { register: RegisterHold; accessLost: boolean; children: ReactNode }) {
  const value = useMemo(() => ({ register, accessLost }), [register, accessLost])
  return <UnsavedHoldContext.Provider value={value}>{children}</UnsavedHoldContext.Provider>
}

/** unsaved 인 동안 감싼 화면을 붙잡는다(거짓이 되거나 언마운트되면 푼다). 감싼 화면이 접근을 잃었는지를 돌려준다. */
// eslint-disable-next-line react-refresh/only-export-components
export function useHoldScreenWhileUnsaved(unsaved: boolean): boolean {
  const hold = useContext(UnsavedHoldContext)
  // accessLost 가 바뀔 때 붙잡기가 풀렸다 다시 걸리지 않게 register 만 의존한다.
  const register = hold?.register
  useEffect(() => {
    if (!unsaved || !register) return
    return register()
  }, [unsaved, register])
  return hold?.accessLost ?? false
}

/** 붙잡기 수를 React 상태 밖에 둔다 — 못 보낸 글 여부는 글자마다 바뀌어, 상태로 두면 그때마다 화면 전체가 다시 그려진다. */
function createHoldStore() {
  let count = 0
  const listeners = new Set<() => void>()
  const add = (n: number) => {
    count += n
    listeners.forEach((listener) => listener())
  }
  return {
    held: () => count > 0,
    register: () => {
      add(1)
      return () => add(-1)
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * 감싸는 화면 쪽 — register 는 Provider 에 주고, held 는 「watch 이고 붙잡는 중」이다.
 * watch 가 거짓이면 늘 거짓이라 붙잡기가 걸렸다 풀려도 다시 그리지 않는다.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useUnsavedHold(watch: boolean): { register: RegisterHold; held: boolean } {
  const [store] = useState(createHoldStore)
  const held = useSyncExternalStore(store.subscribe, () => watch && store.held())
  return { register: store.register, held }
}
