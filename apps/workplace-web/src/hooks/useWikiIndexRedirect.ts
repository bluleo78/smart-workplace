import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'

import {
  clearWikiLastVisited,
  isWikiPageGone,
  readWikiLastVisited,
} from '../lib/wikiLastVisited'
import { useWikiPage } from './queries/useWikiPage'
import { useWikiSpaces } from './queries/useWikiSpaces'
import { wikiTreeQuery } from './queries/useWikiTree'
import { useWikiLastSpaceKey, useWikiLastVisitedKey } from './useWikiLastVisitedKey'

/**
 * /wiki 진입 시 열 곳을 정해 replace 이동한다 — 데스크톱 본문(WikiIndexRedirect)과 모바일 목록(WikiModuleLayout)이 공유.
 * 1) (target='space' 만) 마지막으로 고른 공간이 아직 목록에 있으면 그 공간 목록으로(WP-180). 없어졌으면 기록을 지운다.
 * 2) 마지막으로 본 노트 기록이 있으면 서버에서 다시 조회해 열 수 있을 때 그곳으로 복원.
 * 3) 기록이 없거나 삭제(404)·권한 상실(403)이면 기록을 지우고 첫 스페이스(개인 위키)로 이동.
 * 4) 스페이스가 0개면 이동하지 않는다(호출부가 빈 상태를 그림). 목록 조회가 실패하면 첫 공간으로는 이동하지 않는다(호출부가 실패 안내) — 마지막으로 본 노트 복원은 공간 목록과 따로 조회해 그대로 한다.
 * 이동 직전에 목적지 공간의 페이지 목록을 미리 받는다 — 라우트 전환이 lazy 페이지 청크를 기다리는 동안에는 사이드바의 트리 요청이 시작되지 않아 그만큼 목록이 늦는다(WP-3208).
 *   prefetchQuery 는 거부하지 않으므로 실패 안내는 목록을 그리는 쪽이 맡는다.
 * target: 'page' 는 그 페이지를 연다(데스크톱). 'space' 는 스페이스 목록을 연다(모바일 — 앱은 목록에서 시작, WP-178).
 */
export function useWikiIndexRedirect(target: 'page' | 'space') {
  const spacesQuery = useWikiSpaces()
  const { data: spaces, isLoading } = spacesQuery
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const lastVisitedKey = useWikiLastVisitedKey()
  const lastSpaceKey = useWikiLastSpaceKey()
  const storedSpaceId = useMemo(
    () => (target === 'space' && lastSpaceKey ? readWikiLastVisited(lastSpaceKey) : null),
    [target, lastSpaceKey],
  )
  // 공간 기록이 유효하면 페이지 기록은 보지 않는다(조회 생략) — 공간 기록이 더 최근 선택을 반영한다.
  // 공간 기록이 사라진 공간이면(목록 확인 후) 페이지 기록으로 넘어간다. 목록 로딩 중엔 판정을 미룬다.
  const spaceKept = storedSpaceId != null && !!spaces?.some((s) => s.id === storedSpaceId)
  const spaceGone = storedSpaceId != null && spaces != null && !spaceKept
  const storedPageId = useMemo(
    () => ((storedSpaceId == null || spaceGone) && lastVisitedKey ? readWikiLastVisited(lastVisitedKey) : null),
    [storedSpaceId, spaceGone, lastVisitedKey],
  )
  // 기록이 없으면 비활성(조회 안 함). 캐시 데이터가 있어도 staleTime 0 이라 마운트 시 재조회하므로
  // isFetching 동안은 판정을 미뤄, 그 사이 삭제된 페이지로 잘못 복원하지 않는다.
  const lastPage = useWikiPage(storedPageId)
  // isPending 도 본다 — 공간 기록이 무효로 판정된 직후 조회가 막 켜진 렌더에서 첫 공간으로 앞질러 가지 않게.
  const restorePending = storedPageId != null && (lastPage.isFetching || lastPage.isPending)

  useEffect(() => {
    if (restorePending) return
    // 목적지 공간의 페이지 목록을 미리 받고 이동한다 — 어느 갈래든 둘을 함께 한다.
    const go = (spaceId: number, path = `/wiki/spaces/${spaceId}`) => {
      void queryClient.prefetchQuery(wikiTreeQuery(spaceId))
      navigate(path, { replace: true })
    }
    // 공간 기록은 공간 목록 기준으로 판정 — 사라졌으면(삭제·권한 상실) 기록을 지우고 페이지 기록 → 첫 공간 순으로.
    // 목록 로딩 중엔 둘 다 false 이고 storedPageId 도 null 이라 아래에서 아무것도 하지 않는다.
    if (spaceKept) {
      go(storedSpaceId)
      return
    }
    if (spaceGone && lastSpaceKey) clearWikiLastVisited(lastSpaceKey)
    if (storedPageId != null && !lastPage.isError && lastPage.data) {
      // 스페이스는 저장값이 아니라 조회 응답 기준 — 페이지가 다른 스페이스로 옮겨졌어도 정확히 연다.
      const { spaceId, id } = lastPage.data
      go(spaceId, target === 'page' ? `/wiki/spaces/${spaceId}/pages/${id}` : undefined)
      return
    }
    // 삭제·권한 상실만 기록 정리. 5xx·네트워크 오류는 일시적이므로 다음 진입에 다시 시도한다.
    if (lastVisitedKey && lastPage.isError && isWikiPageGone(lastPage.error)) {
      clearWikiLastVisited(lastVisitedKey)
    }
    if (spaces && spaces.length > 0) {
      go(spaces[0].id)
    }
  }, [target, restorePending, storedSpaceId, spaceKept, spaceGone, lastSpaceKey, storedPageId, lastPage.isError, lastPage.error, lastPage.data, lastVisitedKey, spaces, navigate, queryClient])

  // spacesQuery — 첫 조회 실패(isLoadingError)를 「준비 중…」 대신 실패 안내 + 다시 시도로 그리게 넘긴다(WP-865).
  return { spaces, isLoading, restorePending, spacesQuery }
}
