// 홈 알림 카드 제목 줄의 title 툴팁(WP-2468) — 말줄임으로 잘린 제목을 호버로 전부 읽게 한다.
import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import type { NotifGroup } from '@/lib/notifGrouping'
import { renderScreen } from '@/test/renderScreen'

import { NotificationGroupRow } from './NotificationGroupRow'

const long =
  '알림 설정에서 브라우저 푸시를 끈 뒤에도 데스크톱 인박스 상단 배너가 계속 노출되어 사용자가 권한 요청을 반복하게 되는 현상'

function group(over: Partial<NotifGroup> = {}): NotifGroup {
  return {
    key: 'issue:WP-7',
    section: 'updates',
    repType: 'COMMENTED',
    title: `WP-7 · ${long}`,
    label: long,
    target: '/issues/7',
    issueTarget: null,
    deltaSummary: '코멘트 2건',
    actorName: '김개발',
    hasAgent: false,
    latestAt: new Date().toISOString(),
    read: false,
    unreadIds: [1],
    count: 2,
    ...over,
  }
}

test('홈 알림 카드 제목 줄에 전체 제목 title, 링크 이름은 그대로', () => {
  renderScreen(
    <ul>
      <NotificationGroupRow group={group()} onAck={() => {}} />
    </ul>,
    { path: '/' },
  )
  expect(screen.getByText(`WP-7 · ${long}`)).toHaveAttribute('title', `WP-7 · ${long}`)
  expect(screen.getByRole('link', { name: `읽지 않음, 알림 열기: ${long}` })).toBeInTheDocument()
})
