// src/lib/unsavedInput.ts
// 저장 안 한 입력이 있는지 묻는 곳을 한데 모은다(WP-664). 다른 창이 새 버전을 적용했을 때 이 창을 자동 새로고침해도 되는지 판단한다.
// 백그라운드 탭은 사용자 활성화가 없으면 beforeunload 확인창이 생략되므로, 확인창에만 맡기면 입력이 날아갈 수 있다.
// 입력 화면(useUnsavedChangesWarning)·노트 동기화(collabSession)처럼 판단 기준이 제각각이라 각자 확인 함수를 등록한다 —
// 노트 동기화는 노트 화면과 함께 지연 로드되므로, 앱 루트가 직접 import 하지 않고 등록을 받는다.

const sources = new Set<() => boolean>()

/** 저장 안 한 입력 확인 함수를 등록하고 해제 함수를 돌려준다. */
export function registerUnsavedInputSource(check: () => boolean): () => void {
  sources.add(check)
  return () => {
    sources.delete(check)
  }
}

/** 지금 이 창에 저장 안 한 입력이 있는지 */
export function hasUnsavedInput(): boolean {
  for (const check of sources) if (check()) return true
  return false
}

/**
 * 저장 안 한 입력이 있다고 붙잡는다 — 탭 닫기·새로고침을 묻고(beforeunload) 자동 새로고침을 막는다. 돌려준 함수로 푼다(여러 번 불러도 된다).
 * 화면은 useUnsavedChangesWarning 을 쓰고, 화면이 내려간 뒤에도 붙잡아야 할 때만 직접 부른다(WP-3523).
 * isHeld 를 주면 물을 때마다 불러 false 인 동안은 붙잡지 않는다.
 */
export function holdUnsavedInput(isHeld: () => boolean = () => true): () => void {
  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!isHeld()) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', handleBeforeUnload)
  const unregister = registerUnsavedInputSource(isHeld)
  return () => {
    window.removeEventListener('beforeunload', handleBeforeUnload)
    unregister()
  }
}
