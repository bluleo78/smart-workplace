// 노트 편집기·헤더의 회의 녹음 연결(WP-3232) — 녹음 칸 위치, 「녹음 › 파일 올리기」 노출 조건, 파일 고르기 → 올리기 시작, 1GB 초과 거절.
// 본문(동기화 서버)은 받기만 하고(silentCollab) 동기화하지 않는다 — 녹음 칸·헤더는 동기화와 무관하다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { __resetRecordingUploadsForTest,RECORDING_ACCEPT, RECORDING_MAX_BYTES } from '@/lib/wikiRecordingUpload'
import { attachSilentCollab, editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'
import type { WikiPageDetail, WikiRole, WikiShareResolved } from '@/types/wiki'
import type { RecordingList } from '@/types/wikiRecording'

import { wikiMinutes, wikiPageDetail, wikiPageSummary, wikiRecording, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleRoutes } from '../../pages/wiki/testkit-b3'
import { WikiSharePage } from '../../pages/wiki/WikiSharePage'

const LIST_URL = '/api/v1/wiki/pages/2/recordings'

/** 테스트가 켜는 화면 조건 — synced: 동기화를 마친 편집 화면(본문 동기화 자체는 E2E 몫), touch: 터치 셸. 기본은 둘 다 꺼짐. */
const screenMode = vi.hoisted(() => ({ synced: false, touch: false }))

vi.mock('@/hooks/useCollabSession', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/hooks/useCollabSession')>()
  return {
    useCollabSession: (...args: Parameters<typeof real.useCollabSession>) => {
      // 읽기 전용 판정은 실제 훅 그대로 두고 연결 상태만 「실시간」 으로 바꾼다.
      const result = real.useCollabSession(...args)
      return screenMode.synced ? { ...result, status: 'live' as const, body: 'ready' as const } : result
    },
  }
})
vi.mock('@/hooks/useIsTouchShell', () => ({ useIsTouchShell: () => screenMode.touch }))

afterEach(() => {
  __resetRecordingUploadsForTest()
  Object.assign(screenMode, { synced: false, touch: false })
  vi.restoreAllMocks()
})

/** 재생 요청을 모은다 — jsdom 에 없는 audio 재생·정지는 빈 구현으로 바꾼다. */
function stubPlayback() {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const played: number[] = []
  const handler = http.post('/api/v1/wiki/recordings/:id/playback-url', ({ params }) => {
    played.push(Number(params.id))
    return HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/tok', expiresAt: '2026-12-23T00:00:00Z' })
  })
  return { played, handler }
}

/** 노트 2 를 연다 — 목록 요청 수와 올리기 시작 본문을 모은다. */
function openNote(opts: { role?: WikiRole; list?: RecordingList; detail?: Partial<WikiPageDetail>; handlers?: RequestHandler[]; path?: string } = {}) {
  const lists: string[] = []
  const starts: unknown[] = []
  attachSilentCollab()
  const view = renderScreen(<WikiModuleRoutes />, {
    path: opts.path ?? '/wiki/spaces/1/pages/2',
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
      http.post('/api/v1/wiki/recordings/7/complete', () => HttpResponse.json(wikiRecording({ status: 'CONVERTING' }))),
      // 기본 응답(녹음 목록 포함)은 맨 뒤 — 위의 테스트별 응답이 먼저 걸리게.
      ...editorSideHandlers,
    ],
  })
  return { ...view, lists, starts }
}

const header = () => screen.findByTestId('wiki-page-header')

