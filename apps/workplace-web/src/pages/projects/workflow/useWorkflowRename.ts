// 워크플로우 이름 바꾸기의 입력 상태 — 서랍 머리(✎)와 「⋯」의 이름 바꾸기 창이 같은 규칙을 쓰게 한다(WP-3326).
import { type ChangeEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'

import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { normalizeSingleLine } from '@/lib/visibleText'

/** 워크플로우 이름 최대 글자 수 — 서버 검증(100자)과 같다 */
export const WORKFLOW_NAME_MAX = 100

/**
 * 이름 초안·저장 중·서버 오류를 든다. 저장할 값은 만들기 창과 같이 `normalizeSingleLine` 으로 정리하고,
 * 비었거나(보이지 않는 글자뿐 포함) 지금 이름과 같으면 저장하지 않는다. `onRename` 이 reject 하면 그 메시지를 `error` 로 둔다.
 * 입력에 다는 속성(Enter 저장·잠금·오류 연결)은 `inputProps` 로 함께 준다 — 오류 문단에는 `errorId` 를 단다.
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

  // Enter 저장 — 한글 조합 확정 Enter 와 macOS Chrome 이 뒤이어 보내는 꼬리 Enter 는 거른다
  const enterKey = useSingleLineEnter()
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()
  // 저장 중 잠긴 입력·단추는 초점을 잃는다 — 실패하면 바로 고칠 수 있게 입력으로 돌려준다. 그사이 다른 칸으로 옮겨 갔으면 빼앗지 않는다(서랍은 모달이 아니다).
  // 잠긴 요소에 초점을 남겨 두는 브라우저(Firefox)도 있어, 저장을 누른 자리 그대로인 때도 잃은 것으로 본다.
  const focusAtSave = useRef<Element | null>(null)
  useEffect(() => {
    if (error && (focusLostOrDetached() || document.activeElement === focusAtSave.current)) inputRef.current?.focus()
  }, [error])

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
    focusAtSave.current = document.activeElement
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

  const inputProps = {
    maxLength: WORKFLOW_NAME_MAX,
    disabled: saving,
    value: draft,
    onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    onCompositionEnd: enterKey.onCompositionEnd,
    onKeyDown: (event: KeyboardEvent) => enterKey.handleEnter(event, () => void save()),
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  }

  return { inputRef, inputProps, saving, error, errorId, canSave, save, reset }
}
