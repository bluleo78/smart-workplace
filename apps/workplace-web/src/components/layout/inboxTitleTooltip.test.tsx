// 인박스 행의 말줄임(truncate) 보조 줄이 전체 문구를 title 로 갖는지 검증(WP-2468).
// 좁은 폭에서 잘린 제목을 호버로 읽게 하는 것이 목적이며, 행 버튼의 접근 이름은 바뀌지 않아야 한다.
import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'

import { notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'

const long =
  '알림 설정에서 브라우저 푸시를 끈 뒤에도 데스크톱 인박스 상단 배너가 계속 노출되어 사용자가 권한 요청을 반복하게 되는 현상'


/** 행 글자와 말줄임 보조 줄의 title 어디에도 「null」 글자가 없다 — null 필드를 빈 글자로 바꿨는지 본다(WP-2468). */
async function expectNoNullInMetaLine() {
  const row = await screen.findByTestId('inbox-item')
  expect(row).not.toHaveTextContent('null')
  const line = row.querySelector('[title]')
  expect(line).not.toBeNull()
  expect(line?.getAttribute('title')).not.toContain('null')
}

test('일반 알림의 이슈 줄에 전체 제목 title', async () => {
  renderInbox({ inbox: [notif({ issueTitle: long, read: false })] })
  const row = await screen.findByTestId('inbox-item')
  const line = within(row).getByText(`WP-3 ${long}`)
  expect(line).toHaveAttribute('title', `WP-3 ${long}`)
  // title 추가가 행 버튼의 접근 이름을 바꾸지 않아야 한다.
  expect(row).toHaveAccessibleName(/^읽지 않음, /)
})

test('워크플로우 차례 알림의 이슈 줄에도 title', async () => {
  renderInbox({
    inbox: [notif({ type: 'WORKFLOW_TURN', actorId: null, actorName: null, actorKind: null, issueTitle: long })],
  })
  const row = await screen.findByTestId('inbox-item')
  const line = within(row).getByText(`WP-3 ${long}`)
  expect(line).toHaveAttribute('title', `WP-3 ${long}`)
})

test('회신 대기 지연 알림의 할 일 제목 줄에 title', async () => {
  renderInbox({ inbox: [notif({ type: 'MAIL_TODO_DELAYED', actorId: null, actorName: null, actorKind: null, message: long })] })
  const row = await screen.findByTestId('inbox-item')
  expect(within(row).getByText(long)).toHaveAttribute('title', long)
})

test('노트 공유 메시지 줄에 title', async () => {
  renderInbox({ inbox: [notif({ type: 'WIKI_SHARED', message: long })] })
  await screen.findByTestId('inbox-item')
  expect(screen.getByTestId('inbox-wiki-message')).toHaveAttribute('title', long)
})

test('일정 알림은 제목이 null 이어도 "null" 이 보이지 않는다', async () => {
  renderInbox({
    inbox: [
      notif({
        type: 'REMINDER',
        actorId: null,
        actorName: null,
        actorKind: null,
        eventId: 5,
        eventTitle: null,
        eventStartsAt: '2026-12-06T09:00:00Z',
      }),
    ],
  })
  await expectNoNullInMetaLine()
})

test('일정 초대 알림의 일정 줄에 전체 문구 title', async () => {
  renderInbox({
    inbox: [notif({ type: 'CALENDAR_INVITED', eventId: 5, eventTitle: long, eventStartsAt: '2026-12-06T09:00:00Z' })],
  })
  const row = await screen.findByTestId('inbox-item')
  // title·글자 둘 다 비거나 함께 틀려도 통과하지 않게 정확한 문자열로 단언한다(TZ=Asia/Seoul — 09:00Z → 18:00, WP-2468 리뷰 후속).
  const expected = `${long} · 2026-12-06 18:00`
  const line = within(row).getByText(expected)
  expect(line).toHaveAttribute('title', expected)
})

// 이슈가 없는 알림(서버의 LEFT JOIN 이 키·번호·제목을 null 로 보냄)에서도 이슈 줄·툴팁에 「null」 글자가 나오지 않는다(WP-2468).
test('이슈 필드가 null 인 알림의 이슈 줄에 "null" 이 보이지 않는다', async () => {
  const bare = notif({ issueTitle: 'x' })
  renderInbox({
    inbox: [{ ...bare, projectKey: null, issueNumber: null, issueTitle: null } as unknown as typeof bare],
  })
  await expectNoNullInMetaLine()
})

// 노트 공유 알림 조사(WP-2487) — 「」 안 제목의 받침에 맞춰 「을/를」(한글로 끝나지 않으면 「을(를)」), 제목이 없으면 「노트」를 쓴다.
test('노트 공유 알림은 제목 받침에 맞춰 「를」을 쓴다, 제목이 없으면 「노트」를 (WP-2487)', async () => {
  renderInbox({
    inbox: [
      notif({ id: 1, type: 'WIKI_SHARED', wikiPageTitle: '회의록 메모', message: null }),
      notif({ id: 2, type: 'WIKI_SHARED', wikiPageTitle: null, message: null }),
      notif({ id: 3, type: 'WIKI_SHARED', wikiPageTitle: 'Q3 Plan', message: null }),
    ],
  })
  const rows = await screen.findAllByTestId('inbox-item')
  expect(rows.find((r) => r.textContent?.includes('회의록'))).toHaveTextContent('노트 「회의록 메모」를 공유했습니다')
  expect(rows.find((r) => r.textContent?.includes('「노트」'))).toHaveTextContent('노트 「노트」를 공유했습니다')
  expect(rows.find((r) => r.textContent?.includes('Q3 Plan'))).toHaveTextContent('노트 「Q3 Plan」을(를) 공유했습니다')
})
