import { type RefObject, useEffect, useRef } from 'react'

import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

/**
 * 버전 기록 목록은 둔 채 미리보기만 닫힐 때의 초점 복귀(WP-3555) — 데스크톱 패널과 모바일 전체화면이 함께 쓴다.
 * 누른 단추(미리보기 바 「닫기」·「복원」, 모바일 ‹)가 미리보기와 함께 사라져 다음 Tab 이 화면 처음부터 시작했다.
 * - 보던 판의 줄로 돌린다. 줄이 없거나(목록에 없는 rev 주소) 비활성이면(AI 작성 중) 목록의 닫기 단추로 돌린다.
 * - 비활성이 된 줄에 초점이 있던 때도 잃은 것으로 본다 — 브라우저는 이 효과가 돈 뒤에야 비활성 요소의 초점을 뺀다.
 * - 초점이 다른 곳에 살아 있으면(「현재 버전」 누름, ✕ 에 둔 채 뒤로 가기) 빼앗지 않는다.
 * - 목록째 닫히면 이 훅을 쓰는 화면도 사라져 돌지 않는다 — 그때는 WikiEditor 가 페이지 메뉴로 돌린다.
 *
 * @param selectedVersion 미리보기 중인 판(없으면 null)
 * @param listRef 줄을 찾을 범위 — 줄의 고르기 단추는 data-revision-version 을 갖는다
 * @param closeRef 줄로 돌릴 수 없을 때 대신 받을 목록 닫기 단추
 */
export function useRevisionPreviewFocus(
  selectedVersion: number | null,
  listRef: RefObject<HTMLElement | null>,
  closeRef: RefObject<HTMLElement | null>,
) {
  const viewedRef = useRef(selectedVersion)
  useEffect(() => {
    const viewed = viewedRef.current
    viewedRef.current = selectedVersion
    if (viewed == null || selectedVersion != null) return
    if (!focusLostOrDetached() && !document.activeElement?.matches(':disabled')) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-revision-version="${viewed}"]:not(:disabled)`)
    // preventScroll 을 쓰지 않는다 — 긴 목록에서 줄이 화면 밖이면 초점이 어디 있는지 보이게 스크롤한다.
    const target = row ?? closeRef.current
    target?.focus()
  }, [selectedVersion, listRef, closeRef])
}
