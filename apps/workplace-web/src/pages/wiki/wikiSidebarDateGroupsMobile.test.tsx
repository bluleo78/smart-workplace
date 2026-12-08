// 노트 트리 날짜 묶음(WP-2527) 모바일(터치·390px) — 같은 묶음이 그려지고 묶음·「더 보기」를 누를 수 있다.
// matchMedia 결과가 파일 안에서 캐시되므로 뷰포트가 다른 이 판정만 이 파일에 둔다(wikiSidebarMoreTouch.test.tsx 와 같은 이유).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

mockViewport()

const SPACE = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

/** 부모 1 아래 2026-12 12개(id 1001..1012) + 2026-11 8개(id 1101..1108). */
const tree = () => [
  wikiPageSummary({ id: 1, title: '일기', position: 0 }),
  ...Array.from({ length: 12 }, (_, i) => wikiPageSummary({ id: 1001 + i, parentId: 1, title: `2026-12-${String(i + 1).padStart(2, '0')} 일기`, position: i })),
  ...Array.from({ length: 8 }, (_, i) => wikiPageSummary({ id: 1101 + i, parentId: 1, title: `2026-11-${String(i + 1).padStart(2, '0')} 일기`, position: 12 + i })),
]

test('터치에서도 연·월 묶음이 그려지고 묶음 행에는 ⋯ 가 없으며 누르면 토글된다', async () => {
  const { user } = renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(tree())),
    ],
  })
  const m12 = await screen.findByTestId('wiki-tree-group-m:1:2026-12')
  expect(m12).toHaveAttribute('aria-expanded', 'true')
  expect(m12.parentElement!.querySelectorAll('button')).toHaveLength(1)
  // 페이지 행에는 터치 ⋯ 메뉴가 붙는 조건임을 확인(조건이 성립해야 위 단언이 의미가 있다)
  expect(screen.getByTestId('wiki-tree-more-1')).toBeInTheDocument()
  const m11 = screen.getByTestId('wiki-tree-group-m:1:2026-11')
  expect(m11).toHaveAttribute('aria-expanded', 'false')
  await user.click(m11)
  expect(m11).toHaveAttribute('aria-expanded', 'true')
  expect(await screen.findByTestId('wiki-tree-open-1108')).toBeInTheDocument()
})

test('터치에서 월 묶음의 「2개 더 보기」를 누를 수 있다', async () => {
  const { user } = renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(tree())),
    ],
  })
  const more = await screen.findByTestId('wiki-tree-show-more-m:1:2026-12')
  expect(more).toHaveTextContent('2개 더 보기')
  await user.click(more)
  expect(await screen.findByTestId('wiki-tree-open-1001')).toBeInTheDocument()
})
