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
 * 다음 행동 단추 하나 — 받은 공간 목록에 내 개인 공간이 있으면 「새 페이지 만들기」(빈 페이지를 만들고 연다),
 * 없거나 못 받았으면(실패·오프라인으로 멈춤) 「노트로 가기」(노트 홈). 공간을 모르는 채 잘못된 곳에 만들지 않는다.
 * 처음 받는 동안에는 「새 페이지 만들기」를 누를 수 없게 둔다 — 단추가 같은 자리에서 바뀌는 순간 눌러 엉뚱한 곳으로 가지 않게.
 */
function useWikiEmptyNextAction(testIdPrefix: string): EmptyStateAction {
  const navigate = useNavigate()
  const routes = useWikiRoutes()
  const spaces = useWikiSpaces()
  // 받은 목록이 있으면 그것으로 정한다 — 다시 받기가 실패해도(isSuccess 가 거짓, 목록은 남음) 단추가 바뀌지 않게.
  const spaceId = pickWikiCreateSpaceId(spaces.data)
  const { create, isPending } = useCreateWikiPageAndOpen(spaceId)

  // 처음 실제로 받는 중(isLoading)에는 「새 페이지 만들기」를 누를 수 없게 둔다 — 오프라인으로 멈춘 조회는 끝나지 않으니 「노트로 가기」로 나갈 길을 둔다.
  const loading = spaces.isLoading
  if (spaceId == null && !loading) {
    return { label: '노트로 가기', onClick: () => navigate(routes.homePath()), testId: `${testIdPrefix}-go-notes` }
  }
  return {
    label: '새 페이지 만들기',
    // 만들기 실패는 useCreatePage 의 onError 가 알린다 — 여기서는 미처리 거부만 삼킨다.
    onClick: () => {
      void create(null).catch(() => undefined)
    },
    testId: `${testIdPrefix}-create`,
    disabled: loading || isPending,
  }
}
