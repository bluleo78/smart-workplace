// 홈 위젯의 말줄임 제목 호버 툴팁 — 잘린 글자를 title 로 전부 읽을 수 있어야 한다(WP-2752).
import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { IssueSearchResponse } from '@/types/issue'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import CalendarWidget from './CalendarWidget'
import IssueListWidget from './IssueListWidget'

const LONG_TITLE = '아주 긴 이슈 제목이라서 위젯 폭에서는 말줄임으로 잘려 뒷부분을 읽을 수 없는 경우'

test('이슈 목록 위젯 — 행 라벨에 「키 제목」 전체가 title 로 달린다', () => {
  const data = {
    items: [{ id: 7, projectKey: 'WP', number: 7, title: LONG_TITLE, status: 'TODO', statusName: '할 일' }],
    nextCursor: null,
    hasMore: false,
  } as unknown as IssueSearchResponse
  renderScreen(<IssueListWidget previewData={data} />)
  expect(screen.getByTitle(`WP-7 ${LONG_TITLE}`)).toHaveTextContent('WP-7')
})

const LONG_EVENT = '아주 긴 일정 제목이라서 위젯 폭에서는 말줄임으로 잘려 뒷부분을 읽을 수 없는 경우'

test('캘린더 위젯 — 일정 제목 전체가 title 로 달린다', () => {
  renderScreen(<CalendarWidget previewData={[calendarEvent({ title: LONG_EVENT })]} />)
  expect(screen.getByTitle(LONG_EVENT)).toHaveTextContent(LONG_EVENT)
})
