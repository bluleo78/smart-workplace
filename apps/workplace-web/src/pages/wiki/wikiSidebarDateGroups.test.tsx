// 노트 트리 날짜 묶음(WP-2527) — 연·월 묶음 렌더·개수·정렬·기본 펼침·토글·더 보기·판정 미달·페이지 이동. 모바일(뷰포트 별도)은 wikiSidebarDateGroupsMobile.test.tsx.
import { screen, waitFor, within } from '@testing-library/react'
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

/** 날짜 제목 — 'YYYY-MM-DD 일기'. */
const dateTitle = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} 일기`

/**
 * 부모 1(일기) 아래 날짜 52개 + 날짜가 아닌 「작성 안내」(id 5).
 * 2026-12 12개(id 1000+일, position=일) · 2026-11 20개(id 1100+일) · 2025-12 20개(id 1200+일). position 은 id 오름차순과 같다.
 */
const bigTree = () => {
  const kids = (y: number, m: number, base: number, n: number) =>
    Array.from({ length: n }, (_, i) => wikiPageSummary({ id: base + i + 1, parentId: 1, title: dateTitle(y, m, i + 1), position: base + i + 1 }))
  return [
    wikiPageSummary({ id: 1, title: '일기', position: 0 }),
    // 날짜가 아닌 자식 — position 이 날짜 페이지들보다 커도 묶음 위에 보여야 한다.
    wikiPageSummary({ id: 5, parentId: 1, title: '작성 안내', position: 9999 }),
    ...kids(2026, 12, 1000, 12),
    ...kids(2026, 11, 1100, 20),
    ...kids(2025, 12, 1200, 20),
  ]
}

function open(pages: () => ReturnType<typeof wikiPageSummary>[], path = '/wiki/spaces/1') {
  return renderScreen(<WikiSidebarRoutes />, {
    path,
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(pages())),
    ],
  })
}

/** 화면에 그려진 페이지 열기 단추 id 를 문서 순서대로. */
const openIds = () => screen.queryAllByTestId(/^wiki-tree-open-/).map((el) => Number(el.getAttribute('data-testid')!.replace('wiki-tree-open-', '')))

test('52개 날짜 자식은 연·월 묶음(개수 표시, 최신 먼저)이 되고 날짜가 아닌 자식은 묶음 위에 둔다', async () => {
  open(bigTree)
  const y2026 = await screen.findByTestId('wiki-tree-group-y:1:2026')
  const y2025 = screen.getByTestId('wiki-tree-group-y:1:2025')
  expect(y2026).toHaveTextContent('2026년')
  expect(within(y2026).getByText('32')).toBeInTheDocument()
  // 숫자가 무엇인지 접근 가능한 이름에 담긴다
  expect(screen.getByRole('button', { name: '2026년 32개 페이지' })).toBe(y2026)
  expect(within(y2025).getByText('20')).toBeInTheDocument()
  // 최신 연이 먼저
  expect(y2026.compareDocumentPosition(y2025) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 펼친 연 안: 12월(12) 이 11월(20) 보다 먼저, 개수 표시
  const m12 = screen.getByTestId('wiki-tree-group-m:1:2026-12')
  const m11 = screen.getByTestId('wiki-tree-group-m:1:2026-11')
  expect(m12).toHaveTextContent('12월')
  expect(within(m12).getByText('12')).toBeInTheDocument()
  expect(within(m11).getByText('20')).toBeInTheDocument()
  expect(m12.compareDocumentPosition(m11) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 「작성 안내」(날짜 아님)는 position 이 가장 커도 묶음 행 위에 있다
  const rest = screen.getByTestId('wiki-tree-open-5')
  expect(rest.compareDocumentPosition(y2026) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 12월 묶음 안은 날짜 내림차순(12일 → 3일, 10개) — 앞 두 개가 12·11일
  expect(openIds().filter((id) => id >= 1000 && id < 1100)).toEqual([1012, 1011, 1010, 1009, 1008, 1007, 1006, 1005, 1004, 1003])
})

test('기본은 최신 연·월만 펼친다 — 지난 달·지난 연의 페이지는 안 보인다', async () => {
  open(bigTree)
  await screen.findByTestId('wiki-tree-group-y:1:2026')
  expect(screen.getByTestId('wiki-tree-group-y:1:2026')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-group-m:1:2026-12')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-group-m:1:2026-11')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByTestId('wiki-tree-group-y:1:2025')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('wiki-tree-open-1120')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-tree-open-1220')).not.toBeInTheDocument()
  // 접힌 연 안의 월 묶음 행도 그려지지 않는다
  expect(screen.queryByTestId('wiki-tree-group-m:1:2025-12')).not.toBeInTheDocument()
})

test('지난 연·월 페이지 주소로 열면 그 연·월이 펼쳐져 열린 페이지가 보인다', async () => {
  open(bigTree, '/wiki/spaces/1/pages/1205')
  const row = await screen.findByTestId('wiki-tree-open-1205')
  expect(row).toBeInTheDocument()
  expect(screen.getByTestId('wiki-tree-group-y:1:2025')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-group-m:1:2025-12')).toHaveAttribute('aria-expanded', 'true')
})

test('묶음 행은 클릭·Enter·Space 로 토글되고 ＋·⋯ 가 없으며 끌 수 없다', async () => {
  const { user } = open(bigTree)
  const m12 = await screen.findByTestId('wiki-tree-group-m:1:2026-12')
  // 행 안에 단추는 묶음 단추 하나뿐(＋·⋯ 없음), 정렬 가능 행이 아니다(dnd-kit 이 붙이는 aria-roledescription 없음)
  expect(m12.parentElement!.querySelectorAll('button')).toHaveLength(1)
  expect(m12).not.toHaveAttribute('aria-roledescription')
  expect(m12.closest('[aria-roledescription]')).toBeNull()
  // 비교: 페이지 행은 정렬 가능이다
  expect(screen.getByTestId('wiki-tree-row-1012')).toHaveAttribute('aria-roledescription')

  await user.click(m12)
  expect(m12).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('wiki-tree-open-1012')).not.toBeInTheDocument()
  m12.focus()
  await user.keyboard('{Enter}')
  expect(m12).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-open-1012')).toBeInTheDocument()
  await user.keyboard(' ')
  expect(m12).toHaveAttribute('aria-expanded', 'false')
})

test('월 묶음 안 페이지가 10개를 넘으면 「2개 더 보기」가 뜨고 누르면 나머지가 보인다', async () => {
  const { user } = open(bigTree)
  const more = await screen.findByTestId('wiki-tree-show-more-m:1:2026-12')
  expect(more).toHaveTextContent('2개 더 보기')
  expect(screen.queryByTestId('wiki-tree-open-1001')).not.toBeInTheDocument()
  await user.click(more)
  expect(await screen.findByTestId('wiki-tree-open-1001')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-tree-open-1002')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-tree-show-more-m:1:2026-12')).not.toBeInTheDocument()
})

test('날짜 자식 비율이 80% 미만이면 묶이지 않고 그대로 나열된다', async () => {
  // 10개 중 날짜 7개(70%)
  const pages = () => [
    wikiPageSummary({ id: 1, title: '일기', position: 0 }),
    ...Array.from({ length: 7 }, (_, i) => wikiPageSummary({ id: 100 + i, parentId: 1, title: dateTitle(2026, 12, i + 1), position: i })),
    ...Array.from({ length: 3 }, (_, i) => wikiPageSummary({ id: 200 + i, parentId: 1, title: `메모 ${i + 1}`, position: 7 + i })),
  ]
  open(pages)
  await screen.findByTestId('wiki-tree-open-100')
  expect(screen.queryByTestId(/^wiki-tree-group-/)).not.toBeInTheDocument()
  expect(openIds()).toEqual([1, 100, 101, 102, 103, 104, 105, 106, 200, 201, 202])
})

test('날짜 페이지의 하위 페이지는 묶음 안에서도 그 아래에 보인다', async () => {
  const pages = () => [...bigTree(), wikiPageSummary({ id: 900, parentId: 1012, title: '회의 메모', position: 0 })]
  open(pages)
  const child = await screen.findByTestId('wiki-tree-open-900')
  const parent = screen.getByTestId('wiki-tree-open-1012')
  expect(parent.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(child).toHaveTextContent('회의 메모')
})

test('묶음을 눌러 둔 뒤 다른 페이지로 옮기면 누른 토글은 버려지고 열린 페이지의 묶음이 펼쳐진다', async () => {
  const { user } = open(bigTree, '/wiki/spaces/1/pages/1012')
  // 12월 접기(열린 페이지 1012 기준 토글) + 11월 펼치기
  await user.click(await screen.findByTestId('wiki-tree-group-m:1:2026-12'))
  expect(screen.getByTestId('wiki-tree-group-m:1:2026-12')).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByTestId('wiki-tree-group-m:1:2026-11'))
  // 11월 페이지(1119)를 열면 — 11월은 열린 페이지가 들어 펼쳐 있고, 12월 접힘 토글은 옛 것이라 기본(최신 월 펼침)으로 돌아간다
  await user.click(await screen.findByTestId('wiki-tree-open-1119'))
  await waitFor(() => expect(screen.getByTestId('wiki-tree-group-m:1:2026-12')).toHaveAttribute('aria-expanded', 'true'))
  expect(screen.getByTestId('wiki-tree-group-m:1:2026-11')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('wiki-tree-open-1119')).toBeInTheDocument()
})

test('묶음 행·더 보기 행도 목록 항목이고 화면 단계대로 aria-level 을 알린다(WP-2601)', async () => {
  open(bigTree)
  const groupBtn = await screen.findByTestId('wiki-tree-group-y:1:2026')
  const list = screen.getByTestId('wiki-tree-list')
  await screen.findByTestId('wiki-tree-show-more-m:1:2026-12')
  expect(list.children.length).toBeGreaterThan(0)
  for (const child of Array.from(list.children)) expect(child).toHaveAttribute('role', 'listitem')
  const level = (el: HTMLElement) => el.closest('[role=listitem]')!.getAttribute('aria-level')
  expect(level(screen.getByTestId('wiki-tree-row-1'))).toBe('1')
  expect(level(screen.getByTestId('wiki-tree-row-5'))).toBe('2')
  expect(level(groupBtn)).toBe('2')
  expect(level(screen.getByTestId('wiki-tree-group-m:1:2026-12'))).toBe('3')
  expect(level(screen.getByTestId('wiki-tree-row-1012'))).toBe('4')
  expect(level(screen.getByTestId('wiki-tree-show-more-m:1:2026-12'))).toBe('4')
})

// WP-3534: 들여쓰기는 depth 4(64px)에서 멈추지만 aria-level 은 실제 단계를 알린다 — 묶음·더 보기 행도 페이지 행과 같은 줄에 선다.
test('깊은 자리의 묶음 행·더 보기 행도 들여쓰기는 64px 에서 멈추고 aria-level 은 실제 단계다', async () => {
  // 「일기」(id 1) 위에 부모 4개를 겹쳐 「일기」를 depth 4 에 둔다 — 연 묶음 5 · 월 묶음 6 · 더 보기 7.
  const pages = () => [
    ...Array.from({ length: 4 }, (_, i) =>
      wikiPageSummary({ id: 501 + i, parentId: i === 0 ? null : 500 + i, title: `상위 ${i + 1}`, position: 0 }),
    ),
    ...bigTree().map((p) => (p.id === 1 ? { ...p, parentId: 504 } : p)),
  ]
  open(pages)
  const year = await screen.findByTestId('wiki-tree-group-y:1:2026')
  const rows = [
    { el: year, level: '6' },
    { el: screen.getByTestId('wiki-tree-group-m:1:2026-12'), level: '7' },
    { el: await screen.findByTestId('wiki-tree-show-more-m:1:2026-12'), level: '8' },
  ]
  for (const { el, level } of rows) {
    const item = el.closest<HTMLElement>('[role=listitem]')!
    expect(item).toHaveAttribute('aria-level', level)
    expect(item.style.paddingLeft).toBe('64px')
  }
})
