// 근거 주소(/wiki/recordings/:recordingId?t=, WP-3234) — 녹음 위치를 물어 그 노트로 옮기고 그 자리를 여는지, 못 열 때의 안내를 본다.
// <audio> 재생은 jsdom 이 못 하므로 play/pause 를 막고 currentTime 대입으로 판정한다(실제 소리는 e2e wiki-recording.spec.ts).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { attachSilentCollab, editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { renderScreen } from '@/test/renderScreen'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleRoutes } from './testkit-b3'
import { WikiRecordingOpenPage } from './WikiRecordingOpenPage'

const LOCATE_URL = '/api/v1/wiki/recordings/:id'

/** 근거 주소를 열고, 옮겨 간 노트 화면까지 같은 라우터에서 그린다. */
function openAddress(path: string, handlers: RequestHandler[]) {
  return renderScreen(
    <Routes>
      <Route path="/wiki/recordings/:recordingId" element={<WikiRecordingOpenPage />} />
      <Route path="*" element={<WikiModuleRoutes />} />
    </Routes>,
    { path, handlers },
  )
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('WikiRecordingOpenPage', () => {
  test('근거 주소를 바로 열면 그 노트에서 그 자리를 연다', async () => {
    const played: number[] = []
    attachSilentCollab()
    openAddress('/wiki/recordings/7?t=83', [
      http.get(LOCATE_URL, () => HttpResponse.json({ pageId: 2, spaceId: 1 })),
      http.post('/api/v1/wiki/recordings/:id/playback-url', ({ params }) => {
        played.push(Number(params.id))
        return HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/tok', expiresAt: '2026-12-23T00:00:00Z' })
      }),
      http.post('/api/v1/wiki/pages/:id/open', () => new HttpResponse(null, { status: 204 })),
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, type: 'TEAM', name: '팀 위키', role: 'OWNER' })])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([wikiPageSummary({ id: 2, title: '회의' })])),
      http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
      http.get('/api/v1/wiki/pages/:id', () => HttpResponse.json(wikiPageDetail({ id: 2, spaceId: 1, title: '회의', body: '' }))),
      http.get('/api/v1/wiki/pages/:id/summary', () =>
        HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null }),
      ),
      http.get('/api/v1/wiki/pages/2/recordings', () =>
        HttpResponse.json({
          usable: true,
          items: [
            {
              id: 7,
              startedAt: '2026-12-01T01:00:00Z',
              startedAtConfirmed: false,
              durationMs: 600000,
              status: 'READY',
              failedStage: null,
              errorCode: null,
              diarized: false,
              speakers: [],
              audioDeletedAt: null,
              audioExpiresAt: null,
              canRetry: false,
              utteranceCount: 3,
            },
          ],
        }),
      ),
      ...editorSideHandlers,
    ])

    await waitFor(() => expect(played).toEqual([7]))
    await waitFor(() => expect(document.querySelector('audio')?.currentTime).toBe(83))
    // 연 뒤에는 주소의 표시가 남지 않는다(새로고침·뒤로 가기에 다시 재생하지 않게).
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(window.location.pathname).toBe('/wiki/spaces/1/pages/2')
    expect(played).toEqual([7])
  })

  test.each([404, 403])('지워졌거나 권한 없는 녹음 주소(%i)면 안내', async (status) => {
    openAddress('/wiki/recordings/7?t=3', [http.get(LOCATE_URL, () => new HttpResponse(null, { status }))])
    expect(await screen.findByText('녹음을 열 수 없습니다')).toBeInTheDocument()
    expect(screen.getByText('녹음이 지워졌거나 볼 수 있는 권한이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
  })

  test('녹음 번호가 이상하면 묻지 않고 안내', async () => {
    openAddress('/wiki/recordings/abc', [])
    expect(await screen.findByText('녹음을 열 수 없습니다')).toBeInTheDocument()
  })

  test('일시 오류면 다시 시도', async () => {
    let calls = 0
    const { user } = openAddress('/wiki/recordings/7', [
      http.get(LOCATE_URL, () => {
        calls++
        return new HttpResponse(null, { status: 500 })
      }),
    ])
    expect(await screen.findByText('녹음을 불러오지 못했습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(calls).toBe(2))
  })
})
