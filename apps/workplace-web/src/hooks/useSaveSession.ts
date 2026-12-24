// 저장 회차 공용 훅(WP-3427) — 저장이 끝나면 닫히는 대화상자가 함께 쓴다(09-form-patterns 「저장 중 제출 단추」).
// 무엇을: 한 번 여는 동안을 회차로 보고, 회차마다 저장을 하나만 시작하게 하며, 저장이 끝났을 때 그 회차의 창이 아직 떠 있는지 알려 준다.
// 왜: 저장 중에 취소하고 다시 연 창을 늦게 끝난 앞 저장이 닫거나 잠금을 풀면 안 된다.
import { useEffect, useRef, useState } from 'react'

/** begin() 이 돌려주는 저장 하나 — 시작할 때의 회차를 끝까지 쓴다. */
export interface SaveAttempt {
  /** 저장을 시작한 창이 아직 떠 있는지 — 창을 닫는 일은 이때만 한다. */
  isCurrent: () => boolean
  /** 실패했을 때 부른다 — 다시 저장할 수 있게 푼다. 성공하면 부르지 않는다(닫히는 동안 다시 눌려도 무시하게). */
  release: () => void
}

/**
 * @param open 창이 열려 있는지. 닫으면 언마운트되는 폼은 넘기지 않아도 된다(언마운트가 회차를 끝낸다).
 * @param target 창을 닫지 않고 대상만 바뀔 수 있으면 그 대상의 id — 바뀌면 새 회차다.
 */
export function useSaveSession(open = true, target?: string | number) {
  // 회차 — 여닫거나 대상이 바뀔 때마다 새 객체. saving 은 다시 그리기 전(같은 틱)의 두 번째 제출까지 막는다.
  const sessionRef = useRef({ saving: false })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    // 닫히는 애니메이션 동안에는 잠긴 모양을 그대로 두고, 열릴 때 푼다.
    if (open) setSaving(false)
    return () => {
      // 여닫힘·대상 변경·언마운트 모두 여기서 회차를 끝낸다 — 늦게 끝난 저장이 부모가 새로 연 창을 닫지 않게.
      sessionRef.current = { saving: false }
    }
  }, [open, target])

  /** 저장을 시작한다 — 닫히는 중이거나 이미 저장 중이면 null 이고, 그때는 아무것도 하지 않는다. */
  const begin = (): SaveAttempt | null => {
    const session = sessionRef.current
    if (!open || session.saving) return null
    session.saving = true
    setSaving(true)
    const isCurrent = () => sessionRef.current === session
    return {
      isCurrent,
      release: () => {
        session.saving = false
        if (isCurrent()) setSaving(false)
      },
    }
  }

  return { saving, begin }
}
