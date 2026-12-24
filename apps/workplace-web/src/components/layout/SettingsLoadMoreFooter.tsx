// 설정 목록 끝 푸터 — SettingsPage 본문 스크롤 칸을 sentinel root 로 넘기는 LoadMoreFooter (WP-3322).
// SettingsPage 의 children 으로 그려져야 Provider 안에서 root 를 읽는다 — 페이지 본문에서 읽으면 null(뷰포트)이라
// 선행 로드 여유(200px)가 칸 클리핑에 먹혀 바닥에 닿아야 다음 묶음을 요청한다.
import type { ComponentProps } from 'react'

import { LoadMoreFooter } from '@/components/ui/load-more-footer'

import { useSettingsScrollRoot } from './settingsScrollRoot'

export function SettingsLoadMoreFooter(props: Omit<ComponentProps<typeof LoadMoreFooter>, 'root'>) {
  const scrollRoot = useSettingsScrollRoot()
  return <LoadMoreFooter {...props} root={scrollRoot} />
}
