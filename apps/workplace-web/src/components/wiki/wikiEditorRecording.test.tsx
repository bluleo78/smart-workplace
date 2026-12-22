// 노트 편집기·헤더의 회의 녹음 연결(WP-3232) — 녹음 칸 위치, 「녹음 › 파일 올리기」 노출 조건, 파일 고르기 → 올리기 시작, 1GB 초과 거절.
// 본문(동기화 서버)은 받기만 하고(silentCollab) 동기화하지 않는다 — 녹음 칸·헤더는 동기화와 무관하다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { toast } from 'sonner'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { __resetRecordingUploadsForTest,RECORDING_ACCEPT, RECORDING_MAX_BYTES } from '@/lib/wikiRecordingUpload'
import { attachSilentCollab, editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { renderScreen } from '@/test/renderScreen'
import type { WikiPageDetail, WikiRole, WikiShareResolved } from '@/types/wiki'
import type { Recording, RecordingList } from '@/types/wikiRecording'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleRoutes } from '../../pages/wiki/testkit-b3'
import { WikiSharePage } from '../../pages/wiki/WikiSharePage'

const LIST_URL = '/api/v1/wiki/pages/2/recordings'

/** 준비된 녹음 한 건 — 녹음 칸이 줄을 그리게 한다. */
const recording = (over: Partial<Recording> = {}): Recording => ({
  id: 7,
  startedAt: '2026-12-01T01:00:00Z',
  startedAtConfirmed: false,
  durationMs: 60000,
  status: 'READY',
  failedStage: null,
  errorCode: null,
  diarized: true,
  speakers: [],
  audioDeletedAt: null,
  audioExpiresAt: null,
  canRetry: false,
  utteranceCount: 3,
  ...over,
})

afterEach(() => __resetRecordingUploadsForTest())

/** 노트 2 를 연다 — 목록 요청 수와 올리기 시작 본문을 모은다. */
function openNote(opts: { role?: WikiRole; list?: RecordingList; detail?: Partial<WikiPageDetail>; handlers?: RequestHandler[] } = {}) {
  const lists: string[] = []
  const starts: unknown[] = []
  attachSilentCollab()
  const view = renderScreen(<WikiModuleRoutes />, {
    path: '/wiki/spaces/1/pages/2',
    handlers: [
      ...(opts.handlers ?? []),
      http.post('/api/v1/wiki/pages/:id/open', () => new HttpResponse(null, { status: 204 })),
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, type: 'TEAM', name: '팀 위키', role: opts.role ?? 'OWNER' })])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([wikiPageSummary({ id: 2, title: '회의' })])),
      http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
      http.get('/api/v1/wiki/pages/:id', ({ params }) => HttpResponse.json(wikiPageDetail({ id: Number(params.id), spaceId: 1, title: '회의', body: '', ...opts.detail }))),
      http.get('/api/v1/wiki/pages/:id/summary', () =>
        HttpResponse.json({ summary: '요약입니다', status: 'READY', summaryVersion: 1, pageVersion: 1, summarizedAt: '2026-12-01T00:00:00Z' }),
      ),
      http.get(LIST_URL, ({ request }) => {
        lists.push(new URL(request.url).pathname)
        return HttpResponse.json(opts.list ?? { usable: true, items: [] })
      }),
      http.post(LIST_URL, async ({ request }) => {
        starts.push(await request.json())
        return HttpResponse.json({ id: 7, chunkSize: 1048576, receivedBytes: 0 }, { status: 201 })
      }),
      http.put('/api/v1/wiki/recordings/7/chunks', () => HttpResponse.json({ receivedBytes: 5 })),
      http.post('/api/v1/wiki/recordings/7/complete', () => HttpResponse.json(recording({ status: 'CONVERTING' }))),
      // 기본 응답(녹음 목록 포함)은 맨 뒤 — 위의 테스트별 응답이 먼저 걸리게.
      ...editorSideHandlers,
    ],
  })
  return { ...view, lists, starts }
}

const header = () => screen.findByTestId('wiki-page-header')

