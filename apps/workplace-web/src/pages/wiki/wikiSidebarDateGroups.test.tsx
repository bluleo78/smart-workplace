// 노트 트리 날짜 묶음(WP-2527) 기본 동작 — 연·월 묶음 렌더·토글. 전체 판정은 후속 테스트가 맡고 여기는 배선 확인용이다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

const SPACE = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

/** 부모 1 아래 날짜 제목 자식 — 2026-12 에 3개, 2025-11 에 7개(합 10개, 모두 날짜형). */
const tree = () => [
  wikiPageSummary({ id: 1, title: '일기', position: 0 }),
  ...Array.from({ length: 3 }, (_, i) => wikiPageSummary({ id: 100 + i, parentId: 1, title: `2026-12-0${i + 1} 일기`, position: i })),
  ...Array.from({ length: 7 }, (_, i) => wikiPageSummary({ id: 200 + i, parentId: 1, title: `2025-11-0${i + 1} 일기`, position: 3 + i })),
]

test('날짜 자식은 연·월 묶음으로 보이고 최신 연·월만 펼쳐진다 — 묶음을 누르면 펼친다', async () => {
  const { user } = renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(tree())),
    ],
  })
  const y2026 = await screen.findByTestId('wiki-tree-group-y:1:2026')
  expect(y2026).toHaveAttribute('aria-expanded', 'true')
  expect(y2026).toHaveTextContent('2026년')
  expect(screen.getByTestId('wiki-tree-group-m:1:2026-12')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-open-100')).toBeInTheDocument()
  // 지난 연은 접혀 있어 페이지가 없다.
  expect(screen.getByTestId('wiki-tree-group-y:1:2025')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('wiki-tree-open-200')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('wiki-tree-group-y:1:2025'))
  await user.click(await screen.findByTestId('wiki-tree-group-m:1:2025-11'))
  expect(await screen.findByTestId('wiki-tree-open-200')).toBeInTheDocument()
})
