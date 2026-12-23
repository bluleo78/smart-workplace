import { useRef, useState } from 'react'

/**
 * 창 확정의 중복 제출 막기(WP-3315) — 같은 창의 요청(과 실패 뒤 정리)이 끝나기 전 재확정은 무시한다.
 * 창 상태 객체를 열쇠로 써, 요청 중에 닫고 새로 연 창은 막지 않는다.
 */
export function useDialogSubmit() {
  // ref 는 다시 그리기 전의 연속 클릭을 막고, state 는 확정 단추를 끈다.
  const lock = useRef<object | null>(null)
  const [busy, setBusy] = useState<object | null>(null)

  async function submit(dialog: object, task: () => Promise<void>) {
    if (lock.current === dialog) return
    lock.current = dialog
    setBusy(dialog)
    try {
      await task()
    } finally {
      // 그사이 다른 창이 제출했으면 그 창의 잠금은 두고 간다.
      if (lock.current === dialog) lock.current = null
      setBusy((b) => (b === dialog ? null : b))
    }
  }

  return { submit, isSubmitting: (dialog: object) => busy === dialog }
}