describe('노트 편집기 — 회의 녹음 연결', () => {
  test('녹음 칸은 요약 카드 바로 아래, 본문 위에 있다', async () => {
    openNote({ list: { usable: true, items: [wikiRecording()] } })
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

  test('?recording 주소면 그 녹음을 열고 recording·t 만 지운다(WP-3234)', async () => {
    const { played, handler } = stubPlayback()
    openNote({ path: '/wiki/spaces/1/pages/2?recording=7&t=12&from=x', list: { usable: true, items: [wikiRecording()] }, handlers: [handler] })
    // 노트를 받기 전에 history state 를 심는다 — 표시를 지우는 이동이 남겨야 한다.
    act(() => {
      window.history.replaceState({ ...window.history.state, usr: { keep: 1 } }, '')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    await waitFor(() => expect(document.querySelector('audio')?.currentTime).toBe(12))
    await waitFor(() => expect(window.location.search).toBe('?from=x'))
    expect(window.history.state.usr).toEqual({ keep: 1 })
    expect(played).toEqual([7])
  })
})

// 편집기와 녹음 칸의 회의록 단추·근거 칩 연결(WP-3234) — 동기화를 마친 편집 화면에서 본다.
describe('노트 편집기 — 회의록 작성·근거 칩 연결', () => {
  beforeEach(() => {
    screenMode.synced = true
  })

  const list: RecordingList = { usable: true, items: [wikiRecording()] }
  const minutesButton = () => screen.findByRole('button', { name: '회의록 작성' })

  test('잠기지 않은 노트는 「회의록 작성」 을 누를 수 있다', async () => {
    openNote({ list })
    expect(await minutesButton()).not.toHaveAttribute('aria-disabled')
  })

  test('수정 잠금이면 「회의록 작성」 단추가 aria-disabled 다', async () => {
    openNote({ list, detail: { editLockedBy: 1, editLockedAt: '2026-12-01T00:00:00Z', editLockedByName: '나' } })
    expect(await minutesButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('시작 응답이 APPLIED 면 되돌리기 막대가 편집 영역에 보인다', async () => {
    const applied = wikiMinutes({
      jobId: 5,
      status: 'APPLIED',
      requestedBy: testAuthValue.user!.id,
      hasMinutes: true,
      canUndo: true,
      undoJobId: 5,
    })
    const { user } = openNote({
      list,
      handlers: [http.post('/api/v1/wiki/pages/2/minutes', () => HttpResponse.json(applied, { status: 202 })), http.get('/api/v1/wiki/pages/2/minutes', () => HttpResponse.json(applied))],
    })
    await user.click(await minutesButton())
    const undo = await screen.findByRole('button', { name: '되돌리기' })
    // 막대는 본문 스크롤 영역 밖, 같은 편집 영역 안에 있다.
    const scroll = screen.getByTestId('wiki-editor-scroll')
    expect(scroll.parentElement).toContainElement(undo)
    expect(scroll).not.toContainElement(undo)
  })

  test('터치 편집에서 근거 칩을 누르면 링크 시트 없이 재생한다', async () => {
    screenMode.touch = true
    const { played, handler } = stubPlayback()
    const { user } = openNote({ list, handlers: [handler] })
    await screen.findByTestId('wiki-recordings')
    const dom = await waitFor(() => {
      const el = document.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
      expect(el?.getAttribute('contenteditable')).toBe('true')
      return el!
    })
    act(() => {
      dom.editor.commands.setContent('<p><a href="/wiki/recordings/7?t=12">▶ 0:12</a></p><p>뒤</p>')
      dom.editor.commands.setTextSelection(dom.editor.state.doc.content.size - 1)
    })
    await user.click(await screen.findByTestId('wiki-recording-chip'))
    await waitFor(() => expect(played).toEqual([7]))
    expect(screen.queryByTestId('wiki-link-sheet')).toBeNull()
  })
})

describe('노트 편집기 — 지워진 녹음의 근거 글자', () => {
  beforeEach(() => {
    screenMode.synced = true
  })

  test('터치 편집에서 누르면 원래 링크의 링크 시트를 연다', async () => {
    screenMode.touch = true
    const { played, handler } = stubPlayback()
    const { user } = openNote({ list: { usable: true, items: [wikiRecording()] }, handlers: [handler] })
    await screen.findByTestId('wiki-recordings')
    const dom = await waitFor(() => {
      const el = document.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
      expect(el?.getAttribute('contenteditable')).toBe('true')
      return el!
    })
    act(() => {
      dom.editor.commands.setContent('<p><a href="/wiki/recordings/99?t=12">▶ 0:12</a></p><p>뒤</p>')
      dom.editor.commands.setTextSelection(dom.editor.state.doc.content.size - 1)
    })
    const gone = await screen.findByTestId('wiki-recording-text')
    // 탭이 커서를 옮기면 누름이 닿기 전에 원래 글자로 바뀐다 — 기본 동작을 막는다.
    expect(fireEvent.mouseDown(gone)).toBe(false)
    await user.click(gone)
    expect(await screen.findByTestId('wiki-link-sheet')).toBeInTheDocument()
    expect(played).toEqual([])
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
        // 공유 화면은 녹음을 열지 않고 주소의 표시만 지운다(WP-3234).
        path: '/wiki/share/wsh_rec?recording=7&t=3',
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
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(lists).toEqual([])
  })
})
