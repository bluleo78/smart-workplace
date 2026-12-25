// useUserListWindow — 구성원 목록 창 렌더링(WP-3292). 1,000행을 모두 그려 페이지 추가·검색 타이핑·목록 복귀가 멈추던 것을,
// 첫 커밋부터 화면 근처 행만 그린다. 본체는 공용 훅 useMeasuredRowWindow 이고, 여기서는 구성원 표의 어림 높이만 정한다.
import { useSyncExternalStore } from 'react'

import { useMeasuredRowWindow } from '@/hooks/useMeasuredRowWindow'
import { createMediaQueryStore } from '@/lib/mobile/mediaQueryStore'

/** 안 잰 행의 어림 높이(px) — 가장 흔한 실측 높이. */
export const USER_ROW_H_DESKTOP = 53
export const USER_ROW_H_MOBILE = 79

/** 표가 역할 열을 접는 md(768px) 미만인지 — 앱의 모바일 기준(lg)과 달라 따로 구독한다. */
const belowMdStore = createMediaQueryStore('(max-width: 767px)')

type Options = {
  /** 화면 순서의 행 키(String(user.id)). */
  keys: readonly string[]
  /** 설정 본문 스크롤 요소. */
  scrollEl: HTMLElement | null
  /** tbody — 행은 tr[data-index]. */
  bodyEl: HTMLTableSectionElement | null
  /** 검색·역할 조건 — 바뀌면 옛 스크롤 앵커를 버린다. */
  resetKey: string
}

/** 구성원 목록의 창 렌더링 조각을 계산한다. segments 가 null 이면 창이 꺼진 것(100행 이하)이라 전부 그린다. */
export function useUserListWindow({ keys, scrollEl, bodyEl, resetKey }: Options) {
  // 역할 배지 줄바꿈으로 행 높이가 제각각이라 어림값은 안 잰 행에만 쓰인다.
  const estimate = useSyncExternalStore(belowMdStore.subscribe, belowMdStore.getSnapshot) ? USER_ROW_H_MOBILE : USER_ROW_H_DESKTOP
  return useMeasuredRowWindow({ keys, scrollEl, bodyEl, estimate, resetKey })
}
