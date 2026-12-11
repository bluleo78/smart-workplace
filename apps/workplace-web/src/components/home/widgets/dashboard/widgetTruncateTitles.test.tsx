// 홈 대시보드 위젯 행의 말줄임(truncate) 제목에 전체 제목 title 툴팁이 있다(WP-2727).
// 행 제목 span 은 한 줄로 잘리므로(`truncate`) 긴 제목은 끝이 …로 사라진다 — title 로 호버하면 전체를 읽게 한다(WP-2468 과 같은 방식).
// jsdom 은 잘림 자체를 재지 못하니, 제목 span 의 title 속성이 전체 제목인지로 판정한다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import type { PriorityItem } from '@/api/priorityItems'
import { renderScreen } from '@/test/renderScreen'
import type { CalendarEvent } from '@/types/calendar'
import type { ConversationSummaryItem, MailSummaryItem } from '@/types/dashboard'
import type { IssueSearchResponse } from '@/types/issue'

import { createIssue, createIssueSearchResponse } from '../../../../../e2e/factories/issue.factory'
import CalendarTodayBody from './CalendarTodayBody'
import ConversationsBody from './ConversationsBody'
import MyTasksBody from './MyTasksBody'
import PriorityQuadrantBody from './PriorityQuadrantBody'
import UnreadMailBody from './UnreadMailBody'

/** 공백 없는 긴 한글 제목 — 어떤 폭에서도 한 줄에 다 들어가지 않아 잘린다. */
const long = '가나다라마바사'.repeat(16)

/** 로컬 오늘의 h 시 — 오늘 일정으로 잡히는 시각. */
function todayAt(h: number): string {
  const n = new Date()
  return new Date(n.getFullYear(), n.getMonth(), n.getDate(), h, 0).toISOString()
}

function event(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 1,
    title: '주간 회의',
    allDay: false,
    startsAt: todayAt(10),
    endsAt: todayAt(11),
    ...over,
  } as CalendarEvent
}

test('내 작업 행의 제목 span 에 전체 제목 title 이 있다', async () => {
  renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => HttpResponse.json({})),
      http.get('/api/v1/me/issues', () =>
        HttpResponse.json(createIssueSearchResponse([createIssue({ id: 1, number: 1, title: long, status: 'IN_PROGRESS' })]) as IssueSearchResponse),
      ),
      http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse([]))),
    ],
  })
  expect(await screen.findByText(long)).toHaveAttribute('title', long)
})

test('오늘 일정 행의 제목 span 에 title 이 있다', () => {
  renderScreen(<CalendarTodayBody previewData={[event({ title: long })]} />, { path: '/' })
  expect(screen.getByText(long)).toHaveAttribute('title', long)
})

test('우선순위 행의 제목 span 에 title 이 있다', () => {
  const item: PriorityItem = {
    sourceType: 'ISSUE_DUE',
    sourceId: '1',
    title: long,
    deepLink: '/projects/WP/issues/1',
    importanceScore: 80,
    urgencyScore: 80,
    reason: '마감이 가깝습니다',
  }
  renderScreen(<PriorityQuadrantBody previewData={[item]} />, { path: '/' })
  expect(screen.getByText(long)).toHaveAttribute('title', long)
})

/** 읽지 않은 메일 한 건 — widgetRowDescriptions.test.tsx 의 픽스처와 같은 모양. */
function mail(over: Partial<MailSummaryItem> = {}): MailSummaryItem {
  return {
    id: 1,
    accountId: 10,
    subject: '3분기 예산안',
    fromAddress: 'kim@example.com',
    fromName: '김개발',
    snippet: '초안을 보내드립니다',
    receivedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    seen: false,
    hasAttachment: false,
    aiCategory: null,
    aiNeedsReply: true,
    ...over,
  } as MailSummaryItem
}

/** 대화 한 건 — widgetRowDescriptions.test.tsx 의 픽스처와 같은 모양. */
function conv(over: Partial<ConversationSummaryItem> = {}): ConversationSummaryItem {
  return {
    kind: 'CHANNEL',
    conversationId: 5,
    label: '기획팀',
    lastAuthorName: '박기획',
    lastMessagePreview: '회의 자료 확인 부탁',
    lastMessageAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    unreadCount: 1,
    mentioned: true,
    needsReply: false,
    newThreadReplyCount: 0,
    aiReason: null,
    ...over,
  }
}

test('메일 행의 제목 span 에 title 이 있다', () => {
  renderScreen(<UnreadMailBody previewData={[mail({ subject: long })]} />, { path: '/' })
  expect(screen.getByText(long)).toHaveAttribute('title', long)
})

test('기밀 메일의 title 은 머리말을 뗀 표시값이다', () => {
  renderScreen(<UnreadMailBody previewData={[mail({ subject: '[기밀] 단가 협상안', confidential: true })]} />, { path: '/' })
  expect(screen.getByText('단가 협상안')).toHaveAttribute('title', '단가 협상안')
})

test('대화 행의 이름 span 에 title 이 있고 # 채널은 # 을 뗀다', () => {
  const { unmount } = renderScreen(<ConversationsBody previewData={[conv({ label: '#공지' })]} />, { path: '/' })
  expect(screen.getByText('공지')).toHaveAttribute('title', '공지')
  unmount()
  // DM 은 이름을 그대로 보이므로 # 로 시작해도 떼지 않는다.
  renderScreen(<ConversationsBody previewData={[conv({ kind: 'DM', conversationId: 6, label: '#별명' })]} />, { path: '/' })
  expect(screen.getByText('#별명')).toHaveAttribute('title', '#별명')
})
