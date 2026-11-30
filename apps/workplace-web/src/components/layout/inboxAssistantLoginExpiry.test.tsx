// 개인 비서 로그인 만료 알림(WP-2175) 행 — 화면 컴포넌트 테스트.
// 서버가 만든 완성 문장(message)을 행위자 이름 접두 없이 그대로 보여야 한다(InboxList 의 개인 비서 로그인 만료 갈래).
// 하네스·notif() 기본값·MSW 핸들러는 test/kits/notifications/inboxTestKit.tsx 를 쓴다.
import { screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'

/** 서버가 보내는 모양 그대로 — 행위자 없음(actorId null), 이슈·일정 id 없음, 문장은 message(만료일 포함). */
function loginExpiry(over: Record<string, unknown> = {}) {
  return notif({
    type: 'PERSONAL_ASSISTANT_LOGIN_EXPIRING',
    actorId: null,
    actorName: null,
    actorKind: null,
    issueId: 0,
    projectKey: '',
    issueNumber: 0,
    issueTitle: '',
    commentId: null,
    read: false,
    message:
      '개인 비서 Gen:iA 로그인이 2026-12-07 만료됩니다 — 지금 다시 로그인하면 끊기지 않습니다',
    ...over,
  })
}

describe('개인 비서 로그인 만료 알림 행 (WP-2175)', () => {
  test('만료_7일_전_알림은_서버_문장을_행위자_접두_없이_보여준다', async () => {
    renderInbox({ inbox: [loginExpiry()] })
    const row = await screen.findByTestId('inbox-item')
    expect(
      within(row).getByText(/개인 비서 Gen:iA 로그인이 2026-12-07 만료됩니다/),
    ).toBeInTheDocument()
    // 행위자 이름이 「~님이」 접두로 붙지 않는다(서버가 actorId null 로 보낸다).
    expect(row).not.toHaveTextContent('님이')
    expect(row).toHaveAccessibleName(/^읽지 않음, 개인 비서 Gen:iA 로그인이/)
  })

  test('message가_없으면_종류_라벨로_보여준다', async () => {
    renderInbox({ inbox: [loginExpiry({ message: null })] })
    const row = await screen.findByTestId('inbox-item')
    expect(
      within(row).getByText('개인 비서 로그인 만료 예정'),
    ).toBeInTheDocument()
  })
})
