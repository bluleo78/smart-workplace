import { useCallback, useEffect, useRef, useState } from 'react'

import { focusDisabledReasonWrapper } from '@/hooks/useDialogFocusRestore'
import { isKeyboardFocused } from '@/hooks/useRestoreFocusOnExit'

/**
 * 서랍 줄 위로·아래로·삭제 뒤 키보드 초점 요청(WP-2194).
 * 이동·삭제로 눌렀던 단추가 사라지거나 다른 줄로 옮겨 가 초점이 body 로 떨어지는 것을 막으려고,
 * 절(section)이 이 요청을 상태로 들고 다시 그린 뒤 해당 줄이 effect 에서 focus() 한다.
 */
export type RowFocusRequest =
  /** 옮긴 줄(새 순번)의 dir 방향 단추 — 그 단추가 꺼졌으면 반대 방향 단추 */
  | { kind: 'move'; index: number; dir: -1 | 1 }
  /** 해당 순번 줄의 머리(펼침 단추) */
  | { kind: 'head'; index: number }
  /** 「+ 조건」 단추 */
  | { kind: 'add' }

/**
 * 줄을 지운 뒤 초점 — 지운 순번에 온 줄의 머리, 끝 줄을 지웠으면 바로 위 줄 머리, 줄이 하나도 안 남으면 「+ 조건」.
 * @param removedIndex 지운 줄의 순번
 * @param countBefore 지우기 전 전체 줄 수
 */
export function focusAfterRemove(removedIndex: number, countBefore: number): RowFocusRequest {
  if (countBefore <= 1) return { kind: 'add' }
  return { kind: 'head', index: removedIndex < countBefore - 1 ? removedIndex : removedIndex - 1 }
}

/** 줄을 옮긴 뒤 초점 — 옮긴 줄의 새 순번(index+dir)에서 같은 방향 단추를 잇는다. */
export function focusAfterMove(index: number, dir: -1 | 1): RowFocusRequest {
  return { kind: 'move', index: index + dir, dir }
}

/**
 * 「+ 조건」 단추에 초점을 준다 — 단추가 이유로 꺼졌으면 그 이유 툴팁 감싸개(DisabledReasonTooltip 의 표지 속성을 가진 Tab 정지)에 준다.
 * 꺼진 단추는 focus() 가 먹지 않아 그대로 두면 초점이 body 로 떨어지기 때문이다.
 * 다만 감싸개 초점은 툴팁을 저절로 열므로 키보드로 지웠을 때(keyboard)만 준다 — 마우스 사용자에겐 건너뛴다.
 * 감싸개 찾기·키보드·tabIndex 판정은 대화상자 복원과 같은 정책(focusDisabledReasonWrapper)을 그대로 쓴다.
 */
export function focusAddButton(button: HTMLButtonElement | null, keyboard: boolean) {
  if (!button) return
  if (!button.disabled) {
    button.focus()
    return
  }
  focusDisabledReasonWrapper(button, keyboard)
}

/**
 * 줄 목록 절(시작 단계·분기 조건)이 함께 쓰는 키보드 초점 배선(WP-2194).
 * 옮기기·지우기 뒤 초점 요청을 상태로 들고, 줄마다 받을 초점(rowFocus)을 계산해 준다.
 * 전제: 부모는 onChange 로 받은 문자열을 그대로 yaml 로 돌려준다(WorkflowTab editDraft 가 그대로 저장). YAML 을 정규화하는 부모면 기대 YAML 과 달라 초점이 조용히 건너뛰어진다.
 * 요청은 기대 YAML 이 올 때만 이행하고, yaml 이 기대도 요청 시점도 아닌 값으로 바뀌면(거절·다른 변경) 버린다 — 나중에 우연히 그 YAML 로 돌아와도 초점이 튀지 않게.
 * 「+ 조건」 요청은 ref 로 들고 effect 에서 이행한다(상태를 다시 쓰지 않으려고).
 */
export function useRowFocus(yaml: string) {
  // 요청마다 기대 YAML 을 함께 든다 — 부모가 변경을 거절·지연해 yaml 이 기대와 다르면 초점을 내리지 않는다
  // fromYaml 은 요청 시점의 yaml — 반영 전(아직 fromYaml)에는 요청을 유지하고, 그 밖의 값으로 바뀌면 버린다
  const [pending, setPending] = useState<{ request: RowFocusRequest; yaml: string; fromYaml: string } | null>(null)
  if (pending && yaml !== pending.yaml && yaml !== pending.fromYaml) {
    // 렌더 중 상태 조정(React 공식 패턴) — 기대하던 변경이 오지 않고 다른 값이 되었으니 요청을 버린다
    setPending(null)
  }
  const request = pending && pending.yaml === yaml ? pending.request : null
  const addRef = useRef<HTMLButtonElement>(null)
  // 「+ 조건」 초점 요청 — 기대 YAML 이 반영된 뒤에 이행한다
  const addRequest = useRef<{ yaml: string; fromYaml: string; keyboard: boolean } | null>(null)
  useEffect(() => {
    const req = addRequest.current
    if (!req) return
    if (yaml === req.yaml) {
      focusAddButton(addRef.current, req.keyboard)
      addRequest.current = null
    } else if (yaml !== req.fromYaml) {
      addRequest.current = null
    }
  }, [yaml])
  // 줄 effect 의 의존성이므로 안정된 참조로 둔다 — 아니면 매 렌더마다 effect 가 다시 돈다
  const onFocused = useCallback(() => setPending(null), [])
  /** index 줄에 내릴 초점 속성 */
  const rowFocus = (index: number) => ({
    focusDir: request?.kind === 'move' && request.index === index ? request.dir : undefined,
    focusHead: request?.kind === 'head' && request.index === index,
    onFocused,
  })
  /** 줄을 옮긴 직후 부른다 */
  const afterMove = (index: number, dir: -1 | 1, nextYaml: string) =>
    setPending({ request: focusAfterMove(index, dir), yaml: nextYaml, fromYaml: yaml })
  /** 줄을 지운 직후 부른다 — countBefore 는 지우기 전 전체 줄 수 */
  const afterRemove = (index: number, countBefore: number, nextYaml: string) => {
    const next = focusAfterRemove(index, countBefore)
    // 지운 단추가 아직 초점을 쥔 지금(다시 그리기 전)에 키보드 초점이었는지 읽는다 — 감싸개로 갈 수 있는 「+ 조건」 요청에만 필요
    if (next.kind === 'add')
      addRequest.current = { yaml: nextYaml, fromYaml: yaml, keyboard: isKeyboardFocused(document.activeElement) }
    else setPending({ request: next, yaml: nextYaml, fromYaml: yaml })
  }
  return { addRef, rowFocus, afterMove, afterRemove }
}
