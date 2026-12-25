// 모바일 드라이브 목록 — 실패 뒤 「다시 시도」로 목록을 받으면 초점이 본문 위쪽 경로가 아니라 목록으로 간다(WP-3565).
// 모바일은 경로가 머리 줄이 아니라 본문 첫 줄에 있어 안내와 같은 자리에 놓인다(데스크톱에서는 드러나지 않는다).
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, onTestFinished, test, vi } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { clickRetryAndExpectErrorKept, gate, showElementsWithin } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { m365Libraries, sharePointFolder, sharePointItem } from '../../../e2e/factories/m365Drive.factory'
import { DriveM365LibraryView } from './DriveM365LibraryView'

mockViewport()

test('Microsoft 365 하위 폴더', async () => {
  showElementsWithin('body')
  // jsdom 은 폭이 0 이라 경로가 「…」 로 접힌다 — 경로 단추가 그려지게 폭을 준다.
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  onTestFinished(() => width.mockRestore())
  const hold = gate()
  let calls = 0
  const { user } = renderScreen(
    <DriveUploadProvider>
      <Routes>
        <Route path="/drive/m365/drives/:driveId/items/:itemId" element={<DriveM365LibraryView />} />
      </Routes>
    </DriveUploadProvider>,
    {
      path: '/drive/m365/drives/b!t1/items/F1?account=7',
      handlers: [
        http.get('/api/v1/drive/m365/libraries', () => HttpResponse.json(m365Libraries())),
        http.get('/api/v1/drive/m365/drives/:driveId/children', async () => {
          if (++calls === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
          await hold.promise
          return HttpResponse.json(
            sharePointFolder({ folder: sharePointItem({ id: 'F1', name: '계약', folder: true }), path: [{ id: 'F1', name: '계약' }], items: [sharePointItem()] }),
          )
        }),
      ],
    },
  )
  await clickRetryAndExpectErrorKept(user, 'drive-m365-error', () => calls)
  act(() => hold.release())
  const list = await screen.findByTestId('drive-m365-list')
  // 목록 위에 초점을 받을 수 있는 경로가 있어야 이 확인이 뜻이 있다.
  expect(screen.getByTestId('drive-m365-breadcrumb').querySelector('a, button')).not.toBeNull()
  await waitFor(() => expect(list.contains(document.activeElement)).toBe(true))
})
