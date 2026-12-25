// HTML 문서 제목 입력의 상태·저장 판정(WP-3575) — 저장에 실패해도 친 제목이 말없이 옛 제목으로 돌아가지 않게 저장이 성공할 때까지 쥔다.
import { useRef, useState } from 'react'

import { extractApiError, handleApiError, isNetworkError, NETWORK_ERROR_HINT } from '@/lib/api-error'
import { toSingleLine } from '@/lib/singleLine'

/** 저장 실패 토스트 — 서버 문구가 없을 때. */
const SAVE_FAILED = '제목을 저장하지 못했습니다'

/** 제목 아래 안내에 붙일 까닭 — 안내가 이미 「저장되지 않았습니다」로 시작하므로 같은 말을 되풀이하지 않는다(WP-3575). */
function failureReason(e: unknown): string {
  return isNetworkError(e) ? NETWORK_ERROR_HINT : extractApiError(e, '잠시 뒤 다시 시도해 주세요')
}

/** 제목 칸이 쓰는 값과 동작. */
export interface HtmlTitleEdit {
  /** 칸에 보일 제목 — 고치는 중이거나 저장되지 않았으면 내 입력, 아니면 서버 제목. */
  title: string
  /** 지금 칸에 있는 제목의 저장 실패 까닭 — 없으면 null. */
  error: string | null
  change(value: string): void
  /** 칸을 벗어날 때 부른다 — 바뀐 제목을 저장한다. 이미 실패한 제목은 다시 보내지 않는다. */
  commit(): void
  /** Enter 때 부른다 — commit 과 같되 실패한 제목도 다시 보낸다. */
  submit(): void
}

/** HTML 문서 제목 입력 훅(WP-3575) — save 는 저장이 거절되면 reject 하는 promise 를 돌려줘야 한다. */
export function useHtmlTitleEdit({
  serverTitle,
  readOnly,
  save,
}: {
  serverTitle: string
  readOnly: boolean
  save: (title: string) => Promise<unknown>
}): HtmlTitleEdit {
  // 내 입력 — null 이면 서버 제목을 보인다.
  const [draft, setDraft] = useState<string | null>(null)
  // 실패한 제목(보낸 값 — 앞뒤 공백을 뗀 것)과 까닭 — 칸의 입력이 그 제목인 동안만 알린다(공백만 더해도 같은 제목이다).
  const [failure, setFailure] = useState<{ value: string; message: string } | null>(null)
  // 마지막에 보낸 요청(이벤트 처리·응답 콜백에서만 읽고 쓴다) — 요청마다 새 객체라 늦게 온 앞 요청의 응답을 가려낸다.
  // raw 는 이 요청에 마지막으로 맡긴 입력 — 가는 중에 공백만 고치고 칸을 벗어난 것도 저장되면 비운다(WP-3575).
  // saved 는 방금 저장된 뒤 입력을 손대지 않았는지 — 공백만 다른 그 입력을 다시 보내면 그사이 남이 바꾼 제목을 덮는다(WP-3575).
  const lastRef = useRef<{ value: string; raw: string; pending: boolean; saved: boolean } | null>(null)
  // 응답을 기다리는 요청 수 — 뒤 요청이 먼저 끝나도 앞 요청이 아직 서버 제목을 바꿀 수 있다(WP-3575).
  const pendingRef = useRef(0)

  // 실패로 알았던 제목이 서버 제목이 됐으면(응답 유실·남이 같은 제목 저장) 저장된 것이다 — 입력을 놓아 그 뒤의 서버 제목을 따른다.
  if (failure != null && failure.value === serverTitle) {
    if (draft?.trim() === failure.value) setDraft(null)
    setFailure(null)
  }

  const change = (value: string) => {
    if (lastRef.current) lastRef.current.saved = false
    setDraft(toSingleLine(value))
  }

  const send = (retry: boolean) => {
    if (draft == null) return
    const raw = draft
    const value = raw.trim()
    const last = lastRef.current
    // 같은 제목이 이미 가는 중이면 그 결과를 기다린다.
    if (last?.pending && value === last.value) {
      last.raw = raw
      return
    }
    // 이미 저장했거나 서버 제목 그대로면 보낼 것이 없다 — 가는 요청이 있으면 되돌린 제목도 보내야 한다.
    if ((last?.saved && value === last.value) || (value === serverTitle && pendingRef.current === 0)) {
      setDraft(null)
      setFailure(null)
      return
    }
    // 실패한 제목은 Enter 로만 다시 보낸다 — 칸을 스치기만 해도 보내면 그사이 남이 바꾼 제목을 덮는다. 읽기 전용이면 Enter 로도 보내지 않는다.
    if (failure?.value === value && (!retry || readOnly)) return

    const request = { value, raw, pending: true, saved: false }
    lastRef.current = request
    pendingRef.current += 1
    // 다시 보내는 동안 앞 실패 안내를 거둔다 — 남겨 두면 다시 저장이 먹지 않은 것처럼 보인다.
    setFailure(null)
    // 화면을 떠난 뒤에도 실패를 알리도록 mutate 콜백이 아니라 promise 로 받는다.
    void save(value).then(
      () => {
        pendingRef.current -= 1
        // 뒤에 보낸 요청이 있으면 그 요청이 결과를 정한다.
        if (lastRef.current !== request) return
        request.pending = false
        request.saved = true
        // 응답을 기다리는 사이 더 고쳤으면 그 입력은 남긴다(치는 중인 공백도 지우지 않는다).
        const committed = request.raw
        setDraft((cur) => (cur === committed ? null : cur))
      },
      (e: unknown) => {
        pendingRef.current -= 1
        if (lastRef.current !== request) return
        request.pending = false
        handleApiError(e, SAVE_FAILED)
        setFailure({ value, message: failureReason(e) })
      },
    )
  }

  return {
    title: draft ?? serverTitle,
    error: failure != null && failure.value === draft?.trim() ? failure.message : null,
    change,
    commit: () => send(false),
    submit: () => send(true),
  }
}
