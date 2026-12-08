// 노트 트리 「N개 더 보기」 뒤 포커스 — 터치(coarse 포인터)·편집 권한일 때(WP-2526 리뷰 후속).
// 터치에서는 부모 행에 ⋯ 메뉴(TouchRowActionsMenu, testid wiki-tree-more-<id>)가 붙는다. 포커스가 그 메뉴로 튀지 않고
// 새로 보인 첫 자식의 열기 단추(또는 남은 「더 보기」)로 가는지 본다. matchMedia 결과가 파일 안에서 캐시되므로 뷰포트가 다른 이 판정만 이 파일에 둔다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

mockViewport()

const SPACE = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

/** 부모 1(최상위) 아래 id 100.. 의 자식 n개. */
const withKids = (n: number) => () => [
  wikiPageSummary({ id: 1, title: '부모', position: 0 }),
  ...Array.from({ length: n }, (_, i) => wikiPageSummary({ id: 100 + i, parentId: 1, title: `자식 ${i + 1}`, position: i })),
]

function open(tree: () => ReturnType<typeof wikiPageSummary>[]) {
  return renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(tree())),
    ],
  })
}

test('터치·편집 권한에서 마지막 「더 보기」를 누르면 포커스가 새 첫 자식 열기 단추로 간다 — 부모 ⋯ 메뉴가 아니다', async () => {
  const { user } = open(withKids(28))
  // 터치 행 메뉴가 그려졌는지(같은 testid 충돌이 실제로 있던 조건) 먼저 확인
  expect(await screen.findByTestId('wiki-tree-more-1')).toBeInTheDocument()
  await user.click(await screen.findByTestId('wiki-tree-show-more-1'))
  await waitFor(() => expect(screen.getByTestId('wiki-tree-open-110')).toHaveFocus())
  expect(screen.getByTestId('wiki-tree-more-1')).not.toHaveFocus()
})

test('터치에서 「더 보기」가 남아 있으면 포커스가 그 단추에 머문다 — 부모 ⋯ 메뉴가 아니다', async () => {
  const { user } = open(withKids(50))
  await user.click(await screen.findByTestId('wiki-tree-show-more-1'))
  await waitFor(() => expect(screen.getByTestId('wiki-tree-show-more-1')).toHaveFocus())
  expect(screen.getByTestId('wiki-tree-more-1')).not.toHaveFocus()
})

test('포커스 이동은 preventScroll 로 불린다 — Safari 에서 펼친 행을 건너뛰어 스크롤되지 않게', async () => {
  const spy = vi.spyOn(HTMLElement.prototype, 'focus')
  try {
    const { user } = open(withKids(28))
    await user.click(await screen.findByTestId('wiki-tree-show-more-1'))
    await waitFor(() => expect(screen.getByTestId('wiki-tree-open-110')).toHaveFocus())
    // 새 첫 자식 열기 단추에 간 focus() 호출은 모두 preventScroll 옵션을 가진다
    const idx = spy.mock.contexts.findIndex((c) => (c as HTMLElement).dataset.openPage === '110')
    expect(idx).toBeGreaterThanOrEqual(0)
    expect(spy.mock.calls[idx][0]).toEqual({ preventScroll: true })
  } finally {
    spy.mockRestore()
  }
})
