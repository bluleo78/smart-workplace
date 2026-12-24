// 「연결이 끊긴 채 목록 끝」 화면 테스트의 공용 조각(WP-3401). 끊김은 TanStack 의 onlineManager 로 만든다.
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, expect } from 'vitest'

import { NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'

import type { controlIntersection } from './kits/layout'

/**
 * 끊고 잇는 함수를 돌려준다. 파일이나 describe 맨 위에서 부른다 — 부른 범위의 테스트가 끝날 때마다(실패해도) 다시 연결한다.
 * onlineManager 는 전역이라 되돌리지 않으면 다음 테스트가 끊긴 채 시작한다. 테스트가 직접 끊은 것도 함께 되돌아온다.
 */
export function controlOnline() {
  afterEach(() => act(() => onlineManager.setOnline(true)))
  return {
    goOffline: () => act(() => onlineManager.setOnline(false)),
    goOnline: () => act(() => onlineManager.setOnline(true)),
  }
}

/** 읽기 도구 안내(status) 가운데 끊김을 말하는 것들 — 두 번 읽지 않는지는 개수로 본다. 첫 묶음·다시 받기의 멈춤은 LIST_PAUSED_LABEL 을 준다. */
export function pausedStatuses(label = NEXT_PAGE_PAUSED_LABEL): HTMLElement[] {
  return screen.queryAllByRole('status').filter((el) => el.textContent === label)
}

/** 끊김을 말하는 안내가 있는지. */
export function pausedAnnounced(label = NEXT_PAGE_PAUSED_LABEL): boolean {
  return pausedStatuses(label).length > 0
}

/** 목록 끝 감시 줄(data-testid 가 testId 인 요소나 그 안)이 화면에 들어온 것처럼 알린다 — 지켜보기를 시작한 뒤에 보낸다. */
export async function reachEnd(io: ReturnType<typeof controlIntersection>, testId: string) {
  const isEnd = (el: Element) => el.closest(`[data-testid="${testId}"]`) !== null
  await waitFor(() => expect(io.watching().some(isEnd)).toBe(true))
  io.set(isEnd)
}
