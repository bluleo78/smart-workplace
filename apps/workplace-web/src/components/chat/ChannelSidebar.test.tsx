// 대화 사이드바(ChannelSidebar) — 긴 채널 이름 title(WP-2743).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { createChannel } from '../../../e2e/factories/messaging.factory'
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
