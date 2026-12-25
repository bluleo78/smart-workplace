// 드라이브 사이드바의 공간 목록과 첫 화면(/drive) — 연결이 끊긴 채 열면 빈 목록·빈 본문이 아니라 끊김을 알린다(WP-3565). 화면 컴포넌트 테스트(renderScreen).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Link, Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { DriveSidebar } from '@/components/drive/DriveSidebar'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { gate, showElementsWithin } from '@/test/loadErrorRetry'
import { controlOnline, pausedStatuses } from '@/test/offline'
import { expectPausedNotice, offlineWidgets } from '@/test/offlineWidgets'
import { renderScreen } from '@/test/renderScreen'
import type { DriveSpace } from '@/types/drive'
import type { M365LibrariesResponse } from '@/types/m365Drive'

import { DriveIndexRedirect } from './DriveIndexRedirect'

const space: DriveSpace = { id: 1, name: '디자인팀', type: 'TEAM', ownerId: 1, role: 'VIEWER', archived: false, createdAt: '2024-01-01T00:00:00Z' }
const libraries: M365LibrariesResponse = {
  configured: true,
  connected: true,
  accounts: [
    {
      accountId: 7,
      email: 'a@corp.com',
      status: 'OK',
      oneDrive: null,
      teams: [{ id: 't1', name: '영업팀', libraries: [{ driveId: 'b!t1', name: '문서', webUrl: 'https://sp/b!t1' }] }],
      sites: [],
    },
  ],
}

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

describe('드라이브 사이드바 Microsoft 365 묶음 — 연결이 끊긴 채 열기(WP-3604)', () => {
  const { goOnline, openOffline } = offlineWidgets()

  /** 끊긴 채 사이드바를 연다 — 라이브러리 응답은 release 할 때까지 붙잡는다. */
  const openM365Offline = () =>
    openOffline(<DriveSidebar />, '/drive/m365/libraries', libraries, [
      http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 })),
      http.get('/api/v1/drive/shared-with-me', () => HttpResponse.json([])),
      http.get('/api/v1/drive/spaces', () => HttpResponse.json([space])),
    ], '/drive')

  test('끊긴 채 열면 Microsoft 365 묶음이 끊김을 알리고, 다시 연결돼 받는 동안에도 남았다가 라이브러리를 보인다', async () => {
    const view = openM365Offline()
    await expectPausedNotice('drive-m365-group-error')
    expect(screen.queryByTestId('drive-m365-loading')).toBeNull()

    goOnline()
    await waitFor(() => expect(view.calls()).toBe(1))
    expect(screen.getByTestId('drive-m365-group-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.queryByTestId('drive-m365-loading')).toBeNull()

    await view.release()
    expect(await screen.findByTestId('drive-m365-library-b!t1')).toHaveTextContent('영업팀')
    expect(screen.queryByTestId('drive-m365-group-error')).toBeNull()
  })

  test('다시 연결될 때 「다시 시도」에 있던 초점이 받는 동안 남고, 받은 뒤 첫 라이브러리 줄로 간다', async () => {
    showElementsWithin('[data-testid="drive-m365"]')
    const view = openM365Offline()
    await expectPausedNotice('drive-m365-group-error')
    const retry = screen.getByTestId('drive-m365-group-error-retry')
    act(() => retry.focus())

    goOnline()
    await waitFor(() => expect(view.calls()).toBe(1))
    expect(retry).toHaveFocus()

    await view.release()
    await waitFor(() => expect(screen.getByTestId('drive-m365-library-b!t1')).toHaveFocus())
  })
})

describe('드라이브 첫 화면 — 연결이 끊긴 채 열기(WP-3565)', () => {
  const { goOffline, goOnline } = controlOnline()

  test.each([
    { name: '받은 공간 목록이 없으면', cached: false },
    { name: '캐시된 공간 목록이 있어도', cached: true },
  ])('$name 빈 본문 대신 끊김을 알리고, 다시 연결되면 공간으로 옮긴다', async ({ cached }) => {
    goOffline()
    // 캐시가 있는 경우를 위해 화면을 그리기 전에 넣는다 — 첫 화면은 다른 주소에서 옮겨 온다.
    const { queryClient, location, user } = renderScreen(
      <Routes>
        <Route path="/start" element={<Link to="/drive">드라이브</Link>} />
        <Route path="/drive" element={<DriveIndexRedirect />} />
        <Route path="*" element={null} />
      </Routes>,
      { path: '/start', handlers: [http.get('/api/v1/drive/spaces', () => HttpResponse.json([space]))] },
    )
    if (cached) queryClient.setQueryData(driveKeys.spaces(), [space])
    await user.click(screen.getByRole('link', { name: '드라이브' }))

    expect(await screen.findByTestId('drive-index-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
    expect(location()).toBe('/drive')

    goOnline()
    await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
  })
})
