// 타임라인 목록의 접근 이름·키보드 조작(WP-3152) — 페이지 테스트. 실제 SVAR 그리드 DOM 에 붙인 이름·역할과
// 방향키·Enter·Space 결과를 본다. 스크롤·포커스 표시처럼 레이아웃이 필요한 것은 E2E 가 맡는다.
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
const ISSUES = [
  createIssue({ number: 40, title: '가 에픽', type: EPIC, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 1 }),
  createIssue({ number: 41, title: '가 하위', parent: { number: 40, title: '가 에픽', type: EPIC }, startDate: '2026-07-02', dueDate: '2026-07-06' }),
  createIssue({ number: 60, title: '나 에픽', type: EPIC, startDate: '2026-07-01', dueDate: '2026-07-20' }),
]

const GRID = '.timeline-gantt-root .wx-grid'
const rowOf = (text: string) => [...document.querySelectorAll<HTMLElement>(`${GRID} .wx-row`)].find((r) => r.textContent?.includes(text))!
const firstCellOf = (text: string) => rowOf(text).querySelector<HTMLElement>('[role="gridcell"]')!
const toggleOf = (text: string) => rowOf(text).querySelector<HTMLElement>('.wx-toggle-icon')!

async function open() {
  const view = renderScreen(atRoute('/projects/:key/timeline', <InProjectTabs><TimelinePage /></InProjectTabs>), {
    path: `/projects/${KEY}/timeline?period=all`,
    handlers: [...timelineApi({ issues: ISSUES }).handlers, ...shellHandlers],
  })
  await screen.findByTestId('timeline-gantt')
  await waitFor(() => expect(document.querySelector(GRID)).toHaveTextContent('가 에픽'))
  return view
}

describe('타임라인 목록 접근 이름·키보드', () => {
  test('목록에 접근 이름이 있다', async () => {
    await open()
    await waitFor(() =>
      expect(document.querySelector(`${GRID} .wx-table-box`)).toHaveAccessibleName('타임라인 이슈 목록'),
    )
  })

  test('접기 단추는 행 제목과 접힘 상태에 따른 펼치기·접기 이름을 갖는다', async () => {
    await open()
    await waitFor(() => expect(toggleOf('가 에픽')).toHaveAccessibleName('가 에픽 (0/1) 펼치기'))
    expect(toggleOf('가 에픽')).toHaveAttribute('role', 'button')
    expect(toggleOf('가 에픽')).toHaveAttribute('tabindex', '-1')

    fireEvent.click(toggleOf('가 에픽'), { detail: 1 })
    await waitFor(() => expect(toggleOf('가 에픽')).toHaveAccessibleName('가 에픽 (0/1) 접기'))
    fireEvent.click(toggleOf('가 에픽'), { detail: 1 })
    await waitFor(() => expect(toggleOf('가 에픽')).toHaveAccessibleName('가 에픽 (0/1) 펼치기'))
  })

  test('접기 단추에 포커스를 두고 Space 를 눌러도 포커스가 목록 안에 남는다', async () => {
    await open()
    await waitFor(() => expect(toggleOf('가 에픽')).toHaveAttribute('tabindex', '-1'))
    toggleOf('가 에픽').focus()
    fireEvent.keyDown(toggleOf('가 에픽'), { key: ' ' })
    await waitFor(() => expect(toggleOf('가 에픽')).toHaveAccessibleName('가 에픽 (0/1) 접기'))
    expect(document.querySelector(GRID)!.contains(document.activeElement)).toBe(true)
  })

  test('↓ 는 다음 행 셀로 포커스를 옮기고 Enter 는 그 이슈 상세를 연다', async () => {
    const { location } = await open()
    firstCellOf('가 에픽').focus()
    fireEvent.keyDown(firstCellOf('가 에픽'), { key: 'ArrowDown' })
    await waitFor(() => expect(document.activeElement).toBe(firstCellOf('나 에픽')))
    expect(location()).toMatch(new RegExp(`^/projects/${KEY}/timeline`))

    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    await waitFor(() => expect(location()).toMatch(new RegExp(`^/projects/${KEY}/issues/60`)))
  })
})
