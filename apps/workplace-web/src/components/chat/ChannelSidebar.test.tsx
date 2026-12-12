// 대화 사이드바(ChannelSidebar) — 긴 채널 이름 title(WP-2743)·긴 DM 이름 title(WP-2748).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'

import { createChannel, createDm, createDmParticipant } from '../../../e2e/factories/messaging.factory'
import { ChannelSidebar } from './ChannelSidebar'

describe('긴 채널 이름 툴팁', () => {
  // WP-2743: 채널 이름이 말줄임(truncate)으로 잘려도 호버 title 로 전체 이름을 읽게 한다 — 채널 헤더 제목·드라이브 목록과 같은 방식.
  test('공개·비공개 채널 행의 이름에 전체 이름 title 이 붙는다', async () => {
    const longPublic = '긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름'
    const longPrivate = '비공개긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름'
    renderScreen(<ChannelSidebar />, {
      path: '/chat',
      handlers: [
        http.get('/api/v1/messaging/channels', () =>
          HttpResponse.json([
            createChannel({ id: 1, name: longPublic, visibility: 'PUBLIC' }),
            createChannel({ id: 2, name: longPrivate, visibility: 'PRIVATE' }),
          ]),
        ),
        http.get('/api/v1/messaging/dms', () => HttpResponse.json([])),
        http.get('/api/v1/messaging/threads/inbox/unread-count', () => HttpResponse.json({ count: 0 })),
      ],
    })

    const publicRow = await screen.findByTestId('channel-link-1')
    const publicName = publicRow.querySelector('span.truncate') as HTMLElement
    expect(publicName.textContent).toContain('긴채널이름')
    expect(publicName).toHaveAttribute('title', publicName.textContent)
    const privateName = screen.getByTestId('channel-link-2').querySelector('span.truncate') as HTMLElement
    expect(privateName).toHaveAttribute('title', longPrivate)
  })
})

describe('긴 DM 이름 툴팁', () => {
  // WP-2748: DM 행 이름도 말줄임(truncate)으로 잘리므로 채널 행(WP-2743)과 같게 호버 title 로 전체 이름을 읽게 한다.
  const longName = '긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름긴상대이름'
  const sidebarHandlers = (dms: ReturnType<typeof createDm>[]) => [
    http.get('/api/v1/messaging/channels', () => HttpResponse.json([])),
    http.get('/api/v1/messaging/dms', () => HttpResponse.json(dms)),
    http.get('/api/v1/messaging/threads/inbox/unread-count', () => HttpResponse.json({ count: 0 })),
  ]

  test('DM 행의 긴 상대 이름에 전체 이름 title 이 붙는다', async () => {
    renderScreen(<ChannelSidebar />, {
      path: '/chat',
      handlers: sidebarHandlers([
        createDm({
          id: 11,
          participants: [createDmParticipant({ userId: 1, name: 'Tester' }), createDmParticipant({ userId: 2, name: longName })],
        }),
        createDm({
          id: 12,
          participants: [
            createDmParticipant({ userId: 1, name: 'Tester' }),
            createDmParticipant({ userId: 3, name: longName + 'A' }),
            createDmParticipant({ userId: 4, name: longName + 'B' }),
          ],
        }),
      ]),
    })

    const oneToOneName = (await screen.findByTestId('dm-link-11')).querySelector('span.truncate') as HTMLElement
    expect(oneToOneName.textContent).toBe(longName)
    expect(oneToOneName).toHaveAttribute('title', oneToOneName.textContent)
    // 그룹 DM 은 상대 이름을 쉼표로 이은 글이 칸 글이다 — title 이 같은 글이어야 한다.
    const groupName = screen.getByTestId('dm-link-12').querySelector('span.truncate') as HTMLElement
    expect(groupName.textContent).toContain(longName + 'A')
    expect(groupName.textContent).toContain(longName + 'B')
    expect(groupName).toHaveAttribute('title', groupName.textContent)
  })

  test('self-DM 행의 이름에 「이름 (나)」 title 이 붙는다', async () => {
    renderScreen(<ChannelSidebar />, { path: '/chat', handlers: sidebarHandlers([]) })
    const nameSpan = (await screen.findByTestId('dm-self-link')).querySelector('span.truncate') as HTMLElement
    expect(nameSpan.textContent).toBe('Tester (나)')
    expect(nameSpan).toHaveAttribute('title', 'Tester (나)')
  })

  test('이름이 없는 사용자의 self-DM 행에는 「나」 title 이 붙는다', async () => {
    renderScreen(<ChannelSidebar />, {
      path: '/chat',
      handlers: sidebarHandlers([]),
      auth: { user: { ...testAuthValue.user!, name: '' } },
    })
    const nameSpan = (await screen.findByTestId('dm-self-link')).querySelector('span.truncate') as HTMLElement
    expect(nameSpan.textContent).toBe('나')
    expect(nameSpan).toHaveAttribute('title', '나')
  })
})
