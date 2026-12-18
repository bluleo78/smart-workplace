// 타임라인 목록 정렬(WP-3027) — 페이지 테스트. 머리글로 고른 정렬이 에픽 접기·펼치기·눈금 바꾸기 뒤에도 유지되고,
// 시작일 정렬에서 미정 하위가 placeholder 날짜로 섞이지 않고 맨 뒤에 오는지 SVAR 그리드 DOM 으로 본다(리뷰 후속 — E2E @wiring 에서 옮김).
// ↕ 글리프의 계산 스타일은 브라우저가 있어야 해 E2E(timeline-sort.spec.ts, @layout)에 남는다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import TimelinePage from '@/pages/projects/timeline/TimelinePage'
import { atRoute } from '@/test/kits/projects/atRoute'
import { InProjectTabs } from '@/test/kits/projects/projectTabs'
import { KEY, stubCanvas, timelineApi } from '@/test/kits/projects/timeline'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'

stubCanvas()

const EPIC = makeEpicType()
const epic40 = { number: 40, title: '가 에픽', type: EPIC }
const epic60 = { number: 60, title: '나 에픽', type: EPIC }
/** 에픽 2개(각 하위 2건, 가 에픽에는 날짜 없는 「바 미정」 하위 1건 더) + 에픽 없는 이슈 1건. */
const ISSUES = [
  createIssue({ number: 40, title: '가 에픽', type: EPIC, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 3 }),
  createIssue({ number: 41, title: '가 하위', parent: epic40, startDate: '2026-07-02', dueDate: '2026-07-06' }),
  createIssue({ number: 42, title: '다 하위', parent: epic40, startDate: '2026-07-03', dueDate: '2026-07-07' }),
  // 날짜 없는 하위 — 그리드엔 「미정」 행으로, SVAR 에는 placeholder 날짜(에픽 시작일)로 들어간다.
  createIssue({ number: 43, title: '바 미정', parent: epic40 }),
  createIssue({ number: 60, title: '나 에픽', type: EPIC, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 2 }),
  createIssue({ number: 61, title: '라 하위', parent: epic60, startDate: '2026-07-02', dueDate: '2026-07-06' }),
  createIssue({ number: 62, title: '마 하위', parent: epic60, startDate: '2026-07-03', dueDate: '2026-07-07' }),
  createIssue({ number: 18, title: '에픽 없는 이슈', dueDate: '2026-07-08' }),
]

const GRID = '.timeline-gantt-root .wx-grid'
const grid = () => document.querySelector<HTMLElement>(GRID)!
const rowOf = (text: string) => [...document.querySelectorAll<HTMLElement>(`${GRID} .wx-row`)].find((r) => r.textContent?.includes(text))
/** 보이는 그리드 행의 이슈 열 텍스트(위→아래). 하위 행은 이슈 키가 앞에 붙는다. */
const titles = () =>
  [...document.querySelectorAll<HTMLElement>(`${GRID} .wx-table-box .wx-row`)].map(
    (r) => r.querySelector<HTMLElement>('.wx-cell')?.textContent?.trim() ?? '',
  )
const epics = () => titles().filter((t) => t.includes('에픽 ('))
const kids = () => titles().filter((t) => t.includes('하위') || t.includes('미정'))
const header = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(`${GRID} [role="columnheader"]`)].find((h) => h.textContent?.includes(name))!

/** 그룹 행의 토글 아이콘을 누른다 — SVAR 는 detail>1 을 무시하므로 detail 1 로 보낸다(timelineEpicTree.test 와 같다). */
function toggleGroup(title: string) {
  fireEvent.click(rowOf(title)!.querySelector<HTMLElement>('.wx-toggle-icon, [class*="toggle"]')!, { detail: 1 })
}

/** 머리글을 눌러 원하는 방향이 될 때까지(최대 두 번) 정렬한다. */
async function sortBy(name: string, order: 'ascending' | 'descending') {
  for (let i = 0; i < 2 && header(name).getAttribute('aria-sort') !== order; i++) fireEvent.click(header(name))
  await waitFor(() => expect(header(name)).toHaveAttribute('aria-sort', order))
}

async function open() {
  renderScreen(atRoute('/projects/:key/timeline', <InProjectTabs><TimelinePage /></InProjectTabs>), {
    path: `/projects/${KEY}/timeline?period=all`,
    handlers: [...timelineApi({ issues: ISSUES }).handlers, ...shellHandlers],
  })
  await screen.findByTestId('timeline-gantt')
  await waitFor(() => expect(grid()).toHaveTextContent('가 에픽'))
}

describe('타임라인 목록 정렬', () => {
  test('정렬하지 않으면 펼쳐도 원래 순서 그대로다', async () => {
    await open()
    const before = epics()
    toggleGroup('가 에픽')
    await waitFor(() => expect(grid()).toHaveTextContent('가 하위'))
    expect(header('이슈')).toHaveAttribute('aria-sort', 'none')
    expect(kids()).toEqual([expect.stringContaining('가 하위'), expect.stringContaining('다 하위'), expect.stringContaining('바 미정')])
    expect(epics()).toEqual(before)
  })

  test('이슈 열로 내림차순 정렬한 뒤 에픽을 펼치거나 접어도 정렬이 유지되고 하위도 같은 기준이다', async () => {
    await open()
    await sortBy('이슈', 'descending')
    const order = epics()
    expect(order.findIndex((t) => t.startsWith('나 에픽'))).toBeLessThan(order.findIndex((t) => t.startsWith('가 에픽')))

    toggleGroup('가 에픽')
    await waitFor(() => expect(grid()).toHaveTextContent('다 하위'))
    expect(header('이슈')).toHaveAttribute('aria-sort', 'descending')
    expect(epics()).toEqual(order)
    // 키가 앞에 붙은 텍스트 기준 내림차순 — 43 바 미정 → 42 다 하위 → 41 가 하위
    expect(kids()).toEqual([expect.stringContaining('바 미정'), expect.stringContaining('다 하위'), expect.stringContaining('가 하위')])

    toggleGroup('가 에픽')
    await waitFor(() => expect(grid()).not.toHaveTextContent('다 하위'))
    expect(header('이슈')).toHaveAttribute('aria-sort', 'descending')
    expect(epics()).toEqual(order)
  })

  // 리뷰 후속 — 미정 하위는 SVAR 에 placeholder 날짜(에픽 시작일 7/1)로 들어가 오름차순이면 맨 앞으로 섞였다.
  test('시작일로 정렬하면 날짜 있는 하위는 방향대로, 미정 하위는 오름·내림 모두 맨 뒤다', async () => {
    await open()
    toggleGroup('가 에픽')
    await waitFor(() => expect(grid()).toHaveTextContent('바 미정'))
    await sortBy('시작일', 'ascending')
    expect(kids()).toEqual([expect.stringContaining('가 하위'), expect.stringContaining('다 하위'), expect.stringContaining('바 미정')])
    await sortBy('시작일', 'descending')
    expect(kids()).toEqual([expect.stringContaining('다 하위'), expect.stringContaining('가 하위'), expect.stringContaining('바 미정')])
  })
})
