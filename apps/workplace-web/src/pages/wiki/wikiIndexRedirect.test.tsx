// /wiki 진입 이동의 페이지 목록 미리 받기(WP-3208) — 스페이스 응답 직후 목적지 공간의 트리를 요청해, 사이드바가 뜨기를 기다리는 직렬 대기를 없앤다.
// 사이드바 없이 진입 컴포넌트만 띄우면 트리 요청을 내는 것은 미리 받기뿐이라 요청 수로 판정할 수 있다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useLocation } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { useWikiTree } from '@/hooks/queries/useWikiTree'
import { useWikiIndexRedirect } from '@/hooks/useWikiIndexRedirect'
import { wikiLastSpaceKey, wikiLastVisitedKey, writeWikiLastVisited } from '@/lib/wikiLastVisited'
import { wikiSpacesHandler } from '@/test/kits/wiki/wikiSpaces'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'
import type { WikiSpace } from '@/types/wiki'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiIndexRedirect } from './WikiIndexRedirect'

const SPACES = [wikiSpace({ id: 1, role: 'OWNER' }), wikiSpace({ id: 2, role: 'OWNER' })]
const userId = testAuthValue.user!.id
const tenantId = testAuthValue.activeTenant?.tenantId

/** 공간·페이지 목록 응답을 깔고, 공간별 페이지 목록 요청 수를 센다. */
function open(ui = <WikiIndexRedirect />, spaces: WikiSpace[] = SPACES) {
  const treeRequests: number[] = []
  const view = renderScreen(ui, {
    path: '/wiki',
    handlers: [
      wikiSpacesHandler(spaces),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) => {
        treeRequests.push(Number(params.id))
        return HttpResponse.json([wikiPageSummary({ id: 11 })])
      }),
      http.get('/api/v1/wiki/pages/:id', ({ params }) =>
        HttpResponse.json(wikiPageDetail({ id: Number(params.id), spaceId: 2 })),
      ),
    ],
  })
  const count = (spaceId: number) => treeRequests.filter((id) => id === spaceId).length
  return { ...view, treeRequests, count }
}

/** 이동이 끝난 뒤에야 트리를 읽는 소비자 — 실제 앱의 사이드바처럼 미리 받기 뒤에 마운트된다. */
function TreeConsumer() {
  const { data } = useWikiTree(1)
  return <div data-testid="tree-count">{data?.length}</div>
}

/** 리다이렉트가 끝난 주소에서만 트리 소비자를 마운트한다 — 미리 받기와 사이드바가 요청 하나를 나눠 쓰는지 본다. */
function WithSidebar() {
  const { pathname } = useLocation()
  return (
    <>
      <WikiIndexRedirect />
      {pathname === '/wiki/spaces/1' && <TreeConsumer />}
    </>
  )
}

/** 모바일 목록(WikiModuleLayout)과 같은 진입 — 'space' 대상 이동만 확인한다. */
function MobileRedirect() {
  useWikiIndexRedirect('space')
  return null
}

describe('/wiki 진입의 페이지 목록 미리 받기', () => {
  test('스페이스 목록이 오면 이동과 함께 그 공간의 페이지 목록을 요청한다', async () => {
    const { location, count } = open()
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    await waitFor(() => expect(count(1)).toBe(1))
    await settleAbsence()
    expect(count(1)).toBe(1)
    expect(count(2)).toBe(0)
  })

  test('마지막으로 본 노트를 복원할 때는 그 노트의 공간 목록을 요청한다', async () => {
    writeWikiLastVisited(wikiLastVisitedKey(userId, tenantId), 21)
    const { location, count } = open()
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2/pages/21'))
    await waitFor(() => expect(count(2)).toBe(1))
    await settleAbsence()
    expect(count(1)).toBe(0)
  })

  test('마지막으로 고른 공간으로 갈 때는 그 공간 목록을 요청한다', async () => {
    writeWikiLastVisited(wikiLastSpaceKey(userId, tenantId), 2)
    const { location, count } = open(<MobileRedirect />)
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2'))
    await waitFor(() => expect(count(2)).toBe(1))
    await settleAbsence()
    expect(count(1)).toBe(0)
  })

  test('공간이 없으면 페이지 목록을 요청하지 않는다', async () => {
    const { treeRequests } = open(<WikiIndexRedirect />, [])
    expect(await screen.findByTestId('wiki-no-spaces')).toBeInTheDocument()
    await settleAbsence()
    expect(treeRequests).toEqual([])
  })

  test('사이드바가 함께 있어도 페이지 목록 요청은 한 번이다', async () => {
    const { count } = open(<WithSidebar />)
    await waitFor(() => expect(screen.getByTestId('tree-count')).toHaveTextContent('1'))
    await settleAbsence()
    expect(count(1)).toBe(1)
  })
})
