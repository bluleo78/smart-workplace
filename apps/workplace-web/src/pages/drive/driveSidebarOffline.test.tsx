// 드라이브 사이드바의 공간 목록 — 연결이 끊긴 채 열면 빈 목록이 아니라 끊김을 알린다(WP-3565). 화면 컴포넌트 테스트(renderScreen).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { gate } from '@/test/loadErrorRetry'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { DriveSpace } from '@/types/drive'

const space: DriveSpace = { id: 1, name: '디자인팀', type: 'TEAM', ownerId: 1, role: 'VIEWER', archived: false, createdAt: '2024-01-01T00:00:00Z' }

describe('드라이브 사이드바 — 연결이 끊긴 채 열기(WP-3565)', () => {
  const { goOffline, goOnline } = controlOnline()

  test('끊긴 채 열면 공간 목록 자리에 끊김을 알리고, 다시 연결돼 받는 동안에도 남았다가 공간을 보인다', async () => {
    goOffline()
    const hold = gate()
    let listCalls = 0
    renderScreen(<DriveSidebar />, {
      path: '/drive',
      handlers: [
        http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 })),
        http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
        http.get('/api/v1/drive/spaces', async () => {
          listCalls += 1
          await hold.promise
          return HttpResponse.json([space])
        }),
      ],
    })

    const notice = await screen.findByTestId('drive-spaces-error')
    expect(notice).toHaveTextContent(LIST_PAUSED_LABEL)
    // 첫 화면·모바일 목록에는 끊김을 읽는 다른 status 가 없어 이 안내가 alert 로 읽는다.
    expect(notice).toHaveAttribute('role', 'alert')
    expect(within(notice).getByRole('button', { name: /다시 시도/ })).toHaveAttribute('aria-disabled', 'true')

    goOnline()
    await waitFor(() => expect(listCalls).toBe(1))
    expect(screen.getByTestId('drive-spaces-error')).toHaveTextContent(LIST_PAUSED_LABEL)

    await act(async () => { hold.release() })
    expect(await screen.findByTestId('drive-space-list')).toHaveTextContent('디자인팀')
    expect(screen.queryByTestId('drive-spaces-error')).toBeNull()
  })
})
