// 워크플로우 이름 바꾸기의 입력 상태 — 서랍 머리(✎)와 「⋯」의 이름 바꾸기 창이 같은 규칙을 쓰게 한다(WP-3326).
import { useRef, useState } from 'react'

import { normalizeSingleLine } from '@/lib/visibleText'

/** 워크플로우 이름 최대 글자 수 — 서버 검증(100자)과 같다 */
export const WORKFLOW_NAME_MAX = 100

/**
 * 이름 초안·저장 중·서버 오류를 든다. 저장할 값은 만들기 창과 같이 `normalizeSingleLine` 으로 정리하고,
 * 비었거나(보이지 않는 글자뿐 포함) 지금 이름과 같으면 저장하지 않는다. `onRename` 이 reject 하면 그 메시지를 `error` 로 둔다.
 */
export function useWorkflowRename({ name, onRename, onSaved }: {
  name: string
  onRename: (name: string) => Promise<void>
  /** 저장이 성공한 뒤 — 편집 상태·창을 닫는다 */
  onSaved: () => void
}) {
  const [draft, setDraftValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 다시 그리기 전에 들어오는 연타(Enter 두 번)도 요청 하나만 — saving 상태는 다음 렌더에야 보인다
  const inFlight = useRef(false)

  const next = normalizeSingleLine(draft)
  const canSave = !saving && next !== '' && next !== name

  /** 글자를 고치면 지난 서버 오류를 걷는다 */
  const setDraft = (value: string) => {
    setDraftValue(value)
    setError(null)
  }
  /** 편집을 새로 시작할 때 지금 이름으로 되돌린다 */
  const reset = () => setDraft(name)
  const save = async () => {
    if (!canSave || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError(null)
    try {
      await onRename(next)
      onSaved()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '이름을 바꾸지 못했습니다.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return { draft, setDraft, saving, error, canSave, save, reset }
}
