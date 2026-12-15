// 노트 사이드바 행 본문 다시 그리기 범위(WP-2882) — 접기·펼치기에 바뀐 행의 본문만 다시 그린다.
// useIsWikiPageStarred 는 행 본문이 렌더될 때마다 한 번 불리므로 호출한 pageId 를 모아 본문 렌더를 센다.
// vi.mock 이 파일 전체에 걸려 wikiSidebar.test.tsx 와 분리했다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

const calls: number[] = []
vi.mock('@/hooks/queries/useWikiStars', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/hooks/queries/useWikiStars')>()
  return {
    ...orig,
    useIsWikiPageStarred: (pageId: number) => {
      calls.push(pageId)
      return orig.useIsWikiPageStarred(pageId)
    },
  }
})

const PERSONAL = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })
const TEAM = wikiSpace({ id: 2, type: 'TEAM', name: '팀 노트', role: 'OWNER' })
const TEAM_TREE = [wikiPageSummary({ id: 201, title: '팀페이지', parentId: null, position: 0 })]
const TREE = [
  wikiPageSummary({ id: 1, title: '루트1', parentId: null, position: 0 }),
  wikiPageSummary({ id: 2, title: '루트2', parentId: null, position: 1 }),
  wikiPageSummary({ id: 3, title: '루트3', parentId: null, position: 2 }),
  ...[1, 2, 3].flatMap((p) =>
    [1, 2].map((n) => wikiPageSummary({ id: p * 10 + n, title: `하위${p}${n}`, parentId: p, position: n - 1 })),
  ),
]

function open() {
  return renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([PERSONAL, TEAM])),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) => HttpResponse.json(Number(params.id) === 2 ? TEAM_TREE : TREE)),
      http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json([])),
    ],
  })
}

beforeEach(() => {
  calls.length = 0
})

async function allRowsShown() {
  for (const id of [1, 2, 3, 11, 12, 21, 22, 31, 32]) {
    await screen.findByTestId(`wiki-tree-row-${id}`)
  }
}

test('행 하나를 접으면 그 행 본문만 다시 그린다(WP-2882)', async () => {
  const { user } = open()
  await allRowsShown()
  calls.length = 0
  await user.click(screen.getByRole('button', { name: '루트2 접기' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-21')).not.toBeInTheDocument())
  // StrictMode 이중 렌더가 있어도 id 집합으로 비교한다.
  expect(new Set(calls)).toEqual(new Set([2]))
})

test('다시 펼치면 그 행 본문과 다시 나타난 하위만 그린다(WP-2882)', async () => {
  const { user } = open()
  await allRowsShown()
  await user.click(screen.getByRole('button', { name: '루트2 접기' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-21')).not.toBeInTheDocument())
  calls.length = 0
  await user.click(screen.getByRole('button', { name: '루트2 펼치기' }))
  await screen.findByTestId('wiki-tree-row-21')
  await screen.findByTestId('wiki-tree-row-22')
  expect(new Set(calls)).toEqual(new Set([2, 21, 22]))
})

test('행을 누르면 그 페이지가 열린다(WP-2882)', async () => {
  const { user, location } = open()
  await user.click(await screen.findByTestId('wiki-tree-open-11'))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/11'))
})

// 안정 콜백(한 번 만든 참조)이 옛 공간의 openPage 를 붙잡지 않는지 — 공간을 바꾼 뒤 연 행은 새 공간 주소로 간다.
test('공간을 바꾼 뒤 행을 누르면 새 공간의 페이지로 간다(WP-2882)', async () => {
  const { user, location } = open()
  await allRowsShown()
  await user.click(await screen.findByRole('combobox'))
  await user.click(await screen.findByRole('option', { name: /팀 노트/ }))
  await user.click(await screen.findByTestId('wiki-tree-open-201'))
  await waitFor(() => expect(location()).toBe('/wiki/spaces/2/pages/201'))
})
