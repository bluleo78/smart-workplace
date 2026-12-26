import type { ComponentProps } from 'react'
import { useNavigate } from 'react-router-dom'

import { type EmptyStateAction, ListEmptyState } from '@/components/issue/ListEmptyState'

import { useWikiSpaces } from '../../hooks/queries/useWikiSpaces'
import { useCreateWikiPageAndOpen } from './useCreateWikiPageAndOpen'
import { pickWikiCreateSpaceId } from './wikiEmptyNextAction'
import { useWikiRoutes } from './WikiRoutesContext'

/**
 * 노트 목록(최근·즐겨찾기)의 빈 상태(WP-3097) — ListEmptyState 에 다음 행동 단추를 붙여 루트 빈 상태처럼 4요소로 맞춘다.
 * 단추(새 페이지 만들기 / 노트로 가기)는 공간 목록으로 정해지는데, 이 컴포넌트는 빈 상태일 때만 그려지므로
 * 목록이 있는 화면은 공간 목록을 요청하지 않는다. 단추 testId 는 `${testId}-create` · `${testId}-go-notes`.
 */
export function WikiListEmptyState(props: Omit<ComponentProps<typeof ListEmptyState>, 'action' | 'secondaryAction'>) {
  const action = useWikiEmptyNextAction(props.testId)
  return <ListEmptyState {...props} action={action} />
}

/**
 * 다음 행동 단추 하나 — 공간 조회가 성공했고 내 개인 공간이 있으면 「새 페이지 만들기」(빈 페이지를 만들고 연다),
 * 아니면 「노트로 가기」(노트 홈). 조회 중·실패일 때 만들기를 내놓지 않는 건 공간을 모르는 채 잘못된 곳에 만들지 않기 위해서다.
 */
function useWikiEmptyNextAction(testIdPrefix: string): EmptyStateAction {
  const navigate = useNavigate()
  const routes = useWikiRoutes()
  const spaces = useWikiSpaces()
  const spaceId = spaces.isSuccess ? pickWikiCreateSpaceId(spaces.data) : null
  const { create, isPending } = useCreateWikiPageAndOpen(spaceId)

  if (spaceId == null) {
    // WP-3666: busy 를 주어야 반복 Enter 막기가 붙는다 — 별을 빼고 초점이 이 단추로 온 뒤 누르고 있던 Enter 가 누르지 않게.
    return { label: '노트로 가기', onClick: () => navigate(routes.homePath()), testId: `${testIdPrefix}-go-notes`, busy: false }
  }
  return {
    label: '새 페이지 만들기',
    // 만들기 실패는 useCreatePage 의 onError 가 알린다 — 여기서는 미처리 거부만 삼킨다.
    onClick: () => {
      if (!isPending) void create(null, 'title').catch(() => undefined)
    },
    testId: `${testIdPrefix}-create`,
    busy: isPending,
  }
}