describe('노트 편집기 — 회의 녹음 연결', () => {
  test('녹음 칸은 요약 카드 바로 아래, 본문 위에 있다', async () => {
    openNote({ list: { usable: true, items: [recording()] } })
    const section = await screen.findByTestId('wiki-recordings')
    const summary = await screen.findByTestId('wiki-ai-summary')
    expect(summary.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // 요약 카드 바로 다음 형제 — 본문(동기화 뒤에 그려진다)보다 앞이다.
    expect(summary.nextElementSibling).toBe(section)
  })

  test('usable 이고 편집 권한이면 「녹음」 메뉴에 「파일 올리기」 하나가 보인다', async () => {
    const { user } = openNote()
    await user.click(await within(await header()).findByRole('button', { name: '녹음' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['파일 올리기'])
  })

  test('usable 이 false 면 「녹음」 메뉴가 없다', async () => {
    const { lists } = openNote({ list: { usable: false, items: [] } })
    await header()
    await waitFor(() => expect(lists.length).toBeGreaterThan(0))
    expect(within(screen.getByTestId('wiki-page-header')).queryByRole('button', { name: '녹음' })).toBeNull()
  })

  test('읽기만 하는 사람(VIEWER)에게는 「녹음」 메뉴가 없다', async () => {
    const { lists } = openNote({ role: 'VIEWER' })
    await header()
    await waitFor(() => expect(lists.length).toBeGreaterThan(0))
    expect(within(screen.getByTestId('wiki-page-header')).queryByRole('button', { name: '녹음' })).toBeNull()
  })

  test('수정 잠금이 켜져도 녹음은 막지 않는다', async () => {
    const { user } = openNote({ detail: { editLockedBy: 1, editLockedAt: '2026-12-01T00:00:00Z', editLockedByName: '나' } })
    await user.click(await within(await header()).findByRole('button', { name: '녹음' }))
    expect(await screen.findByRole('menuitem', { name: '파일 올리기' })).toBeInTheDocument()
  })

  test('파일을 고르면 올리기를 시작한다 — 입력은 RECORDING_ACCEPT, 시작 본문은 {fileName, size}', async () => {
    const { starts } = openNote()
    await header()
    const input = (await screen.findByTestId('wiki-recording-input')) as HTMLInputElement
    expect(input.accept).toBe(RECORDING_ACCEPT)
    const file = new File(['12345'], '주간회의.m4a', { type: 'audio/mp4' })
    act(() => {
      fireEvent.change(input, { target: { files: [file] } })
    })
    await waitFor(() => expect(starts).toEqual([{ fileName: '주간회의.m4a', size: 5 }]))
  })

  test('1GB 를 넘는 파일은 보내지 않고 알림만 띄운다', async () => {
    const spy = vi.spyOn(toast, 'error')
    const { starts } = openNote()
    await header()
    const input = (await screen.findByTestId('wiki-recording-input')) as HTMLInputElement
    const big = new File(['x'], '긴회의.wav', { type: 'audio/wav' })
    Object.defineProperty(big, 'size', { value: RECORDING_MAX_BYTES + 1 })
    act(() => {
      fireEvent.change(input, { target: { files: [big] } })
    })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(starts).toEqual([])
    spy.mockRestore()
  })
})

// 공유 링크 화면 — 녹음 칸도 단추도 없고 목록 요청도 하지 않는다.
describe('공유 화면', () => {
  test('칸도 「녹음」 단추도 없고 녹음 목록을 요청하지 않는다', async () => {
    const lists: string[] = []
    const resolved: WikiShareResolved = {
      rootPageId: 31,
      spaceId: 9,
      permission: 'EDIT',
      includeChildren: true,
      sharedBy: { userId: 2, name: '김민지' },
      member: false,
      pages: [wikiPageSummary({ id: 31, title: '제품 로드맵' })],
    }
    attachSilentCollab()
    renderScreen(
      <Routes>
        <Route path="/wiki/share/:token" element={<WikiSharePage />} />
        <Route path="*" element={null} />
      </Routes>,
      {
        path: '/wiki/share/wsh_rec',
        handlers: [
          ...editorSideHandlers,
          http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 5, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })])),
          http.get('/api/v1/wiki/shares/wsh_rec', () => HttpResponse.json(resolved)),
          http.get('/api/v1/wiki/pages/:id', ({ params }) => HttpResponse.json(wikiPageDetail({ id: Number(params.id), spaceId: 9, title: '제품 로드맵', body: '본문' }))),
          http.get('/api/v1/wiki/pages/:id/summary', () => HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null })),
          http.get('/api/v1/wiki/pages/:id/recordings', ({ request }) => (lists.push(request.url), HttpResponse.json({ usable: true, items: [] }))),
        ],
      },
    )
    const head = await screen.findByTestId('wiki-page-header')
    expect(within(head).queryByRole('button', { name: '녹음' })).toBeNull()
    expect(screen.queryByTestId('wiki-recordings')).toBeNull()
    expect(screen.queryByTestId('wiki-recording-input')).toBeNull()
    expect(lists).toEqual([])
  })
})
